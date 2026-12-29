import {
  type AnalyticsPlatform,
  AnalyticsPlatformSchema,
  CLIENT_PLATFORM_PARAM,
} from "@openfront/shared/WireSchemas";

// The client_platform a client put on a request or socket URL. Analytics only
// (the game record, and the API's ledger rows); never used for any decision.
// Missing or unrecognised (an older client) is undefined.
export function analyticsPlatformFromUrl(
  url: string | undefined,
): AnalyticsPlatform | undefined {
  const query = url?.split("?")[1];
  if (query === undefined) return undefined;
  const parsed = AnalyticsPlatformSchema.safeParse(
    new URLSearchParams(query).get(CLIENT_PLATFORM_PARAM),
  );
  return parsed.success ? parsed.data : undefined;
}
