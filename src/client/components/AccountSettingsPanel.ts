import { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { isSteamPrimaryUser } from "../AccountIdentity";
import {
  deleteAccount,
  setLevelVisibility,
  setMarketingConsent,
  setSearchVisibility,
  type SetVisibilityResult,
} from "../Api";
import { clearLocalSession, linkGoogle, sendMagicLink } from "../Auth";
import { isSteamShell } from "../DesktopShell";
import { gamePortal } from "../GamePortal";
import { showInGameAlert } from "../InGameModal";
import { refreshOwnHiddenLevelBadge } from "../OwnLevelBadge";
import { steamSDK } from "../SteamSDK";
import { noteEmailBind } from "../tracking/LoginTracking";
import { UserSettings } from "../UserSettings";
import { translateText } from "../Utils";
import "./baseComponents/Button";
import "./DeleteAccountDialog";
import "./IdentityTokenCard";
import "./LevelBadge";
import { googleLinkButton } from "./ui/GoogleLinkButton";

type UserMePlayer = UserMeResponse["player"];
type UserMeUser = UserMeResponse["user"];

// The /users/@me privacy flags the Privacy card toggles, each with the request
// that stores it and the alert shown when that request fails.
type PrivacyField = "levelHidden" | "searchHidden";
const PRIVACY_SETTINGS: Record<
  PrivacyField,
  { save: (hidden: boolean) => Promise<SetVisibilityResult>; failedKey: string }
> = {
  levelHidden: {
    save: (hidden) => setLevelVisibility(hidden),
    failedKey: "account_modal.level_visibility_failed",
  },
  searchHidden: {
    save: (hidden) => setSearchVisibility(hidden),
    failedKey: "account_modal.search_visibility_failed",
  },
};

/**
 * Account settings: marketing-consent control (with the bind-an-email flow when
 * the account has no verified email), privacy ("hide my level", "keep my
 * profile out of search engines"), third-party identity tokens and
 * self-service account deletion.
 *
 * Extracted from AccountModal so the standalone account-settings modal opened
 * from the nav profile menu and the account modal's settings tab render the
 * exact same controls.
 */
@customElement("account-settings-panel")
export class AccountSettingsPanel extends LitElement {
  @property({ attribute: false }) player: UserMePlayer | null = null;
  @property({ attribute: false }) user: UserMeUser | null = null;

  @state() private email: string = "";
  @state() private consentBusy: boolean = false;
  // Per setting, so one switch's request in flight never locks the other.
  @state() private privacyBusy: Record<PrivacyField, boolean> = {
    levelHidden: false,
    searchHidden: false,
  };
  @state() private deleteDialogOpen: boolean = false;
  @state() private deleteBusy: boolean = false;

  createRenderRoot() {
    return this;
  }

  /**
   * Dismiss the delete confirmation. The dialog portals to document.body, so a
   * host that merely hides itself (inline modals) must call this on close or
   * the dialog outlives the modal.
   */
  public closeDialogs(): void {
    this.deleteDialogOpen = false;
  }

  disconnectedCallback(): void {
    this.closeDialogs();
    super.disconnectedCallback();
  }

  // Steam is the primary (and only, in v1) identity for a Steam user — no
  // linking UI (email/Google) is offered for them.
  private isSteamPrimary(): boolean {
    return isSteamPrimaryUser(this.user ?? undefined);
  }

  render(): TemplateResult {
    return html`
      <div class="flex flex-col gap-6">
        ${this.renderMarketingCard()} ${this.renderPrivacyCard()}
        ${this.renderStoreCard()}
        <identity-token-card></identity-token-card>
        ${this.renderDeleteAccountCard()}
      </div>
    `;
  }

  // Persistent marketing-consent control (client-driven consent). Mirrors the
  // post-login toast: a player can turn email updates on/off any time here, or
  // — when there's no verified email on the account — is told to link one.
  private renderMarketingCard(): TemplateResult | typeof nothing {
    const consent = this.player?.marketingConsent;
    // The API didn't return consent state (older backend). Nothing to
    // configure, so no card rather than a misleading "link an email" prompt.
    if (!consent) return nothing;
    const hasEmail = consent.hasEmail;
    const on = consent.consented === "approved";
    // Steam is primary and there's no email on the account: renderEmailBinding()
    // is suppressed below (no linking UI for Steam in v1), so this is the one
    // combination with no route to ever get an email. The toggle still renders
    // — disabled, not omitted — so the card isn't just a heading and a
    // description with nothing where the control belongs (OPE-397).
    const steamNoEmail = !hasEmail && this.isSteamPrimary();
    return html`
      <div class="bg-white/5 rounded-xl border border-white/10 p-6">
        <!-- Centred against the title+description block, like the delete card. -->
        <div class="flex items-center justify-between gap-4">
          <div class="flex-1">
            <div class="text-white font-medium">
              ${translateText("account_modal.marketing_title")}
            </div>
            <div class="text-white/50 text-sm mt-1">
              ${
                hasEmail
                  ? translateText("account_modal.marketing_desc")
                  : steamNoEmail
                    ? translateText("account_modal.marketing_no_email_steam")
                    : translateText("account_modal.marketing_no_email")
              }
            </div>
          </div>
          ${
            hasEmail || steamNoEmail
              ? html`<button
                  role="switch"
                  aria-checked=${on ? "true" : "false"}
                  aria-label=${translateText("account_modal.marketing_title")}
                  ?disabled=${this.consentBusy || steamNoEmail}
                  @click=${() => this.setConsent(!on)}
                  class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-malibu-blue/50 disabled:opacity-60 ${
                    on
                      ? "bg-malibu-blue shadow-[var(--shadow-malibu-blue-pill)]"
                      : "bg-white/15"
                  }"
                >
                  <span
                    class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform duration-150 ${
                      on ? "translate-x-6" : "translate-x-1"
                    }"
                  ></span>
                </button>`
              : nothing
          }
        </div>
        ${
          hasEmail || this.isSteamPrimary()
            ? nothing
            : this.renderEmailBinding()
        }
      </div>
    `;
  }

  // Privacy: "Show my level to other players" and "Show my profile in search
  // engines". Each row only when /users/@me carries its setting at all, and
  // the card only when it carries either — an older API without them gets no
  // card.
  private renderPrivacyCard(): TemplateResult | typeof nothing {
    const levelHidden = this.player?.levelHidden;
    const searchHidden = this.player?.searchHidden;
    if (levelHidden === undefined && searchHidden === undefined) {
      return nothing;
    }
    return html`
      <div class="bg-white/5 rounded-xl border border-white/10 p-6">
        <div
          class="text-xs text-white/40 uppercase tracking-widest font-bold mb-4"
        >
          ${translateText("account_modal.privacy_title")}
        </div>
        ${
          levelHidden === undefined
            ? nothing
            : html`${this.renderPrivacySwitchRow(
                translateText("account_modal.level_visibility_title"),
                translateText("account_modal.level_visibility_desc"),
                !levelHidden,
                this.privacyBusy.levelHidden,
                (shown) => this.setPrivacyShown("levelHidden", shown),
              )}
              ${this.renderLevelPreview(!levelHidden)}`
        }
        ${
          searchHidden === undefined
            ? nothing
            : html`<div
                class=${
                  levelHidden === undefined
                    ? ""
                    : "mt-4 pt-4 border-t border-white/10"
                }
              >
                ${this.renderPrivacySwitchRow(
                  translateText("account_modal.search_visibility_title"),
                  translateText("account_modal.search_visibility_desc"),
                  !searchHidden,
                  this.privacyBusy.searchHidden,
                  (shown) => this.setPrivacyShown("searchHidden", shown),
                )}
              </div>`
        }
      </div>
    `;
  }

  // Store: in the Steam app only, players can turn the sale banners (sales and
  // flash deals) off, on the home screen and in the store — and, with them,
  // the end-of-game buy box (Promotions.ts). On = shown, like
  // the Privacy rows. Not offered anywhere else, where banners always show.
  private renderStoreCard(): TemplateResult | typeof nothing {
    if (!isSteamShell()) return nothing;
    return html`
      <div
        class="bg-white/5 rounded-xl border border-white/10 p-6"
        data-store-settings
      >
        <div
          class="text-xs text-white/40 uppercase tracking-widest font-bold mb-4"
        >
          ${translateText("account_modal.store_settings_title")}
        </div>
        ${this.renderPrivacySwitchRow(
          translateText("account_modal.sale_banners_title"),
          translateText("account_modal.sale_banners_desc"),
          // Saved on this device (UserSettings), not on the account.
          !new UserSettings().hideSaleBanners(),
          false,
          (shown) => this.setSaleBannersShown(shown),
        )}
      </div>
    `;
  }

  private setSaleBannersShown(shown: boolean): void {
    new UserSettings().setHideSaleBanners(!shown);
    this.requestUpdate();
  }

  // One Privacy row: title, description and the same role="switch" toggle as
  // the email-updates card. On = shown.
  private renderPrivacySwitchRow(
    title: string,
    description: string,
    shown: boolean,
    busy: boolean,
    setShown: (shown: boolean) => void,
  ): TemplateResult {
    return html`
      <div class="flex items-center justify-between gap-4">
        <div class="flex-1">
          <div class="text-white font-medium">${title}</div>
          <div class="text-white/50 text-sm mt-1">${description}</div>
        </div>
        <button
          role="switch"
          aria-checked=${shown ? "true" : "false"}
          aria-label=${title}
          ?disabled=${busy}
          @click=${() => setShown(!shown)}
          class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-malibu-blue/50 disabled:opacity-60 ${
            shown
              ? "bg-malibu-blue shadow-[var(--shadow-malibu-blue-pill)]"
              : "bg-white/15"
          }"
        >
          <span
            class="inline-block h-4 w-4 transform rounded-full bg-white transition-transform duration-150 ${
              shown ? "translate-x-6" : "translate-x-1"
            }"
          ></span>
        </button>
      </div>
    `;
  }

  // "Others see": the player's name as other players get it — with their
  // level badge, or without it and marked hidden. Decorative (the switch
  // carries the state), so hidden from assistive tech. Needs the player's
  // level, so it is left out when progression is off.
  private renderLevelPreview(shown: boolean): TemplateResult | typeof nothing {
    const progress = this.player?.progress;
    if (progress === undefined) return nothing;
    return html`
      <div
        class="level-visibility-preview mt-4 flex items-center gap-3 rounded-lg bg-black/20 border border-white/5 px-4 py-3"
        aria-hidden="true"
      >
        <span
          class="text-[10px] uppercase tracking-widest font-bold text-white/40"
          >${translateText("account_modal.level_visibility_others_see")}</span
        >
        <span class="flex items-center gap-1.5 text-white font-semibold">
          ${
            shown
              ? html`<level-badge
                  class="shrink-0"
                  .level=${progress.level}
                  .prestige=${progress.prestige}
                  ?legend=${progress.legend}
                  size="24"
                ></level-badge>`
              : nothing
          }
          ${this.player?.username ?? ""}
        </span>
        ${
          shown
            ? nothing
            : html`<span class="ml-auto text-xs text-white/40"
                >${translateText("account_modal.level_visibility_hidden")}</span
              >`
        }
      </div>
    `;
  }

  // No verified email on the account yet. Offer both ways to attach one:
  // a magic link to a plain email (the backend associates a not-yet-registered
  // email with the current session — the "new-association" path), or linking a
  // Google account.
  private renderEmailBinding(): TemplateResult {
    return html`
      <div class="mt-4 space-y-3">
        ${this.renderEmailField()}
        <div class="flex items-center gap-4 py-1">
          <div class="h-px bg-white/10 flex-1"></div>
          <span
            class="text-[10px] uppercase tracking-widest text-white/30 font-bold"
          >
            ${translateText("account_modal.or")}
          </span>
          <div class="h-px bg-white/10 flex-1"></div>
        </div>
        ${
          this.user?.google
            ? nothing
            : googleLinkButton(
                this.handleLinkGoogle,
                // The shell sends the player to the website for this (see
                // linkGoogle in Auth.ts); the caption has to say so.
                isSteamShell()
                  ? "account_modal.link_google_on_web"
                  : "account_modal.link_google",
              )
        }
      </div>
    `;
  }

  private renderEmailField(): TemplateResult {
    return html`
      <input
        type="email"
        .value=${this.email}
        @input=${this.handleEmailInput}
        placeholder=${translateText("account_modal.email_placeholder")}
        class="w-full px-4 py-3 bg-white/5 border border-white/10 rounded-xl text-white placeholder-white/20 focus:outline-none focus:ring-2 focus:ring-malibu-blue/50 focus:border-malibu-blue/50 transition-all font-medium hover:bg-white/10"
      />
      <o-button
        variant="primary"
        width="block"
        size="md"
        translationKey="account_modal.get_magic_link"
        @click=${this.handleSubmit}
      ></o-button>
    `;
  }

  // Self-service account deletion (DELETE /users/@me). A valid request queues
  // the deletion for 24 hours later and logs the player out everywhere, so the
  // button opens a hard confirm (typed confirmation). Hidden on portals and
  // Steam: the endpoint's credential is the refresh cookie, which isn't usable
  // there (cross-site — see Auth.ts), so the request could never succeed.
  private renderDeleteAccountCard(): TemplateResult | typeof nothing {
    if (gamePortal.isOnGamePortal() || steamSDK.isOnSteam()) return nothing;
    return html`
      <div class="bg-white/5 rounded-xl border border-red-500/30 p-6">
        <!-- The button is one line against a two-line block, so centre it
             rather than pinning it to the first line. -->
        <div class="flex items-center justify-between gap-4">
          <div class="flex-1">
            <div class="text-white font-medium">
              ${translateText("account_modal.delete_account_title")}
            </div>
            <div class="text-white/50 text-sm mt-1">
              ${translateText("account_modal.delete_account_desc")}
            </div>
          </div>
          <o-button
            variant="danger"
            size="sm"
            translationKey="account_modal.delete_account_title"
            .disable=${this.deleteBusy}
            @click=${() => {
              this.deleteDialogOpen = true;
            }}
          ></o-button>
        </div>
      </div>
      ${
        this.deleteDialogOpen
          ? html`<delete-account-dialog
              @confirm=${this.handleDeleteAccount}
              @cancel=${() => {
                this.deleteDialogOpen = false;
              }}
            ></delete-account-dialog>`
          : nothing
      }
    `;
  }

  private handleDeleteAccount = async (): Promise<void> => {
    this.deleteDialogOpen = false;
    if (this.deleteBusy) return;

    this.deleteBusy = true;
    const result = await deleteAccount();
    this.deleteBusy = false;

    if (result.ok) {
      // 204: the deletion is queued for 24 hours from now, not done — say so,
      // and point at support since cancelling is a support action (there is
      // no self-service cancel). Every session is already revoked and the
      // refresh cookie cleared, so only local state is left to drop; calling
      // /auth/logout here would be wrong (the credential no longer exists).
      // Drop local state before the alert: it resolves only when the player
      // clicks Close, and closing the tab instead must not leave the revoked
      // session looking signed in on the next launch.
      clearLocalSession();
      await showInGameAlert(
        translateText("account_modal.delete_account_scheduled"),
      );
      // Navigate to the homepage rather than reloading in place: reloading
      // keeps the #modal=account-settings hash, which reopens a login-gated
      // modal for a now-logged-out player.
      window.location.replace("/");
      return;
    }
    if (result.code === "logged_out") {
      // 401: the session was already gone and the cookie is cleared. Nothing
      // was queued; drop local state so the player can sign in and retry.
      clearLocalSession();
      window.location.replace("/");
      return;
    }
    if (result.code === "forbidden" && result.message !== undefined) {
      // Server's player-facing refusal (root player / banned account).
      await showInGameAlert(result.message);
    } else if (result.code === "rate_limited") {
      await showInGameAlert(
        translateText("account_modal.delete_account_rate_limited"),
      );
    } else {
      await showInGameAlert(
        translateText("account_modal.delete_account_failed"),
      );
    }
  };

  private async setConsent(consented: boolean): Promise<void> {
    const consent = this.player?.marketingConsent;
    // No email to subscribe means no consent request to make — belt-and-
    // braces alongside the `disabled` attribute on the Steam-no-email toggle.
    if (!consent || !consent.hasEmail || this.consentBusy) return;
    const previous = consent.consented;
    const next = consented ? "approved" : "denied";
    if (previous === next) return;

    // Optimistic: reflect the new state immediately, revert if the request fails.
    this.consentBusy = true;
    consent.consented = next;
    this.requestUpdate();

    const ok = await setMarketingConsent(consented);
    if (!ok) {
      consent.consented = previous;
    }
    this.consentBusy = false;
    this.requestUpdate();
  }

  // One handler for every Privacy switch: the field, its busy flag, its
  // request and its error text all come from PRIVACY_SETTINGS[field], so a
  // toggle can only ever read and write its own setting.
  private async setPrivacyShown(
    field: PrivacyField,
    shown: boolean,
  ): Promise<void> {
    const player = this.player;
    if (!player || player[field] === undefined) return;
    if (this.privacyBusy[field]) return;
    const previous = player[field];
    const hidden = !shown;
    if (previous === hidden) return;

    // Optimistic, like the consent toggle: `player` is the cached /users/@me
    // profile, so this also keeps every other reader of it consistent. The
    // switch is disabled until the server answers; a failure puts it back.
    const setting = PRIVACY_SETTINGS[field];
    this.privacyBusy = { ...this.privacyBusy, [field]: true };
    player[field] = hidden;

    const result = await setting.save(hidden);
    player[field] = result.ok ? result.hidden : previous;
    this.privacyBusy = { ...this.privacyBusy, [field]: false };
    // The viewer's own-badge fallback (lobby roster, in-game panel) reads the
    // same cached profile: re-read it now so a level change shows without
    // waiting for the next lobby.
    if (result.ok && field === "levelHidden") {
      void refreshOwnHiddenLevelBadge();
    }

    // 401: logOut() has already run and the signed-out state takes over —
    // nothing to tell the player here.
    if (!result.ok && result.code === "failed") {
      await showInGameAlert(translateText(setting.failedKey));
    }
  }

  private handleEmailInput = (e: Event): void => {
    this.email = (e.target as HTMLInputElement).value;
  };

  private handleSubmit = async (): Promise<void> => {
    if (!this.email) {
      await showInGameAlert(translateText("account_modal.enter_email_address"));
      return;
    }

    const success = await sendMagicLink(this.email);
    if (success) noteEmailBind();
    await showInGameAlert(
      success
        ? translateText("account_modal.recovery_email_sent", {
            email: this.email,
          })
        : translateText("account_modal.failed_to_send_recovery_email"),
    );
  };

  private handleLinkGoogle = async (): Promise<void> => {
    // On success linkGoogle navigates to Google; the result comes back as a
    // `link=...` router arg handled by the account modal. A false return means
    // we couldn't start it.
    const started = await linkGoogle();
    if (!started) {
      await showInGameAlert(translateText("account_modal.link_google_failed"));
    }
  };
}
