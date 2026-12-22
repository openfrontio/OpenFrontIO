import {
  ColoredTeams,
  GameMode,
  HumansVsNations,
  PlayerInfo,
  PlayerType,
  Team,
  formatPlayerDisplayName,
} from "@openfront/engine-api/game/GameTypes";
import { ClientID, TeamCountConfig } from "@openfront/engine-api/Schemas";
import {
  assignTeamsLobbyPreview,
  namedTeamSize,
} from "@openfront/engine-lib/game/TeamAssignment";
import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import {
  type LevelBadge,
  unpackLevelBadge,
} from "@openfront/shared/LevelBadgeWire";
import { createRandomName } from "@openfront/shared/SharedUtil";
import type { StaffRole } from "@openfront/shared/StaffTag";
import { ClientInfo } from "@openfront/shared/WireSchemas";
import { LitElement, html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { ifDefined } from "lit/directives/if-defined.js";
import { repeat } from "lit/directives/repeat.js";
import { fetchCosmetics, getCachedCosmetics } from "../Cosmetics";
import {
  ownHiddenLevelBadge,
  refreshOwnHiddenLevelBadge,
} from "../OwnLevelBadge";
import { Theme, themeProvider } from "../theme/ThemeProvider";
import { UserSettings } from "../UserSettings";
import {
  getTranslatedPlayerTeamLabel,
  resolveTeamClanTag,
  translateText,
} from "../Utils";
import { CardCatalogueRequest } from "./card/CardCatalogueRequest";
import {
  loadedCardBackgroundUrl,
  stillBackdropStyle,
} from "./card/StillCardBackdrop";
import "./LevelBadge";
import { staffTagTemplate, staffTagText } from "./StaffTag";

function sameBadge(
  a: LevelBadge | undefined,
  b: LevelBadge | undefined,
): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.level === b.level &&
      a.prestige === b.prestige &&
      a.legend === b.legend)
  );
}

export interface TeamPreviewData {
  team: Team;
  players: ClientInfo[];
  clanTag?: string | null;
}

@customElement("lobby-player-view")
export class LobbyTeamView extends LitElement {
  @property({ type: String }) gameMode: GameMode = GameMode.FFA;
  @property({ type: Array }) clients: ClientInfo[] = [];
  @state() private teamPreview: TeamPreviewData[] = [];
  @state() private teamMaxSize: number = 0;
  @property({ type: String }) lobbyCreatorClientID: string = "";
  @property({ type: String }) currentClientID: string = "";
  @property({ attribute: "team-count" }) teamCount: TeamCountConfig = 2;
  @property({ type: Function }) onKickPlayer?: (
    clientID: string,
    displayName?: string,
  ) => void;
  @property({ type: Function }) onToggleNameReveal?: (clientID: string) => void;
  @property({ type: Array }) nameReveals: string[] = [];
  @property({ type: Boolean }) anonymizeNames: boolean = false;
  @property({ type: Array }) myFriends: ClientID[] = [];
  @property({ type: Number }) nationCount: number = 0;
  @property({ type: Boolean }) isPublicGame: boolean = false;

  private get theme(): Theme {
    return themeProvider.current();
  }
  @state() private showTeamColors: boolean = false;
  private _clanUpdateTimeout: number | null = null;
  private _teamClanTags: Map<Team, string | null> = new Map();
  private _viewerFriends: ReadonlySet<ClientID> = new Set();
  // The viewer's own badge while they hide their level: the server leaves it
  // off their roster entry, but they still see their own level.
  @state() private _ownHiddenBadge: LevelBadge | undefined =
    ownHiddenLevelBadge();
  // The catalogue, to resolve a stamped card background's image. Null until
  // loaded; tags show without a background until then.
  @state() private _cosmetics: Cosmetics | null = getCachedCosmetics();
  private _catalogueRequest = new CardCatalogueRequest(
    () => fetchCosmetics(),
    (cosmetics) => {
      this._cosmetics = cosmetics;
    },
  );
  // Re-render once a tag's background image has loaded.
  private readonly _onArtLoaded = () => this.requestUpdate();

  // Spectators are in the lobby roster (flagged) but hold no seat and never
  // reach the simulation — so the count header, the team preview and both
  // player lists show PLAYERS only, and spectators get their own bubble below.
  private get activePlayers(): ClientInfo[] {
    return this.clients.filter((c) => !c.spectator);
  }
  private get spectators(): ClientInfo[] {
    return this.clients.filter((c) => c.spectator === true);
  }
  private userSettings: UserSettings = new UserSettings();

