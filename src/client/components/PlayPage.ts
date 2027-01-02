import { assetUrl } from "@openfront/shared/AssetUrls";
import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import "./CosmeticBackground";
import "./FeedbackPollSpot";
import "./HomeXpBooster";
import "./JingleJamBanner";
import "./NavAccountMenu";
import "./NavUtilityIcons";
import "./NewsBox";
import "./SteamWishlist";
import "./HomeStoreSlot";

@customElement("play-page")
export class PlayPage extends LitElement {
  createRenderRoot() {
    return this;
  }

  render() {
    return html`
      <div
        id="page-play"
        class="flex flex-col gap-2 w-full px-0 lg:px-4 min-h-0"
      >
        <token-login class="absolute"></token-login>
        <rewards-modal class="absolute"></rewards-modal>

        <!-- Mobile: Fixed top bar -->
        <div
          class="lg:hidden fixed left-0 right-0 top-[var(--top-ad-height,0px)] z-40 pt-[env(safe-area-inset-top)] bg-surface border-b border-white/10"
        >
          <div
            class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center h-14 px-2 gap-2"
          >
            <button
              id="hamburger-btn"
              class="col-start-1 justify-self-start h-10 shrink-0 aspect-[4/3] flex text-white/90 rounded-md items-center justify-center transition-colors"
              data-i18n-aria-label="main.menu"
              aria-expanded="false"
              aria-controls="sidebar-menu"
              aria-haspopup="dialog"
              data-i18n-title="main.menu"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="1.5"
                stroke="currentColor"
                class="size-8"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
                />
              </svg>
            </button>

            <div
              class="col-start-2 flex items-center justify-center text-malibu-blue min-w-0"
            >
              <img
                src=${assetUrl("images/OpenFrontLogo.svg")}
                alt="OpenFront"
                class="h-full w-auto"
              />
            </div>

            <!-- Right slot: bell, help, settings and the profile control. The menu is
                 the account affordance on every platform now — on CrazyGames
                 its "Sign in" item hands off to their SDK prompt. -->
            <div
              class="col-start-3 justify-self-end shrink-0 flex items-center gap-0.5"
            >
              <nav-utility-icons size="mobile"></nav-utility-icons>
              <nav-account-menu variant="mobile"></nav-account-menu>
            </div>
          </div>
          <div
            class="lg:hidden absolute left-0 right-0 top-full h-0 overflow-visible pointer-events-none z-20"
            aria-hidden="true"
          >
            <div
              class="christmas-icicles-strip relative w-full h-0 overflow-visible"
            ></div>
            <div
              class="new-year-bunting relative w-full h-0 overflow-visible"
            ></div>
          </div>
        </div>

        <!-- Top strip: news + identity on the left, Streaming Now on the right. The 2fr/1fr
             split only exists while the panel is live (.streaming-live via has-[]) —
             otherwise the left column takes the full row. -->
        <div
          class="group/strip w-full pb-4 lg:pb-0 sm:compact:pb-0 flex flex-col gap-4 sm:-mx-4 sm:w-[calc(100%+2rem)] lg:mx-0 lg:w-full lg:grid lg:grid-cols-1 lg:has-[.streaming-live]:grid-cols-[2fr_1fr] lg:gap-4 lg:items-stretch"
        >
          <!-- Mobile: spacer for fixed top bar -->
          <div
            class="lg:hidden h-[calc(env(safe-area-inset-top)+56px)] -mb-4"
          ></div>

          <!-- Jingle Jam (GOSH Charity), 1–14 Dec: full width above news and identity.
               Hidden unless /jinglejam.json says otherwise. -->
          <jj-banner class="block lg:col-span-full min-w-0"></jj-banner>

          <!-- Left column: news banner + identity row, stacked tight. Centered so that
               with no news the username bar sits mid-height beside Streaming Now. -->
          <div class="flex flex-col justify-center gap-2 min-w-0">
            <!-- Off on compact screens (see styles.css), like Streaming Now. -->
            <news-box class="compact:hidden"></news-box>

            <!-- Identity row: username over the currently selected cosmetic background. -->
            <div
              class="relative bg-surface border-y border-white/10 overflow-visible flex items-center sm:min-h-[60px] sm:compact:min-h-[45px] sm:z-20 sm:border-y-0 sm:rounded-xl"
            >
              <!-- Selected skin/pattern fills the bubble like the player's territory in game. -->
              <cosmetic-background
                class="absolute inset-0 z-0 overflow-hidden sm:rounded-xl pointer-events-none"
              ></cosmetic-background>
              <div
                class="relative z-10 flex self-stretch w-full min-w-0 items-center bg-surface/80 p-1 sm:rounded-xl"
              >
                <username-input
                  class="flex-1 min-w-0 h-10 sm:h-[50px] sm:compact:h-[38px]"
                ></username-input>
              </div>
            </div>
            <!-- XP booster: in the window's bottom-right corner on wider
                 screens (anywhere the player drags it), its own row under the
                 name on phones. -->
            <home-xp-booster
              class="block empty:hidden px-2 sm:px-0 sm:fixed sm:right-4 sm:bottom-20 sm:z-40 sm:cursor-grab sm:touch-none sm:select-none"
            ></home-xp-booster>
          </div>

          <!-- Right column: Streaming Now (desktop only), stretched to the left column's
               full height. The username bar keeps its own height, so with no news
               it is centered in the left column. The home_store test's treatment
               shows store items there instead. Collapsed, as Streaming Now was, unless
               what it holds is shown (.streaming-live). -->
          <home-store-slot
            class="hidden lg:has-[.streaming-live]:flex lg:h-full lg:flex-col w-full min-w-0"
          ></home-store-slot>
        </div>

        <game-mode-selector></game-mode-selector>
        <!-- The XP booster's stand-in, under Join Lobby: shown only while an
             ad covers the corner the booster sits in. -->
        <home-xp-booster
          variant="column"
          class="hidden sm:flex sm:empty:hidden justify-end"
        ></home-xp-booster>
        <!-- The feedback poll, for players the placement test asks here. -->
        <feedback-poll-spot
          place="home"
          class="block empty:hidden px-2 sm:px-0"
        ></feedback-poll-spot>

        <!-- Desktop gets the compact footer button instead. -->
        <steam-wishlist
          campaign="home_mobile"
          class="block px-2 pb-4 lg:hidden"
        ></steam-wishlist>
      </div>
    `;
  }
}
