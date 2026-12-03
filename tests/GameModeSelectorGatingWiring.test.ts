// @vitest-environment jsdom
import type { PublicGames } from "@openfront/shared/WireSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientEnv } from "../src/client/ClientEnv";
import type { DesktopUpdateState } from "../src/client/DesktopShell";

// The component opens a public-lobby WebSocket the moment it connects. jsdom
// has no WebSocket worth talking to and this test is about the gate, not the
// lobby list, so the socket is a no-op -- except for retaining the update
// callback the real socket would drive off the wire. Without that, `lobbies`
// never leaves `null`, no public-lobby card ever renders, and
// `validateAndJoin` -- one of the four gated entry points -- goes untested by
// this whole file.
const { lobbiesCallbackRef } = vi.hoisted(() => ({
  lobbiesCallbackRef: { current: null as ((g: PublicGames) => void) | null },
}));

vi.mock("../src/client/LobbySocket", () => ({
  PublicLobbySocket: class {
    constructor(onUpdate: (g: PublicGames) => void) {
      lobbiesCallbackRef.current = onUpdate;
    }
    start(): void {}
    stop(): void {}
  },
}));

// The lobby modals load on demand; the stubs below stand in for loaded ones.
vi.mock("../src/client/LazyModals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/client/LazyModals")>()),
  whenModalLoaded: (_tag: string, open: () => void) => open(),
}));

// Registers <game-mode-selector> as a side effect.
import "../src/client/GameModeSelector";

/**
 * The pure predicate is covered in GameModeSelectorGating.test.ts. What that
 * cannot see is whether the predicate is actually CONSULTED at each entry
 * point -- a call site that forgets to ask still passes every unit test while
 * letting a stale client into a multiplayer game. So this mounts the real
 * component, drives it into a gated state through the real
 * `desktop-update-state` event the shell bridge dispatches, clicks the real
 * buttons, and asserts nothing proceeded.
 */
let selector: HTMLElement & { updateComplete: Promise<unknown> };
let joinOpen: ReturnType<typeof vi.fn>;
let hostOpen: ReturnType<typeof vi.fn>;
let wiggle: ReturnType<typeof vi.fn>;
let joinLobby: ReturnType<typeof vi.fn>;

function stub(tag: string, methods: Record<string, unknown>): void {
  const el = document.createElement(tag);
  Object.assign(el, methods);
  document.body.appendChild(el);
}

async function setUpdateState(state: DesktopUpdateState | null): Promise<void> {
  if (state !== null) {
    document.dispatchEvent(
      new CustomEvent("desktop-update-state", { detail: state }),
    );
  }
  await selector.updateComplete;
}

/** Clicks every button the selector renders. Returns how many it clicked. */
function clickEveryButton(): number {
  const buttons = Array.from(selector.querySelectorAll("button"));
  for (const button of buttons) button.click();
  return buttons.length;
}

beforeEach(async () => {
  // connectedCallback reads ClientEnv.gameCreationRate(), which throws without
  // the config the server normally injects into index.html.
  window.BOOTSTRAP_CONFIG = {
    gameEnv: "dev",
    numWorkers: 1,
    turnstileSiteKey: "",
    jwtAudience: "test",
    instanceId: "test",
    gitCommit: "test",
  };
  ClientEnv.reset();

  joinOpen = vi.fn();
  hostOpen = vi.fn();
  wiggle = vi.fn();
  joinLobby = vi.fn();
  stub("join-lobby-modal", { open: joinOpen });
  stub("host-lobby-modal", { open: hostOpen });
  stub("single-player-modal", { open: vi.fn() });
  stub("desktop-status-bar", { wiggle });
  (window as { showPage?: (id: string) => void }).showPage = vi.fn();
  // validateAndJoin dispatches "join-lobby" as a bubbling/composed CustomEvent
  // rather than calling a modal's open() -- catch it at the document the same
  // way Main.ts's real listener would.
  document.addEventListener("join-lobby", joinLobby as EventListener);

  lobbiesCallbackRef.current = null;
  selector = document.createElement("game-mode-selector") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  document.body.appendChild(selector);
  await selector.updateComplete;
});