  /**
   * For public HumansVsNations games, nation count always matches human count
   * (server enforces this in NationCreation). For private games, the host
   * controls the nation count via the slider.
   */
  private get effectiveNationCount(): number {
    if (this.isPublicGame && this.teamCount === HumansVsNations) {
      return this.activePlayers.length;
    }
    return this.nationCount;
  }

  willUpdate(changedProperties: Map<string, any>) {
    if (
      changedProperties.has("clients") &&
      this._cosmetics === null &&
      this.clients.some((c) => c.cardBackground !== undefined)
    ) {
      // A failed fetch is tried again on a later roster update.
      this._catalogueRequest.request();
    }
    if (changedProperties.has("myFriends")) {
      this._viewerFriends = new Set(this.myFriends ?? []);
    }
    // On joining and on every roster update, so a visibility change made in
    // the account settings shows by the next lobby_info. From the memoised
    // /users/@me, so normally no request at all.
    if (
      (changedProperties.has("currentClientID") ||
        changedProperties.has("clients")) &&
      this.currentClientID
    ) {
      const forClient = this.currentClientID;
      void refreshOwnHiddenLevelBadge().then((badge) => {
        if (this.currentClientID !== forClient) return;
        if (!sameBadge(badge, this._ownHiddenBadge)) {
          this._ownHiddenBadge = badge;
        }
      });
    }
    // Recompute team preview when relevant properties change
    // clients is updated from WebSocket lobby_info events
    if (
      changedProperties.has("gameMode") ||
      changedProperties.has("clients") ||
      changedProperties.has("teamCount") ||
      changedProperties.has("nationCount") ||
      changedProperties.has("isPublicGame") ||
      changedProperties.has("myFriends") ||
      changedProperties.has("currentClientID") ||
      changedProperties.has("anonymizeNames")
    ) {
      const teamsList = this.getTeamList();
      this.computeTeamPreview(teamsList);
      this.showTeamColors = teamsList.length <= 7;
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this._clanUpdateTimeout !== null) {
      window.clearTimeout(this._clanUpdateTimeout);
      this._clanUpdateTimeout = null;
    }
  }

  render() {
    return html`
      <div class="border-t border-white/10 pt-6">
        <div class="flex justify-between items-center mb-4">
          <div
            class="text-xs font-bold text-white/40 uppercase tracking-widest"
          >
            ${this.activePlayers.length}
            ${
              this.activePlayers.length === 1
                ? translateText("host_modal.player")
                : translateText("host_modal.players")
            }
            <span style="margin: 0 8px;">•</span>
            ${this.effectiveNationCount}
            ${
              this.effectiveNationCount === 1
                ? translateText("host_modal.nation_player")
                : translateText("host_modal.nation_players")
            }
          </div>
        </div>
        <div
          class="players-list block rounded-lg border border-white/10 bg-white/5 p-2"
        >
          ${
            this.gameMode === GameMode.Team
              ? this.renderTeamMode()
              : this.renderFreeForAll()
          }
        </div>
        ${this.renderSpectators()}
      </div>
    `;
  }

  // Watchers, in their own bubble under the players box — they hold no seat, so
  // mixing them into the lists above would show them as people about to play.
  // Mirrors the players section: the count header sits ABOVE the box (same
  // classes as the "N players" header) and the box reuses .players-list, which
  // is what centers the tags.
  private renderSpectators() {
    const spectators = this.spectators;
    if (spectators.length === 0) return html``;
    return html`
      <div class="mt-4">
        <div
          class="text-xs font-bold text-white/40 uppercase tracking-widest mb-4"
        >
          ${spectators.length}
          ${
            spectators.length === 1
              ? translateText("host_modal.spectator")
              : translateText("host_modal.spectators")
          }
        </div>
        <div
          class="players-list block rounded-lg border border-white/10 bg-white/5 p-2"
        >
          ${repeat(
            spectators,
            (c) => c.clientID ?? c.username,
            (client) => this.renderPlayerChip(client),
          )}
        </div>
      </div>
    `;
  }

  createRenderRoot() {
    return this;
  }

