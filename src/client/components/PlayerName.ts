import { isVerifiedUsername } from "@openfront/shared/ApiSchemas";
import type { StaffRole } from "@openfront/shared/StaffTag";
import { html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { translateText } from "../Utils";
import "./CopyButton";
import { staffTagTemplate } from "./StaffTag";
import { usernameText } from "./ui/UsernameText";
import { verifiedBadge } from "./ui/VerifiedBadge";

/**
 * Standard rendering of a player identity on account surfaces (friends, clan
 * lists, leaderboards, profiles): the account username when set — with the
 * verified check when it's a bare-name claim (isVerifiedUsername) — falling
 * back to the publicId. Clicking copies the account username when set, the
 * publicId otherwise. `copyText` overrides the copy payload entirely (e.g. a
 * share URL); `onNameClick` replaces copying with an action (e.g. opening
 * the player's profile), styled as the same chip unless `nameClass`
 * overrides it.
 */
@customElement("player-name")
export class PlayerName extends LitElement {
  @property({ attribute: false }) username: string | null | undefined = null;
  @property({ type: String }) publicId = "";
  // Copy payload override (e.g. a share URL).
  @property({ type: String }) copyText = "";
  // When set, clicking the name runs this instead of copying.
  @property({ attribute: false }) onNameClick: (() => void) | null = null;
  // Styling override for the clickable name (e.g. leaderboard rows keep
  // their original bold look instead of the publicId-chip look).
  @property({ type: String }) nameClass = "";
  // The staff tag, drawn before the name in place of a clan tag (null for
  // none). Display only.
  @property({ attribute: false }) staffRole: StaffRole | null = null;

  createRenderRoot() {
    return this;
  }

  render() {
    const displayName = this.username ?? this.publicId;
    const copyText =
      this.copyText !== "" ? this.copyText : (this.username ?? this.publicId);
    // Only an account username gets the blue-base + "#suffix" treatment; the
    // publicId fallback stays a plain monospace chip. A caller-supplied
    // nameClass stays the styling authority (e.g. the leaderboard's sticky
    // current-user row deliberately goes white), so the base inherits its
    // color there instead of forcing the default blue.
    const nameContent =
      this.username !== null &&
      this.username !== undefined &&
      this.username !== ""
        ? usernameText(this.username, this.nameClass !== "" ? "" : undefined)
        : null;
    // inline-flex so the element sits on one line with inline siblings
    // (dates, role chips) while keeping the badge glued to the name.
    return html`
      <span class="inline-flex items-center gap-1.5 min-w-0 max-w-full">
        ${
          this.staffRole
            ? staffTagTemplate(this.staffRole, true, "text-base")
            : nothing
        }
        ${
          this.onNameClick
            ? html`<button
                type="button"
                class=${
                  this.nameClass !== ""
                    ? this.nameClass
                    : "text-xs text-white/60 font-mono bg-white/5 px-2 py-0.5 rounded border border-white/5 hover:bg-white/10 hover:text-white transition-colors"
                }
                title=${translateText("player_profile.view")}
                aria-label=${translateText("player_profile.view")}
                @click=${() => this.onNameClick?.()}
              >
                ${nameContent ?? displayName}
              </button>`
            : html`<copy-button
                compact
                .copyText=${copyText}
                .displayText=${displayName}
                .displayContent=${nameContent}
                .showVisibilityToggle=${false}
                .showCopyIcon=${false}
              ></copy-button>`
        }
        ${isVerifiedUsername(this.username) ? verifiedBadge() : nothing}
      </span>
    `;
  }
}