afterEach(() => {
  document.removeEventListener("join-lobby", joinLobby as EventListener);
  document.body.innerHTML = "";
  window.BOOTSTRAP_CONFIG = undefined;
  ClientEnv.reset();
  vi.restoreAllMocks();
});

describe("the multiplayer gate at its real call sites", () => {
  it("mounts and, ungated, the multiplayer entry points do proceed", async () => {
    await setUpdateState({ status: "current", bytes: 0, total: 0 });

    expect(clickEveryButton()).toBeGreaterThan(0);

    // Establishes the control: these are genuinely reachable, so the
    // assertions below are about the gate and not about a broken mount.
    expect(joinOpen).toHaveBeenCalled();
    expect(hostOpen).toHaveBeenCalled();
    expect(wiggle).not.toHaveBeenCalled();
  });

  it("refuses every multiplayer entry point while an update is downloading", async () => {
    await setUpdateState({ status: "downloading", bytes: 1, total: 100 });

    clickEveryButton();

    expect(joinOpen).not.toHaveBeenCalled();
    expect(hostOpen).not.toHaveBeenCalled();
    // Refusing silently would look like a broken button; the click has to land
    // somewhere, and it lands on the snackbar.
    expect(wiggle).toHaveBeenCalled();
  });

  it("refuses while an update is staged, and marks the buttons aria-disabled", async () => {
    await setUpdateState({ status: "staged", bytes: 100, total: 100 });

    expect(
      selector.querySelectorAll('button[aria-disabled="true"]').length,
    ).toBeGreaterThan(0);

    clickEveryButton();

    expect(joinOpen).not.toHaveBeenCalled();
    expect(hostOpen).not.toHaveBeenCalled();
  });

  it("does not refuse on a failure the player cannot retry away", async () => {
    await setUpdateState({
      status: "failed",
      bytes: 0,
      total: 0,
      error: { kind: "refused", message: "403 from the WAF" },
    });

    clickEveryButton();

    expect(joinOpen).toHaveBeenCalled();
    expect(hostOpen).toHaveBeenCalled();
  });

  it("does refuse on a network failure, where Retry is a real remedy", async () => {
    await setUpdateState({
      status: "failed",
      bytes: 0,
      total: 0,
      error: { kind: "network", message: "offline" },
    });

    clickEveryButton();

    expect(joinOpen).not.toHaveBeenCalled();
    expect(hostOpen).not.toHaveBeenCalled();
  });

  it("does refuse on a hash-verification failure, which Retry can also fix", async () => {
    // Newly gating: the descriptor parsed, so we KNOW a newer version exists,
    // and the CDN bytes not matching it is something Retry can genuinely
    // resolve. Asserted here and not only against the pure predicate, so the
    // real call sites are covered for this kind too.
    await setUpdateState({
      status: "failed",
      bytes: 0,
      total: 0,
      error: { kind: "verify", message: "sha256 mismatch" },
    });

    clickEveryButton();

    expect(joinOpen).not.toHaveBeenCalled();
    expect(hostOpen).not.toHaveBeenCalled();
  });

  it("does not refuse on a malformed descriptor, which Retry cannot fix", async () => {
    await setUpdateState({
      status: "failed",
      bytes: 0,
      total: 0,
      error: { kind: "parse", message: "unsupported schemaVersion" },
    });

    clickEveryButton();

    expect(joinOpen).toHaveBeenCalled();
    expect(hostOpen).toHaveBeenCalled();
  });

  it("never gates the single-player card", async () => {
    const solo = vi.fn();
    (
      document.querySelector("single-player-modal") as HTMLElement & {
        open: unknown;
      }
    ).open = solo;

    await setUpdateState({ status: "downloading", bytes: 1, total: 100 });
    clickEveryButton();

    expect(solo).toHaveBeenCalled();
  });
});

// GrosFront: the home page no longer renders the public lobby card, the
// upcoming heading or the lobby grid, so their cases are gone. The public
// lobby list comes from the closed API, which a private server has not got.