  private renderTeamRowControls(client: ClientInfo, displayName: string) {
    return html`${this.renderRevealToggle(client.clientID)}${
      client.clientID === this.lobbyCreatorClientID
        ? html`<span class="ml-2 text-[11px] text-green-300"
            >(${translateText("host_modal.host_badge")})</span
          >`
        : this.onKickPlayer && client.clientID !== this.currentClientID
          ? html`<button
              class="remove-player-btn ml-2"
              @click=${() => this.onKickPlayer?.(client.clientID, displayName)}
              aria-label=${translateText("host_modal.remove_player", {
                username: displayName,
              })}
            >
              <svg
                class="h-2.5 w-2.5 stroke-white"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
              >
                <line x1="4" y1="4" x2="12" y2="12" />
                <line x1="12" y1="4" x2="4" y2="12" />
              </svg>
            </button>`
          : html``
    }`;
  }

  private renderTeamPlayerRow(
    client: ClientInfo,
    badgeSlot: boolean,
    withControls: boolean,
  ) {
    const displayName = this.getClientDisplayName(client);
    const activeClass = this.isCurrentPlayer(client)
      ? "bg-malibu-blue/20 border-sky-500/40"
      : "bg-gray-700/70 border-transparent";
    if (!withControls) {
      return html`<div
        class="px-2 py-1 rounded-sm mb-1 text-xs text-white border break-words ${activeClass}"
        style=${ifDefined(this.tagBackdrop(client))}
      >
        ${this.renderLevelBadge(client, badgeSlot)}${this.renderClientName(client)}
        ${this.renderVerifiedBadge(client)} ${this.renderFriendBadge(client)}
      </div>`;
    }
    return html`<div
      class="px-2 py-1 rounded-sm mb-1 text-xs text-white border break-words flex items-center justify-between ${activeClass}"
      style=${ifDefined(this.tagBackdrop(client))}
    >
      <span class="flex items-center gap-1 min-w-0">
        ${this.renderLevelBadge(client, badgeSlot)}<span
          class="truncate text-white"
          >${this.renderClientName(client)}</span
        >
        ${this.renderVerifiedBadge(client)} ${this.renderFriendBadge(client)}
      </span>
      ${this.renderTeamRowControls(client, displayName)}
    </div>`;
  }

  private renderAssignedTeamsColumn(
    active: TeamPreviewData[],
    empty: TeamPreviewData[],
    teamsHidden: boolean,
  ) {
    return html`<div class="flex-1 flex flex-col gap-3 md:gap-4 md:pr-1">
      <div>
        <div class="font-semibold text-gray-200 mb-1 text-sm">
          ${translateText("host_modal.assigned_teams")}
        </div>
        ${
          teamsHidden
            ? html`<div
                class="bg-gray-800/80 border border-gray-700 rounded-xl p-4 text-xs italic text-gray-400"
              >
                ${translateText("host_modal.teams_hidden_anonymized")}
              </div>`
            : html`<div
                class="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 md:gap-3"
              >
                ${repeat(
                  active,
                  (p) => p.team,
                  (preview) => this.renderTeamCard(preview, false),
                )}
              </div>`
        }
      </div>
      ${
        !teamsHidden && empty.length > 0
          ? html`<div>
              <div class="font-semibold text-gray-200 mb-1 text-sm">
                ${translateText("host_modal.empty_teams")}
              </div>
              <div
                class="w-full grid grid-cols-1 sm:grid-cols-2 gap-2 md:gap-3"
              >
                ${repeat(
                  empty,
                  (p) => p.team,
                  (preview) => this.renderTeamCard(preview, true),
                )}
              </div>
            </div>`
          : html``
      }
    </div>`;
  }

  private renderTeamMode() {
    const active = this.teamPreview.filter(
      (t) => t.players.length > 0 || t.team === ColoredTeams.Nations,
    );
    const empty = this.teamPreview.filter(
      (t) => t.players.length === 0 && t.team !== ColoredTeams.Nations,
    );
    const teamsHidden = this.anonymizeNames && this.teamPreview.length === 0;
    const listSlot = this.anyVisibleLevelBadge(this.activePlayers);
    return html` <div
      class="flex flex-col md:flex-row gap-3 md:gap-4 items-stretch"
    >
      <div
        class="w-full md:w-60 bg-gray-800 p-2 border border-gray-700 rounded-lg"
      >
        <div class="font-bold mb-1.5 text-gray-300 text-sm">
          ${translateText("host_modal.players")}
        </div>
        ${repeat(
          this.activePlayers,
          (c) => c.clientID ?? c.username,
          (client) => this.renderTeamPlayerRow(client, listSlot, teamsHidden),
        )}
      </div>
      ${this.renderAssignedTeamsColumn(active, empty, teamsHidden)}
    </div>`;
  }

