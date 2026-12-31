import type { FriendEntry, UserMeResponse } from "@openfront/shared/ApiSchemas";
import type { ClanMember } from "@openfront/shared/ClanApiSchemas";
import { html, TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { getUserMe } from "../Api";
import { fetchClanMembers } from "../ClanApi";
import { desktopPresence } from "../DesktopPresence";
import { fetchFriends } from "../FriendsApi";
import { fuzzyMatch } from "../FuzzySearch";
import { on, whileConnected } from "../Lifecycle";
import { sendLobbyInvite } from "../LobbyInviteApi";
import { lastUserMeResponse } from "../UserMeBroadcast";
import { translateText } from "../Utils";
import { BaseModal, ModalConfig } from "./BaseModal";
import { modalHeader } from "./ui/ModalHeader";
import { usernameText } from "./ui/UsernameText";

export interface InviteLobbyModalOpenArgs {
  lobbyId: string;
  isStillInLobby?: () => boolean;
  getInLobbyUsernames?: () => ReadonlySet<string>;
}

interface ClanGroup {
  tag: string;
  name: string;
  members: ClanMember[];
}

/**
 * Modal for inviting OpenFront friends and clan members into a private lobby
 * via `POST /social/lobby-invites`.
 */
@customElement("invite-lobby-modal")
export class InviteLobbyModal extends BaseModal {
  @state() private lobbyId = "";

  @state() private searchQuery = "";
  @state() private loading = false;
  @state() private friends: FriendEntry[] = [];
  @state() private clanGroups: ClanGroup[] = [];
  @state() private invitedKeys = new Set<string>();
  @state() private cooldownKeys = new Set<string>();
  @state() private pendingKeys = new Set<string>();
  private isStillInLobbyCheck: (() => boolean) | null = null;
  private getInLobbyUsernames: (() => ReadonlySet<string>) | null = null;
  private rosterLoadSeq = 0;
  private sessionGeneration = 0;
  private awaitingReauthProfile = false;

  constructor() {
    super();
    whileConnected(this, () => {
      const offReauth = on(
        document,
        "session-reauth",
        this.handleSessionReauth,
      );
      const offCleared = on(
        document,
        "session-cleared",
        this.handleSessionCleared,
      );
      const offUserMe = on(
        document,
        "userMeResponse",
        this.handleUserMeResponse,
      );
      return () => {
        offReauth();
        offCleared();
        offUserMe();
      };
    });
  }

  private handleSessionReauth = (): void => {
    this.sessionGeneration++;
    this.rosterLoadSeq++;
    this.awaitingReauthProfile = true;
    this.friends = [];
    this.clanGroups = [];
    this.invitedKeys = new Set();
    this.cooldownKeys = new Set();
    this.pendingKeys = new Set();
    if (this.isOpen()) {
      this.loading = true;
    }
  };

  private handleUserMeResponse = (event: Event): void => {
    if (!this.awaitingReauthProfile) return;
    this.awaitingReauthProfile = false;
    const detail = (event as CustomEvent<UserMeResponse | false>).detail;
    if (this.isOpen()) {
      void this.loadRoster(detail);
    }
  };

  private handleSessionCleared = (): void => {
    this.sessionGeneration++;
    this.rosterLoadSeq++;
    this.awaitingReauthProfile = false;
    this.loading = false;
    this.friends = [];
    this.clanGroups = [];
    this.invitedKeys = new Set();
    this.cooldownKeys = new Set();
    this.pendingKeys = new Set();
    this.close();
  };

  protected modalConfig(): ModalConfig {
    return {
      maxWidth: "480px",
    };
  }

  protected renderHeaderSlot(): TemplateResult {
    return modalHeader({
      title: translateText("invite_modal.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.close"),
    });
  }

  protected onOpen(args?: Record<string, unknown>): void {
    const inviteArgs = args as unknown as InviteLobbyModalOpenArgs | undefined;
    if (inviteArgs?.lobbyId) {
      this.lobbyId = inviteArgs.lobbyId;
    }
    this.isStillInLobbyCheck =
      typeof inviteArgs?.isStillInLobby === "function"
        ? inviteArgs.isStillInLobby
        : null;
    this.getInLobbyUsernames =
      typeof inviteArgs?.getInLobbyUsernames === "function"
        ? inviteArgs.getInLobbyUsernames
        : null;
    this.searchQuery = "";
    if (this.awaitingReauthProfile) {
      this.loading = true;
      return;
    }
    void this.loadRoster();
  }

  protected onClose(): void {
    this.lobbyId = "";
    this.isStillInLobbyCheck = null;
    this.getInLobbyUsernames = null;
    this.rosterLoadSeq++;
    this.loading = false;
    this.searchQuery = "";
  }

  public refreshForLobby(lobbyId: string): void {
    if (this.isOpen() && this.lobbyId === lobbyId) {
      this.requestUpdate();
    }
  }

  private inviteKey(targetPublicId: string, lobbyId = this.lobbyId): string {
    return `${lobbyId}:${targetPublicId}`;
  }

  protected firstUpdated(): void {
    super.firstUpdated();
    if (this.isModalOpen && !this.inline) {
      this.modalEl?.open();
    }
  }

  /**
   * Loads all pages of friends and clan members for the authenticated player.
   */
  private async loadRoster(
    profileOverride?: UserMeResponse | false,
  ): Promise<void> {
    const loadSeq = ++this.rosterLoadSeq;
    this.loading = true;
    try {
      let userMe: UserMeResponse | false | null =
        profileOverride ?? lastUserMeResponse()?.response ?? null;
      if (profileOverride === undefined) {
        userMe ??= await getUserMe();
      }
      if (loadSeq !== this.rosterLoadSeq) return;
      if (!userMe) {
        this.friends = [];
        this.clanGroups = [];
        return;
      }
      const myPublicId = userMe.player.publicId;

      const FRIENDS_PAGE_LIMIT = 20;
      const CLAN_MEMBERS_LIMIT = 50;

      // 1. Fetch all pages of friends (limit=20 matches FriendsList.ts; API rejects >50 with 400)
      const accumulatedFriends: FriendEntry[] = [];
      let loadedFriendsCount = 0;
      for (let page = 1; ; page++) {
        const friendsRes = await fetchFriends(page, FRIENDS_PAGE_LIMIT);
        if (loadSeq !== this.rosterLoadSeq) return;
        if (friendsRes === false) break;
        loadedFriendsCount += friendsRes.results.length;
        accumulatedFriends.push(
          ...friendsRes.results.filter((f) => f.publicId !== myPublicId),
        );
        if (
          friendsRes.results.length < FRIENDS_PAGE_LIMIT ||
          loadedFriendsCount >= friendsRes.total
        ) {
          break;
        }
      }
      if (loadSeq !== this.rosterLoadSeq) return;
      this.friends = accumulatedFriends;

      // 2. Fetch all pages of clan members (limit=50 matches ClanShared.ts perPageOptions max)
      const clans = userMe.player.clans ?? [];
      const clanResults = await Promise.all(
        clans.map(async (clan) => {
          const accumulatedMembers: ClanMember[] = [];
          let loadedMembersCount = 0;
          for (let page = 1; ; page++) {
            const membersRes = await fetchClanMembers(
              clan.tag,
              page,
              CLAN_MEMBERS_LIMIT,
            );
            if (loadSeq !== this.rosterLoadSeq) return null;
            if (membersRes === false) {
              return page === 1
                ? null
                : {
                    tag: clan.tag,
                    name: clan.name,
                    members: accumulatedMembers,
                  };
            }
            loadedMembersCount += membersRes.results.length;
            accumulatedMembers.push(
              ...membersRes.results.filter((m) => m.publicId !== myPublicId),
            );
            if (
              membersRes.results.length < CLAN_MEMBERS_LIMIT ||
              loadedMembersCount >= membersRes.total
            ) {
              break;
            }
          }
          return {
            tag: clan.tag,
            name: clan.name,
            members: accumulatedMembers,
          };
        }),
      );
      if (loadSeq !== this.rosterLoadSeq) return;
      this.clanGroups = clanResults.filter((g): g is ClanGroup => g !== null);
    } finally {
      if (loadSeq === this.rosterLoadSeq) {
        this.loading = false;
      }
    }
  }

  /**
   * Sends a lobby invitation to `targetPublicId` via `POST /social/lobby-invites`.
   * Both `"sent"` and `"already_sent"` mark the row as Invited.
   */
  private async handleInvite(targetPublicId: string): Promise<void> {
    if (this.isStillInLobbyCheck && !this.isStillInLobbyCheck()) {
      this.close();
      return;
    }
    const lobbyId = this.lobbyId;
    if (!lobbyId) return;
    const key = this.inviteKey(targetPublicId, lobbyId);
    if (
      this.invitedKeys.has(key) ||
      this.cooldownKeys.has(key) ||
      this.pendingKeys.has(key)
    ) {
      return;
    }

    const sessionGen = this.sessionGeneration;
    const pendingSet = this.pendingKeys;
    pendingSet.add(key);
    this.requestUpdate();

    let ok = false;
    let retryAfterSeconds: number | undefined;
    let retryAfterMs: number | undefined;
    try {
      const res = await sendLobbyInvite(lobbyId, targetPublicId);
      ok = res.ok;
      retryAfterSeconds = res.retryAfterSeconds;
      retryAfterMs = res.retryAfterMs;
    } finally {
      pendingSet.delete(key);
    }

    if (sessionGen !== this.sessionGeneration) {
      return;
    }

    if (!ok) {
      if (retryAfterSeconds !== undefined && retryAfterSeconds > 0) {
        const cooldownMs = retryAfterMs ?? retryAfterSeconds * 1000;
        this.cooldownKeys.add(key);
        setTimeout(() => {
          if (sessionGen !== this.sessionGeneration) return;
          this.cooldownKeys.delete(key);
          this.requestUpdate();
        }, cooldownMs);

        const message = translateText("invite_modal.cooldown", {
          seconds: String(retryAfterSeconds),
        });

        window.dispatchEvent(
          new CustomEvent("show-message", {
            detail: {
              message,
              duration: 3000,
              color: "yellow",
            },
          }),
        );
      } else {
        window.dispatchEvent(
          new CustomEvent("show-message", {
            detail: {
              message: translateText("invite_modal.invite_failed"),
              duration: 3000,
              color: "red",
            },
          }),
        );
      }
      this.requestUpdate();
      return;
    }

    this.invitedKeys.add(key);
    this.requestUpdate();

    // 30-second cooldown for invite button state keyed by lobbyId + targetPublicId
    setTimeout(() => {
      if (sessionGen !== this.sessionGeneration) return;
      this.invitedKeys.delete(key);
      this.requestUpdate();
    }, 30_000);
  }

  private renderPlayerRow(
    publicId: string,
    username?: string | null,
    inLobbyUsernames?: ReadonlySet<string> | null,
  ): TemplateResult {
    const key = this.inviteKey(publicId);
    const inLobby = Boolean(
      username && inLobbyUsernames?.has(username.toLowerCase()),
    );
    const invited = this.invitedKeys.has(key);
    const onCooldown = this.cooldownKeys.has(key);
    const pending = this.pendingKeys.has(key);

    return html`
      <div
        class="flex items-center justify-between py-2 px-3 hover:bg-white/5 rounded-lg transition-colors"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <div
            class="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center text-xs font-bold text-white/70 shrink-0"
          >
            ${[...(username ?? publicId)][0]?.toUpperCase() ?? ""}
          </div>
          <span class="truncate text-sm font-medium text-white">
            ${
              username
                ? usernameText(username, "text-white font-medium")
                : publicId
            }
          </span>
        </div>
        <div>
          ${
            inLobby
              ? html`<span
                  class="text-xs font-semibold px-2.5 py-1 rounded-md bg-white/10 text-white/70"
                >
                  ${translateText("invite_modal.in_lobby")}
                </span>`
              : invited
                ? html`<span
                    class="text-xs font-semibold px-2.5 py-1 rounded-md bg-green-500/20 text-green-300"
                  >
                    ${translateText("invite_modal.invited")}
                  </span>`
                : html`<button
                    type="button"
                    ?disabled=${pending || onCooldown}
                    @click=${() => void this.handleInvite(publicId)}
                    class="text-xs font-bold uppercase tracking-wider px-3 py-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-md transition-colors cursor-pointer"
                  >
                    ${translateText("invite_modal.invite")}
                  </button>`
          }
        </div>
      </div>
    `;
  }

  protected renderBody(): TemplateResult {
    const query = this.searchQuery.trim();
    const lowerQuery = query.toLowerCase();
    const matchesGroup = (value: string) =>
      lowerQuery.length > 0 && value.toLowerCase().includes(lowerQuery);

    const matchesPublicId = (publicId: string) =>
      lowerQuery.length === 0 || publicId.toLowerCase().includes(lowerQuery);

    const filteredFriends = this.friends.filter(
      (f) => fuzzyMatch(query, f.username ?? "") || matchesPublicId(f.publicId),
    );

    const filteredClans = this.clanGroups
      .map((group) => {
        const matchesTag = matchesGroup(group.tag);
        const matchesName = matchesGroup(group.name);
        const members = group.members.filter(
          (m) =>
            matchesTag ||
            matchesName ||
            fuzzyMatch(query, m.username ?? "") ||
            matchesPublicId(m.publicId),
        );
        return { ...group, members };
      })
      .filter((group) => group.members.length > 0);

    const hasAny = filteredFriends.length > 0 || filteredClans.length > 0;
    const canSteamInvite = desktopPresence.isAvailable();
    const inLobbyUsernames = this.getInLobbyUsernames?.() ?? null;

    return html`
      <div class="flex flex-col gap-4 p-4 text-white">
        ${
          canSteamInvite
            ? html`
                <button
                  type="button"
                  @click=${() => void desktopPresence.openInviteDialog()}
                  class="w-full flex items-center justify-center gap-2 py-2 px-3 bg-white/10 hover:bg-white/15 rounded-lg text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  <svg
                    class="w-4 h-4"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      d="M8 9a3 3 0 100-6 3 3 0 000 6zM8 11a6 6 0 00-6 6v1h12v-1a6 6 0 00-6-6zM16 7a1 1 0 00-2 0v2h-2a1 1 0 000 2h2v2a1 1 0 002 0v-2h2a1 1 0 000-2h-2V7z"
                    ></path>
                  </svg>
                  ${translateText("invite_modal.steam_invite")}
                </button>
              `
            : ""
        }

        <!-- Fuzzy Search Bar -->
        <div class="relative">
          <input
            type="text"
            .value=${this.searchQuery}
            @input=${(e: InputEvent) => {
              this.searchQuery = (e.target as HTMLInputElement).value;
            }}
            placeholder=${translateText("invite_modal.search_placeholder")}
            class="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-white placeholder-white/40 focus:outline-none focus:border-blue-500 transition-colors"
          />
          ${
            this.searchQuery
              ? html`
                  <button
                    type="button"
                    @click=${() => {
                      this.searchQuery = "";
                    }}
                    class="absolute right-2.5 top-2.5 text-white/40 hover:text-white"
                    aria-label=${translateText("common.dismiss")}
                  >
                    ✕
                  </button>
                `
              : ""
          }
        </div>

        <!-- Grouped List -->
        <div class="max-h-[60vh] overflow-y-auto flex flex-col gap-4">
          ${
            this.loading
              ? html`<div class="text-center py-6 text-sm text-white/50">
                  ${translateText("common.loading")}
                </div>`
              : !hasAny
                ? html`<div class="text-center py-6 text-sm text-white/50">
                    ${translateText("invite_modal.empty")}
                  </div>`
                : html`
                    <!-- Friends Group -->
                    ${
                      filteredFriends.length > 0
                        ? html`
                            <div>
                              <div
                                class="text-xs font-bold uppercase tracking-wider text-white/40 px-3 py-1"
                              >
                                ${translateText("invite_modal.friends")}
                                (${filteredFriends.length})
                              </div>
                              <div class="flex flex-col">
                                ${filteredFriends.map((friend) =>
                                  this.renderPlayerRow(
                                    friend.publicId,
                                    friend.username,
                                    inLobbyUsernames,
                                  ),
                                )}
                              </div>
                            </div>
                          `
                        : ""
                    }

                    <!-- Clan Groups -->
                    ${filteredClans.map(
                      (group) => html`
                        <div>
                          <div
                            class="text-xs font-bold uppercase tracking-wider text-white/40 px-3 py-1"
                          >
                            ${translateText("invite_modal.clan_group", {
                              tag: group.tag,
                              count: group.members.length,
                            })}
                          </div>
                          <div class="flex flex-col">
                            ${group.members.map((member) =>
                              this.renderPlayerRow(
                                member.publicId,
                                member.username,
                                inLobbyUsernames,
                              ),
                            )}
                          </div>
                        </div>
                      `,
                    )}
                  `
          }
        </div>
      </div>
    `;
  }
}
