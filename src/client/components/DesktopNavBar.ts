import { assetUrl } from "@openfront/shared/AssetUrls";
import { LitElement, html } from "lit";
import { customElement } from "lit/decorators.js";
import { on, whileConnected } from "../Lifecycle";
import { featureSeen } from "../NewFeatures";
import "./NavAccountMenu";
import { StoreNewBadgeController } from "../StoreNewBadge";
import { NavNotificationsController } from "./NavNotificationsController";
import { FeatureSeenController, newBadge } from "./NewBadge";
import "./NavUtilityIcons";

@customElement("desktop-nav-bar")
export class DesktopNavBar extends LitElement {
  private _notifications = new NavNotificationsController(this);
  protected featureSeenController = new FeatureSeenController(this);
  // NEW over the Store link while it has something unseen; it replaces
  // the Store dot meanwhile.
  private storeNewBadge = new StoreNewBadgeController(this);

  createRenderRoot() {
    return this;
  }

  constructor() {
    super();
    whileConnected(this, () => on(window, "showPage", this._onShowPage));
  }

  connectedCallback() {
    super.connectedCallback();

    const current = window.currentPageId;
    if (current) {
      // Wait for render
      void this.updateComplete.then(() => {
        this._updateActiveState(current);
      });
    }
  }

  private _onShowPage = (e: Event) => {
    const pageId = (e as CustomEvent).detail;
    this._updateActiveState(pageId);
  };

  private _updateActiveState(pageId: string) {
    this.querySelectorAll(".nav-menu-item").forEach((el) => {
      if ((el as HTMLElement).dataset.page === pageId) {
        el.classList.add("active");
      } else {
        el.classList.remove("active");
      }
    });
  }

  render() {
    window.currentPageId ??= "page-play";
    const currentPage = window.currentPageId;

    // Scaled to 3/4 on compact screens (styles.css), e.g. Poki's frame. The bar,
    // not the sticky host, so the host's offset below a header ad stays exact.
    // The desktop: widths line the bar up with the cards below: MainLayout's
    // column less PlayPage's lg:px-4, with /0.75 undoing the compact zoom.
    return html`
      <nav
        class="hidden lg:flex w-full bg-zinc-900/90 backdrop-blur-md items-center justify-center py-4 shrink-0 z-50 relative compact:[zoom:0.75]"
      >
        <div
          class="flex items-center justify-center gap-8 desktop:min-[90rem]:w-[clamp(78rem,50%-5rem,88rem)] desktop:min-[90rem]:min-w-max desktop:compact:w-[min(100%-4rem/0.75,clamp(78rem/0.75,50%-3rem/0.75,88rem/0.75))] desktop:compact:min-w-max"
        >
          <div class="flex flex-col items-center justify-center mr-auto">
            <div class="h-8">
              <img
                class="block h-full aspect-[1364/259]"
                src=${assetUrl("images/OpenFrontLogo.svg")}
                alt="OpenFront"
              />
            </div>
            <div
              id="game-version"
              class="l-header__highlightText text-center"
            ></div>
          </div>
          <button
            class="nav-menu-item ${
              currentPage === "page-play" ? "active" : ""
            } text-white/70 hover:text-malibu-blue  font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue "
            data-page="page-play"
            data-i18n="main.play"
          ></button>
          <!-- Desktop Navigation Menu Items -->
          <div class="relative no-game-portal">
            <button
              class="nav-menu-item ${
                currentPage === "page-item-store" ? "active" : ""
              } text-white/70 hover:text-malibu-blue  font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue "
              data-page="page-item-store"
              data-i18n="main.store"
              @click=${this._notifications.onStoreClick}
            ></button>
            ${
              this.storeNewBadge.shown()
                ? newBadge("absolute -top-3.5 -right-6")
                : this._notifications.showStoreDot()
                  ? html`
                      <span
                        class="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full animate-ping"
                      ></span>
                      <span
                        class="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full"
                      ></span>
                    `
                  : ""
            }
          </div>
          <div class="relative">
            <button
              class="nav-menu-item ${
                currentPage === "page-inventory" ? "active" : ""
              } text-white/70 hover:text-malibu-blue font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue"
              data-page="page-inventory"
              data-i18n="main.inventory"
            ></button>
            ${
              this._notifications.showInventoryDot()
                ? html`
                    <span
                      data-nav-inventory-dot
                      class="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full animate-ping"
                    ></span>
                    <span
                      class="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full"
                    ></span>
                  `
                : ""
            }
          </div>
          <button
            class="nav-menu-item text-white/70 hover:text-malibu-blue  font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue "
            data-page="page-leaderboard"
            data-i18n="main.leaderboard"
          ></button>
          <button
            class="no-game-portal nav-menu-item text-white/70 hover:text-blue-500 font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-blue-500"
            data-page="page-clan"
            data-i18n="main.clans"
          ></button>
          <div class="relative no-game-portal mr-auto">
            <button
              class="nav-menu-item text-white/70 hover:text-malibu-blue font-medium tracking-wider uppercase cursor-pointer transition-colors [&.active]:text-malibu-blue"
              data-page="page-scenarios"
              data-i18n="main.scenarios"
            ></button>
            ${
              featureSeen("scenarios")
                ? ""
                : newBadge("absolute -top-3.5 -right-6")
            }
          </div>
          <!-- Utility cluster: bell, help, settings and the profile control are
             account/notification/utility affordances rather than page links,
             so they sit tight together behind a divider instead of in the nav
             item list. -->
          <div
            class="flex items-center gap-1 pl-5 ml-1 border-l border-white/10"
          >
            <nav-utility-icons size="desktop"></nav-utility-icons>
            <nav-account-menu variant="desktop"></nav-account-menu>
          </div>
        </div>
        <div
          class="christmas-lights-strip absolute left-0 right-0 top-full h-0 overflow-visible pointer-events-none"
          aria-hidden="true"
        ></div>
        <div
          class="new-year-bunting absolute left-0 right-0 top-full h-0 overflow-visible pointer-events-none"
          aria-hidden="true"
        ></div>
      </nav>
    `;
  }
}