  // Host-only per-player toggle for who may see real names under anonymizeNames.
  private renderRevealToggle(clientID: string) {
    if (!this.onToggleNameReveal || !this.anonymizeNames) return html``;
    const on = this.nameReveals.includes(clientID);
    return html`<button
      @click=${() => this.onToggleNameReveal?.(clientID)}
      title=${translateText("host_modal.toggle_name_reveal")}
      style="background:none;border:none;cursor:pointer;font-size:13px;line-height:1;margin-left:4px;opacity:${
        on ? "1" : "0.35"
      };"
    >
      👁
    </button>`;
  }

  private renderPlayerChip(client: ClientInfo) {
    const displayName = this.getClientDisplayName(client);
    return html`<span
      class="player-tag ${this.isCurrentPlayer(client) ? "current-player" : ""}"
      style=${ifDefined(this.tagBackdrop(client))}
    >
      <span class="text-white"
        >${this.renderLevelBadge(client, false)}${this.renderClientName(client)}
        ${this.renderVerifiedBadge(client)}
        ${this.renderFriendBadge(client)}</span
      >
      ${this.renderRevealToggle(client.clientID)}
      ${
        client.clientID === this.lobbyCreatorClientID
          ? html`<span class="host-badge"
              >(${translateText("host_modal.host_badge")})</span
            >`
          : this.onKickPlayer && client.clientID !== this.currentClientID
            ? html`<button
                class="remove-player-btn"
                @click=${() => this.onKickPlayer?.(client.clientID, displayName)}
                aria-label=${translateText("host_modal.remove_player", {
                  username: displayName,
                })}
              >
                <svg
                  class="h-2.5 w-2.5 stroke-white"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                >
                  <line x1="4" y1="4" x2="12" y2="12" />
                  <line x1="12" y1="4" x2="4" y2="12" />
                </svg>
              </button>`
            : html``
      }
    </span>`;
  }

  private renderFreeForAll() {
    return html`${repeat(
      this.activePlayers,
      (c) => c.clientID ?? c.username,
      (client) => this.renderPlayerChip(client),
    )} `;
  }

  private renderTeamCard(preview: TeamPreviewData, isEmpty: boolean = false) {
    const displayCount =
      preview.team === ColoredTeams.Nations
        ? this.effectiveNationCount
        : preview.players.length;

    const maxTeamSize =
      preview.team === ColoredTeams.Nations
        ? this.effectiveNationCount
        : this.teamMaxSize;

    const clanTag = this._teamClanTags.get(preview.team) ?? null;
    const teamLabel = getTranslatedPlayerTeamLabel(preview.team, clanTag);
    const badgeSlot = this.anyVisibleLevelBadge(preview.players);

    return html`
      <div
        class="bg-gray-800 border rounded-xl flex flex-col
          ${
          this.teamContainsCurrentPlayer(preview)
            ? "border-sky-500/60"
            : "border-gray-700"
        }"
      >
        <div
          class="px-2 py-1 font-bold flex items-center justify-between text-white rounded-t-xl text-[13px] gap-2 bg-gray-700/70"
        >
          <div class="flex items-center gap-1.5 min-w-0">
            ${
              this.showTeamColors
                ? html` <span
                    class="inline-block w-2.5 h-2.5 rounded-full border-2 border-white/90 shadow-inner bg-(--bg) shrink-0"
                    style="--bg:${this.teamHeaderColor(preview.team)};"
                  ></span>`
                : null
            }
            <span class="truncate">${teamLabel}</span>
          </div>
          <span class="text-white/90 font-bold text-[13px] shrink-0"
            >${displayCount}/${maxTeamSize}</span
          >
        </div>
        <div class="p-2 ${isEmpty ? "" : "flex flex-col gap-1.5"}">
          ${
            isEmpty
              ? html`<div class="text-[11px] italic text-gray-400">
                  ${translateText("host_modal.empty_team")}
                </div>`
              : repeat(
                  preview.players,
                  (p) => p.clientID ?? p.username,
                  (p) => {
                    const displayName = this.getClientDisplayName(p);
                    return html` <div
                      class="px-2 py-1 rounded-sm text-xs flex items-center justify-between border
                      ${
                        this.isCurrentPlayer(p)
                          ? "bg-malibu-blue/20 border-sky-500/40"
                          : "bg-gray-700/70 border-transparent"
                      }"
                      style=${ifDefined(this.tagBackdrop(p))}
                    >
                      <span class="flex items-center gap-1 min-w-0">
                        ${this.renderLevelBadge(p, badgeSlot)}
                        <span class="truncate text-white"
                          >${this.renderClientName(p)}</span
                        >
                        ${this.renderVerifiedBadge(p)}
                        ${this.renderFriendBadge(p)}
                      </span>
                      ${this.renderTeamRowControls(p, displayName)}
                    </div>`;
                  },
                )
          }
        </div>
      </div>
    `;
  }

