import { ReservedClanTagsResponseSchema } from "@openfront/shared/ClanApiSchemas";
import { CosmeticsSchema } from "@openfront/shared/CosmeticSchemas";
import { base64url } from "jose";
import { Logger } from "winston";
import { startPolling } from "./PollingLoop";
import {
  FailOpenPrivilegeChecker,
  PrivilegeChecker,
  PrivilegeCheckerImpl,
} from "./Privilege";

// Refreshes the privilege checker every 3 minutes.
// WARNING: This fails open if cosmetics.json is not available.
export class PrivilegeRefresher {
  private privilegeChecker: PrivilegeChecker | null = null;
  private failOpenPrivilegeChecker: PrivilegeChecker =
    new FailOpenPrivilegeChecker();

  private log: Logger;

  constructor(
    private cosmeticsEndpoint: string,
    private apiKey: string,
    private reservedClanTagsEndpoint: string,
    parentLog: Logger,
    private refreshInterval: number = 1000 * 60 * 3,
  ) {
    this.log = parentLog.child({ comp: "privilege-refresher" });
  }

  public async start() {
    this.log.info(
      `Starting privilege refresher with interval ${this.refreshInterval}`,
    );
    startPolling(() => this.loadPrivilegeChecker(), this.refreshInterval);
  }

  public get(): PrivilegeChecker {
    return this.privilegeChecker ?? this.failOpenPrivilegeChecker;
  }

  // Never rejects: a failed refresh keeps the previous checker, so it is
  // logged here once (warn while a checker is retained, error while none has
  // ever loaded and get() is failing open) rather than again by PollingLoop.
  async loadPrivilegeChecker(): Promise<void> {
    this.log.info(`Loading privilege checker`);
    try {
      // Each request gets its own 5s budget covering both the response and
      // its body, so a slow endpoint cannot use up the other one's timeout.
      const fetchJson = async (url: string, label: string) => {
        let response: Response;
        let data: unknown;
        try {
          response = await fetch(url, {
            signal: AbortSignal.timeout(5000),
            headers: { "x-api-key": this.apiKey },
          });
          if (response.ok) data = await response.json();
        } catch (error) {
          throw new Error(`${label} request failed: ${error}`);
        }
        if (!response.ok) {
          throw new Error(`${label} HTTP error! status: ${response.status}`);
        }
        return data;
      };

      const [cosmeticsData, reservedClanTagsData] = await Promise.all([
        fetchJson(this.cosmeticsEndpoint, "Cosmetics"),
        // Reserved clan tags are critical: a missing or malformed list would
        // make every non-member tag look fictional and let impersonation
        // through. Fail the refresh so the previous (good) checker is
        // retained instead.
        fetchJson(this.reservedClanTagsEndpoint, "Reserved clan tags"),
      ]);

      const result = CosmeticsSchema.safeParse(cosmeticsData);
      if (!result.success) {
        throw new Error(`Invalid cosmetics data: ${result.error.message}`);
      }

      const reservedClanTagsResult =
        ReservedClanTagsResponseSchema.safeParse(reservedClanTagsData);
      if (!reservedClanTagsResult.success) {
        throw new Error(
          `Invalid reserved clan tags data: ${reservedClanTagsResult.error.message}`,
        );
      }
      const reservedClanTags = new Set(
        reservedClanTagsResult.data.map((tag) => tag.toUpperCase()),
      );

      this.privilegeChecker = new PrivilegeCheckerImpl(
        result.data,
        base64url.decode,
        reservedClanTags,
      );
      this.log.info(
        `Privilege checker loaded successfully (${reservedClanTags.size} reserved clan tags)`,
      );
    } catch (error) {
      if (this.privilegeChecker !== null) {
        this.log.warn(
          `Failed to refresh privilege checker, keeping the previous one:`,
          error,
        );
      } else {
        this.log.error(`Failed to load privilege checker:`, error);
      }
    }
  }
}
