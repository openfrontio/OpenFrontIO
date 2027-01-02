import { render } from "lit";
import { describe, expect, it, test, vi } from "vitest";
import { ReplayCamera } from "../../../src/client/replay/ReplayCamera";
import { replayViewerHref } from "../../../src/client/replay/ReplayEntry";
import {
  MOMENT_LEAD_IN,
  momentParam,
  tileCentre,
  type ReplayMoment,
} from "../../../src/client/replay/ReplayMoment";
import { ReplayViewer } from "../../../src/client/replay/ReplayViewer";
import { parseReplayViewerMoment } from "../../../src/client/replay/ReplayViewerRoute";

describe("the moment a link names", () => {
  it("reads the turn and the tile, in any case", () => {
    expect(momentParam("?player=SYNTH1&turn=1420&tile=77")).toEqual({
      turn: 1420,
      tile: 77,
    });
    expect(momentParam("?Turn=0")).toEqual({ turn: 0, tile: null });
  });

  it("ignores anything that isn't a whole number, and a tile alone", () => {
    expect(momentParam("")).toBeNull();
    expect(momentParam("?tile=77")).toBeNull();
    for (const bad of ["-1", "1.5", "1e3", "", "abc", "99999999999"]) {
      expect(momentParam(`?turn=${bad}`), bad).toBeNull();
    }
    expect(momentParam("?turn=5&tile=x")).toEqual({ turn: 5, tile: null });
  });

  it("comes back from the viewer's hash as it went in", () => {
    const moment = { turn: 1420, tile: 77 };
    const hash = replayViewerHref("abcd1234", "bbbb2222", moment).split("#")[1];
    expect(parseReplayViewerMoment(`#${hash}`)).toEqual(moment);
    expect(parseReplayViewerMoment("#replay-viewer=abcd1234")).toBeNull();
    expect(parseReplayViewerMoment("#other=abcd1234&turn=5")).toBeNull();
  });

  it("finds the tile on the map, and none off it", () => {
    expect(tileCentre(203, 100, 50)).toEqual({ x: 3.5, y: 2.5 });
    expect(tileCentre(5000, 100, 50)).toBeNull();
  });
});

describe("opening at the moment", () => {
  /** The viewer with a replay of `frames` frames so far, map 100x50. */
  function viewer(moment: ReplayMoment, frames: number) {
    const camera = new ReplayCamera(100, 50);
    const playback = {
      totalFrames: frames,
      pause: vi.fn(),
      frame: 0,
      playing: false,
      header: { mapWidth: 100, mapHeight: 50 },
      seek: vi.fn(async (_frame: number) => {}),
      play: vi.fn(),
    };
    const nameLocation = vi.fn<
      () => { x: number; y: number; size: number } | undefined
    >(() => ({ x: 20, y: 30, size: 5 }));
    const v = new ReplayViewer() as unknown as {
      awaiting: ReplayMoment | null;
      lookAtNamed: boolean;
      follow: string | null;
      gameLength: number | null;
      unverifiedNotice: boolean;
      renderNotices(): unknown;
      showMoment(): Promise<void>;
      togglePlay(frame?: number): void;
      seekByHand(frame: number): void;
    };
    Object.assign(v, {
      camera,
      playback,
      adapter: { focus: { nameLocation, clientID: () => "client01" } },
      follow: "client01",
      awaiting: moment,
      lookAtNamed: true,
    });
    return { v, camera, playback, nameLocation };
  }

  test("goes to just before it and looks at the tile, zoomed in", async () => {
    const { v, camera, playback } = viewer({ turn: 1420, tile: 203 }, 2000);
    await v.showMoment();
    expect(playback.seek).toHaveBeenCalledWith(1420 - MOMENT_LEAD_IN);
    expect([camera.x, camera.y]).toEqual([3.5, 2.5]);
    expect(camera.zoom).toBeGreaterThan(1);
    expect(v.awaiting).toBeNull();
    // The player's own glide must not pull the camera off the tile.
    expect(v.lookAtNamed).toBe(false);
  });

  test("looks at the player when there's no tile, or it's off the map", async () => {
    for (const tile of [null, 5000]) {
      const { v, camera } = viewer({ turn: 10, tile }, 2000);
      await v.showMoment();
      expect([camera.x, camera.y]).toEqual([20, 30]);
    }
  });

  test("stays on the whole map when the link's player isn't the one followed", async () => {
    for (const follow of [null, "client02"]) {
      const { v, camera, playback } = viewer({ turn: 1420, tile: null }, 2000);
      v.follow = follow;
      const zoom = camera.zoom;
      await v.showMoment();
      expect(playback.seek).toHaveBeenCalledWith(1420 - MOMENT_LEAD_IN);
      expect([camera.x, camera.y, camera.zoom]).toEqual([50, 25, zoom]);
    }
  });

  test("doesn't wait for a moment past the end of the game", async () => {
    const { v, playback } = viewer({ turn: 3000, tile: null }, 100);
    v.gameLength = 3000;
    await v.showMoment();
    expect(v.awaiting).toBeNull();
    expect(playback.seek).not.toHaveBeenCalled();
  });

  test("moving the replay while it seeks leaves the camera alone", async () => {
    for (const move of ["togglePlay", "seekByHand"] as const) {
      const { v, camera, playback } = viewer({ turn: 1420, tile: 203 }, 2000);
      let arrive = () => {};
      playback.seek.mockReturnValueOnce(new Promise((r) => (arrive = r)));
      const shown = v.showMoment();
      v[move](50);
      arrive();
      await shown;
      expect([camera.x, camera.y], move).toEqual([50, 25]);
    }
  });

  test("the unverified warning shows while it waits for the moment", () => {
    const { v } = viewer({ turn: 1420, tile: null }, 100);
    v.unverifiedNotice = true;
    const box = document.createElement("div");
    render(v.renderNotices(), box);
    expect(box.textContent).toContain("replay_viewer.unverified");
    expect(box.textContent).toContain("replay_viewer.awaiting_moment");
  });

  test("never seeks before the start", async () => {
    const { v, playback } = viewer({ turn: 10, tile: null }, 2000);
    await v.showMoment();
    expect(playback.seek).toHaveBeenCalledWith(0);
  });

  test("leaves the player to be looked at later when they aren't placed yet", async () => {
    const { v, camera, nameLocation } = viewer({ turn: 10, tile: null }, 2000);
    nameLocation.mockReturnValue(undefined);
    await v.showMoment();
    expect([camera.x, camera.y]).toEqual([50, 25]);
    expect(v.lookAtNamed).toBe(true);
  });

  test("waits until that part of the game is processed", async () => {
    const { v, playback } = viewer({ turn: 1420, tile: null }, 1420);
    await v.showMoment();
    expect(playback.seek).not.toHaveBeenCalled();
    expect(v.awaiting).not.toBeNull();
    playback.totalFrames = 1421;
    await v.showMoment();
    expect(playback.seek).toHaveBeenCalledTimes(1);
  });

  test("playing or seeking first cancels the jump", async () => {
    const played = viewer({ turn: 1420, tile: null }, 100);
    played.v.togglePlay();
    const sought = viewer({ turn: 1420, tile: null }, 100);
    sought.v.seekByHand(50);
    for (const { v, playback } of [played, sought]) {
      playback.totalFrames = 2000;
      playback.seek.mockClear();
      await v.showMoment();
      expect(playback.seek).not.toHaveBeenCalled();
    }
  });
});