  private getTeamList(): Team[] {
    if (this.gameMode !== GameMode.Team) return [];
    const playerCount = this.activePlayers.length + this.effectiveNationCount;
    const config = this.teamCount;

    if (config === HumansVsNations) {
      return [ColoredTeams.Humans, ColoredTeams.Nations];
    }

    let numTeams: number;
    if (typeof config === "number") {
      numTeams = Math.max(2, config);
    } else {
      const divisor = namedTeamSize(config) ?? 2;
      numTeams = Math.max(2, Math.ceil(playerCount / divisor));
    }
    for (const c of this.activePlayers) {
      if (c.teamIndex !== undefined && c.teamIndex + 1 > numTeams) {
        numTeams = c.teamIndex + 1;
      }
    }

    if (numTeams < 8) {
      const ordered: Team[] = [
        ColoredTeams.Red,
        ColoredTeams.Blue,
        ColoredTeams.Yellow,
        ColoredTeams.Green,
        ColoredTeams.Purple,
        ColoredTeams.Orange,
        ColoredTeams.Teal,
      ];
      return ordered.slice(0, numTeams);
    }

    return Array.from({ length: numTeams }, (_, i) => `Team ${i + 1}`);
  }

  private teamHeaderColor(team: Team): string {
    try {
      return this.theme.teamColor(team).toHex();
    } catch {
      return "#3b3f46"; // Default gray for unknown teams
    }
  }

  private clearTeamPreviewState() {
    this.teamPreview = [];
    this.teamMaxSize = 0;
    this._teamClanTags.clear();
    if (this._clanUpdateTimeout !== null) {
      window.clearTimeout(this._clanUpdateTimeout);
      this._clanUpdateTimeout = null;
    }
  }

  private computeTeamPreview(teams: Team[] = []) {
    if (this.gameMode !== GameMode.Team) {
      this.clearTeamPreviewState();
      return;
    }

    // HumansVsNations: show all clients under Humans initially
    if (this.teamCount === HumansVsNations) {
      this.teamMaxSize = this.activePlayers.length;
      this.teamPreview = [
        { team: ColoredTeams.Humans, players: [...this.activePlayers] },
        { team: ColoredTeams.Nations, players: [] },
      ];
      this.triggerClanUpdate();
      return;
    }

    const buckets = new Map<Team, ClientInfo[]>();
    for (const t of teams) buckets.set(t, []);

    const hasServerTeams = this.activePlayers.some(
      (c) => c.teamIndex !== undefined,
    );
    if (this.anonymizeNames && !hasServerTeams) {
      this.clearTeamPreviewState();
      return;
    }
    if (hasServerTeams && !this.anonymizeNames) {
      // Server-computed team preview covers every seated player (pinned +
      // clans + full friend graph); active players with teamIndex === undefined
      // are clan-overflow kicks and stay out of the team cards.
      for (const client of this.activePlayers) {
        if (client.teamIndex === undefined) continue;
        const team = teams[client.teamIndex];
        const bucket = team !== undefined ? buckets.get(team) : undefined;
        if (bucket) bucket.push(client);
      }
    } else {
      const players = this.activePlayers.map(
        (c) =>
          new PlayerInfo(
            c.username,
            PlayerType.Human,
            c.clientID,
            c.clientID,
            false,
            c.clanTag,
            c.clientID === this.currentClientID &&
              !(this.anonymizeNames || this.userSettings.anonymousNames())
              ? (this.myFriends ?? [])
              : [],
            c.teamIndex ?? null,
          ),
      );
      const assignment = assignTeamsLobbyPreview(
        players,
        teams,
        this.teamCount,
        this.effectiveNationCount,
      );

      for (const [p, team] of assignment.entries()) {
        if (team === "kicked") continue;
        const bucket = buckets.get(team);
        if (!bucket) continue;
        const client = this.clients.find((c) => c.clientID === p.clientID);
        if (client) bucket.push(client);
      }
    }

    // Compute per-team capacity safely and align with common team sizes
    const fixedSize = namedTeamSize(this.teamCount);
    if (fixedSize !== undefined) {
      this.teamMaxSize = fixedSize;
    } else {
      // Fallback: divide players across teams; guard against 0 and empty lobbies
      this.teamMaxSize = Math.max(
        1,
        Math.ceil(
          (this.activePlayers.length + this.effectiveNationCount) /
            teams.length,
        ),
      );
    }
    this.teamPreview = teams.map((t) => ({
      team: t,
      players: buckets.get(t) ?? [],
    }));
    this.triggerClanUpdate();
  }

