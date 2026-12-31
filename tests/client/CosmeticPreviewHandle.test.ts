// The handle mountCosmeticPreview returns, with the WebGL component swapped
// for a stub: the lifecycle is what is under test, not rendering.

import { PREVIEW_TEAMS } from "../../src/client/cosmetic-preview/checks";
import { previewModule } from "../../src/client/cosmetic-preview/preview";

// vi.mock is hoisted above the import, so what it uses must be hoisted too.
const controls = vi.hoisted(() => ({
  zoomIn: vi.fn(),
  replay: vi.fn(),
  setSpeed: vi.fn(),
  setZoom: vi.fn(),
  setBlasts: vi.fn(),
  setTeams: vi.fn(),
  playWith: vi.fn(),
}));
const { zoomIn, replay, setSpeed, setZoom, setBlasts, setTeams, playWith } =
  controls;

vi.mock("../../src/client/components/cosmetics/CosmeticRenderCanvas", () => {
  class StubRenderCanvas extends HTMLElement {
    resolved: unknown;
    zoomIn = controls.zoomIn;
    zoomOut = vi.fn();
    redrawnExplosions = false;
    replay = controls.replay;
    setSpeed = controls.setSpeed;
    setZoom = controls.setZoom;
    setBlasts = controls.setBlasts;
    setTeams = controls.setTeams;
    playWith = controls.playWith;
  }
  customElements.define("cosmetic-render-canvas", StubRenderCanvas);
  return {};
});

const { mountCosmeticPreview } = previewModule;

// An 8x8 pattern at scale 1 with diagonal stripes.
const PATTERN = "ADEYB4PB4HA4HA4";

describe("mountCosmeticPreview", () => {
  let host: HTMLElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    vi.clearAllMocks();
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("mounts one canvas on the first valid request", () => {
    host.append(document.createElement("p"));
    const { result } = mountCosmeticPreview(host, {
      type: "pattern",
      pattern: PATTERN,
    });
    expect(result).toEqual({ ok: true });
    expect(host.children).toHaveLength(1);
    expect(host.firstElementChild?.tagName).toBe("COSMETIC-RENDER-CANVAS");
  });

  test("an invalid first request leaves the host alone", () => {
    const placeholder = document.createElement("p");
    host.append(placeholder);
    const { result } = mountCosmeticPreview(host, {
      type: "skin",
      url: "http://insecure.example/s.png",
    });
    expect(result.ok).toBe(false);
    expect(host.firstElementChild).toBe(placeholder);
  });

  test("show() switches cosmetic on the same canvas", () => {
    const { handle } = mountCosmeticPreview(host, {
      type: "pattern",
      pattern: PATTERN,
    });
    const canvas = host.firstElementChild;
    expect(
      handle.show({
        type: "pattern",
        pattern: PATTERN,
        colors: ["#ff7f0e", "#06b6d4"],
      }),
    ).toEqual({ ok: true });
    expect(host.firstElementChild).toBe(canvas);
  });

  test("mounts once even while the host is not yet in the page", () => {
    host.remove();
    const { handle } = mountCosmeticPreview(host, {
      type: "pattern",
      pattern: PATTERN,
    });
    const canvas = host.firstElementChild;
    const sibling = document.createElement("span");
    host.append(sibling);
    handle.show({ type: "pattern", pattern: PATTERN });
    expect(host.firstElementChild).toBe(canvas);
    expect(host.lastElementChild).toBe(sibling);
  });

  test("destroy() is final: show() refuses and the host is left alone", () => {
    const { handle } = mountCosmeticPreview(host, {
      type: "pattern",
      pattern: PATTERN,
    });
    handle.destroy();
    expect(host.children).toHaveLength(0);

    const hostContent = document.createElement("p");
    host.append(hostContent);
    const result = handle.show({ type: "pattern", pattern: PATTERN });
    expect(result.ok).toBe(false);
    expect(host.children).toHaveLength(1);
    expect(host.firstElementChild).toBe(hostContent);

    handle.zoomIn();
    expect(zoomIn).not.toHaveBeenCalled();
  });

  const show = () =>
    mountCosmeticPreview(host, { type: "pattern", pattern: PATTERN }).handle;

  test("draws the new explosion styles, which the game does not yet", () => {
    show();
    expect(
      (host.firstElementChild as unknown as { redrawnExplosions: boolean })
        .redrawnExplosions,
    ).toBe(true);
  });

  test("replay(), setZoom() and setBlasts() reach the canvas", () => {
    const handle = show();
    handle.replay();
    expect(replay).toHaveBeenCalledTimes(1);
    for (const level of ["close", "far", "normal"] as const) {
      handle.setZoom(level);
      expect(setZoom).toHaveBeenLastCalledWith(level);
    }
    for (const blasts of ["crowd", "salvo", "single"] as const) {
      handle.setBlasts(blasts);
      expect(setBlasts).toHaveBeenLastCalledWith(blasts);
    }
  });

  test.each([
    [1, 1],
    [0.25, 0.25],
    [0, 0],
    [3, 1],
    [-1, 0],
    [Infinity, 1],
    [-Infinity, 0],
  ])("setSpeed(%s) plays at %s", (asked, played) => {
    show().setSpeed(asked);
    expect(setSpeed.mock.calls).toEqual([[played]]);
  });

  test("ignores values of the wrong type or outside the choices", () => {
    const handle = show();
    for (const rate of [NaN, "0.5", null, undefined])
      handle.setSpeed(rate as number);
    for (const level of ["closer", "toString", 2, undefined])
      handle.setZoom(level as "close");
    for (const blasts of ["five", "toString", true, undefined])
      handle.setBlasts(blasts as "salvo");
    for (const team of ["Bot", "red", "toString", 0, undefined])
      handle.setTeamView(team as "Red");
    expect(setSpeed).not.toHaveBeenCalled();
    expect(setZoom).not.toHaveBeenCalled();
    expect(setBlasts).not.toHaveBeenCalled();
    expect(setTeams).not.toHaveBeenCalled();
  });

  test("setTeamView() gives the canvas two teams, or none", () => {
    const handle = show();
    for (const team of PREVIEW_TEAMS) {
      handle.setTeamView(team);
      const { owner, neighbour } = setTeams.mock.lastCall![0];
      expect(owner).not.toEqual(neighbour);
    }
    expect(setTeams).toHaveBeenCalledTimes(7);
    handle.setTeamView(null);
    expect(setTeams).toHaveBeenLastCalledWith(null);
  });

  test("playWith() takes another live preview, or null", () => {
    const handle = show();
    const second = document.createElement("div");
    const other = mountCosmeticPreview(second, {
      type: "pattern",
      pattern: PATTERN,
    }).handle;
    handle.playWith(other);
    expect(playWith.mock.calls).toEqual([[second.firstElementChild]]);
    handle.playWith(null);
    expect(playWith).toHaveBeenLastCalledWith(null);

    other.destroy(); // which ends its link
    playWith.mockClear();
    for (const wrong of [other, handle, { ...handle }, {}, "a", 5, undefined])
      handle.playWith(wrong as typeof handle);
    expect(playWith).not.toHaveBeenCalled();
  });

  test("after destroy() the playback controls do nothing", () => {
    const handle = show();
    handle.destroy();
    playWith.mockClear();
    handle.playWith(show());
    handle.replay();
    handle.setSpeed(0.25);
    handle.setZoom("far");
    handle.setBlasts("crowd");
    handle.setTeamView("Red");
    for (const control of Object.values(controls))
      expect(control).not.toHaveBeenCalled();
  });
});
