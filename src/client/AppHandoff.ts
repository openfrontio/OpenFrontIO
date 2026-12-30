import { clientPlatform } from "./ClientPlatform";
import { isDesktopShell } from "./DesktopShell";
import { Platform } from "./Platform";
import { followParam } from "./replay/ReplayFollow";

// The Android app's flavours (openfront-desktop, apps/mobile/flavors.js): its
// package, and the site host its App Link filter opens lobby links for.
export interface AndroidApp {
  packageName: string;
  siteHost: string;
}

const PROD_APP: AndroidApp = {
  packageName: "io.openfront.android",
  siteHost: "openfront.io",
};
const STAGING_APP: AndroidApp = {
  packageName: "io.openfront.app.staging",
  siteHost: "openfront.dev",
};

// The app a page's players would install: prod for openfront.io, staging for
// openfront.dev and its branch previews. Anywhere else (localhost, a portal)
// has no app to offer.
export function androidAppFor(hostname: string): AndroidApp | null {
  if (hostname === "openfront.io" || hostname.endsWith(".openfront.io")) {
    return PROD_APP;
  }
  if (hostname === "openfront.dev" || hostname.endsWith(".openfront.dev")) {
    return STAGING_APP;
  }
  return null;
}

// An Android intent link for the lobby page at `path` (pathname and query).
// With the app installed, Android hands the app https://<siteHost><path>, the
// same link its App Link filter takes. Without it, Chrome follows the fallback
// to the app's Play Store page. Unlike a plain https link, this also leaves an
// in-app browser (Messenger, Discord), which keeps https links to itself.
export function androidAppJoinUrl(app: AndroidApp, path: string): string {
  // The app's filter has no /v/<version>/ prefix; invites never carry one.
  const appPath = path.replace(/^\/v\/[^/]+/, "");
  const store = `https://play.google.com/store/apps/details?id=${app.packageName}`;
  return (
    `intent://${app.siteHost}${appPath}#Intent;scheme=https;` +
    `package=${app.packageName};` +
    `S.browser_fallback_url=${encodeURIComponent(store)};end`
  );
}

// The app to offer for this lobby link, or null to join in the browser as
// usual: Android mobile web only, and not host, spectate or follow links,
// which stay where they were opened, as with the Steam handoff.
export function androidAppOffer(
  hostname: string,
  search: string,
): AndroidApp | null {
  if (clientPlatform() !== "web" || !Platform.isAndroid || isDesktopShell()) {
    return null;
  }
  const params = new URLSearchParams(search);
  if (params.has("host") || params.has("spectate")) return null;
  if (followParam(search) !== null) return null;
  return androidAppFor(hostname);
}

// Has to run straight from the click: Chrome only follows an intent link on a
// user gesture. If the app opens, this page stays where it is behind it.
export function openAndroidApp(app: AndroidApp): void {
  window.location.href = androidAppJoinUrl(
    app,
    window.location.pathname + window.location.search,
  );
}