  private triggerClanUpdate() {
    if (this._teamClanTags.size === 0) {
      this.updateTeamClanTags();
    } else {
      this.scheduleClanUpdate();
    }
  }

  private scheduleClanUpdate() {
    if (this._clanUpdateTimeout !== null) return;
    this._clanUpdateTimeout = window.setTimeout(() => {
      this.updateTeamClanTags();
      this._clanUpdateTimeout = null;
      this.requestUpdate();
    }, 500);
  }

  private updateTeamClanTags() {
    this._teamClanTags.clear();
    for (const preview of this.teamPreview) {
      const tag = resolveTeamClanTag(preview.players);
      this._teamClanTags.set(preview.team, tag);
    }
  }

  private isCurrentPlayer(client: ClientInfo): boolean {
    return !!this.currentClientID && client.clientID === this.currentClientID;
  }

  private teamContainsCurrentPlayer(preview: TeamPreviewData): boolean {
    return preview.players.some((p) => this.isCurrentPlayer(p));
  }

  // The staff tag this viewer may see for `client`: the server leaves it off
  // anonymized entries, and it is withheld while the viewer anonymizes other
  // players' names locally, like the verified check.
  private visibleStaff(client: ClientInfo): StaffRole | undefined {
    if (this.userSettings.anonymousNames() && !this.isCurrentPlayer(client)) {
      return undefined;
    }
    return client.staff;
  }

  // The name as shown: the staff tag, coloured, in place of the clan tag;
  // otherwise getClientDisplayName's text.
  private renderClientName(client: ClientInfo) {
    const staff = this.visibleStaff(client);
    if (staff === undefined) return this.getClientDisplayName(client);
    return html`${staffTagTemplate(staff, true, "")} ${client.username}`;
  }

  private getClientDisplayName(client: ClientInfo): string {
    const staff = this.visibleStaff(client);
    if (staff !== undefined) {
      return `${staffTagText(staff)} ${client.username}`;
    }
    const full = formatPlayerDisplayName(client.username, client.clanTag);
    if (!this.userSettings.anonymousNames()) {
      return full;
    }
    if (this.currentClientID && client.clientID === this.currentClientID) {
      return full;
    }
    // Keep clan tag visible while anonymizing only the username.
    const anonymizedUsername =
      createRandomName(client.username, PlayerType.Human) ?? client.username;
    return formatPlayerDisplayName(anonymizedUsername, client.clanTag);
  }

  // A card owner's equipped background behind their name tag and team-mode
  // rows, still, under a dark gradient (inline background, so the tag's size
  // and contents don't change). The server stamps it only beside a real name; it is withheld
  // here too while the viewer anonymises other players' names locally, as it
  // would point out who they are. Undefined (no style at all) otherwise.
  private tagBackdrop(client: ClientInfo): string | undefined {
    if (this.userSettings.anonymousNames() && !this.isCurrentPlayer(client)) {
      return undefined;
    }
    // Only once the image has loaded: a CSS background can't report a broken
    // one, which would leave the shade over nothing instead of today's fill.
    const url = loadedCardBackgroundUrl(
      client.cardBackground,
      this._cosmetics,
      this._onArtLoaded,
    );
    // The current player's tag is marked by its blue fill, which the art
    // would hide: over art it gets a solid blue border instead.
    return url === null
      ? undefined
      : stillBackdropStyle(url, this.isCurrentPlayer(client));
  }

  // Blue check for players on their server-validated account name. Withheld
  // when this row's name is locally anonymized — the badge vouches for the
  // exact displayed name.
  private renderVerifiedBadge(client: ClientInfo) {
    const anonymized =
      this.userSettings.anonymousNames() && !this.isCurrentPlayer(client);
    if (client.verified !== true || anonymized) return html``;
    return html`<svg
      viewBox="0 0 24 24"
      class="inline-block w-3.5 h-3.5 align-[-2px] text-blue-400 shrink-0"
      aria-label=${translateText("username.verified_heading")}
    >
      <circle cx="12" cy="12" r="10" fill="currentColor"></circle>
      <path
        d="M7.5 12.5l3 3 6-6.5"
        stroke="white"
        stroke-width="2.2"
        fill="none"
        stroke-linecap="round"
        stroke-linejoin="round"
      ></path>
    </svg>`;
  }

  // The level badge this viewer may see for `client`: none for guests and
  // server-anonymized entries (they arrive without one), and none for other
  // players while the viewer has anonymous names on — the badge belongs to
  // the real name, like the verified check above.
  // The viewer's own entry has no badge while they hide their level, so it
  // falls back to the one from their own /users/@me.
  private visibleLevelBadge(client: ClientInfo): LevelBadge | undefined {
    if (this.isCurrentPlayer(client)) {
      return unpackLevelBadge(client.levelBadge) ?? this._ownHiddenBadge;
    }
    return this.userSettings.anonymousNames()
      ? undefined
      : unpackLevelBadge(client.levelBadge);
  }

  private anyVisibleLevelBadge(clients: readonly ClientInfo[]): boolean {
    return clients.some((c) => this.visibleLevelBadge(c) !== undefined);
  }

  // The player's level badge, in front of their name. With `slot`, a player
  // without one gets an empty space the same size instead, so the names in a
  // column line up; column layouts pass it only when someone in the list has
  // a visible badge, so a list with no badges renders exactly as before.
  // `stagger`: a full lobby's badges arriving at once are drawn over the
  // next few frames instead of all in one (see LevelBadgeFill); a few at a
  // time, like a player joining, are drawn straight away.
  private renderLevelBadge(client: ClientInfo, slot: boolean) {
    const badge = this.visibleLevelBadge(client);
    if (badge === undefined) {
      return slot
        ? html`<span
            class="lobby-level-slot inline-block w-6 h-6 align-[-7px] shrink-0 mr-1.5"
            aria-hidden="true"
          ></span>`
        : html``;
    }
    return html`<level-badge
      stagger
      class="inline-block align-[-7px] shrink-0 mr-1.5"
      .level=${badge.level}
      .prestige=${badge.prestige}
      ?legend=${badge.legend}
      size="24"
    ></level-badge>`;
  }

  // A mark for players on the viewer's friends list. Server-side anonymizeNames
  // already withholds myFriends unless the viewer has nameReveals, so only the
  // local anonymousNames setting needs gating here (matching verified/level).
  private renderFriendBadge(client: ClientInfo) {
    if (!this._viewerFriends.has(client.clientID)) return html``;
    if (this.isCurrentPlayer(client)) return html``;
    if (this.userSettings.anonymousNames()) return html``;
    return html`<svg
      viewBox="0 0 24 24"
      class="lobby-friend-badge inline-block w-4 h-4 align-[-3px] text-emerald-400 shrink-0"
      fill="currentColor"
      aria-label=${translateText("friends.lobby_marker")}
    >
      <title>${translateText("friends.lobby_marker")}</title>
      <circle cx="9" cy="8" r="3.6"></circle>
      <path
        d="M9 13.2c-3.4 0-6.3 1.7-6.3 3.9V20h12.6v-2.9c0-2.2-2.9-3.9-6.3-3.9z"
      ></path>
      <circle cx="17.4" cy="8.6" r="2.9"></circle>
      <path
        d="M17.4 13.4c-.7 0-1.3.06-1.9.18 1.2 1 1.9 2.24 1.9 3.52V20h5.4v-2.6c0-1.9-2.4-4-5.4-4z"
      ></path>
    </svg>`;
  }
}
