import { afterEach, describe, expect, it, vi } from "vitest";
import { Camera } from "../../../../src/client/render/gl/Camera";
import {
  NamePass,
  targetPlateFloor,
} from "../../../../src/client/render/gl/passes/name-pass";
import { PLAYER_DATA_COLS } from "../../../../src/client/render/gl/passes/name-pass/DataTextures";
import { FlagAtlasArray } from "../../../../src/client/render/gl/passes/name-pass/FlagAtlasArray";
import {
  LINES_PER_PLAYER,
  MAX_CHARS,
} from "../../../../src/client/render/gl/passes/name-pass/Types";
import { SkinAtlasArray } from "../../../../src/client/render/gl/passes/SkinAtlasArray";

describe("NamePass verified badge hover", () => {
  it("includes verified badge in nameplate hover bounding box", () => {
    const slot: any = { alive: true, startTime: 0, nameHalfWidth: 50 };
    for (const k of ["srcX", "tgtX"]) slot[k] = 100;
    for (const k of ["srcY", "tgtY"]) slot[k] = 200;
    for (const k of ["srcScale", "tgtScale"]) slot[k] = 10;
    slot.static = { smallID: 42, verified: true };

    const pass = Object.create(NamePass.prototype) as any;
    const name: any = {
      lerpSpeed: 10,
      nameScaleCap: 10,
      troopSizeMultiplier: 0.8,
    };
    name.nameScaleFactor = 1;
    Object.assign(pass, {
      settings: { name },
      slots: new Map([["p1", slot]]),
      fontBase: 32,
      fontSize: 32,
    });

    const cameraMatrix = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    pass.setMouseWorldPos(145, 182);
    expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(42);
    slot.static.verified = false;
    expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(0);
  });
});

describe("NamePass targeted nameplate hover", () => {
  it("uses the camera-dependent target boost", () => {
    const slot: any = {
      alive: true,
      startTime: 0,
      nameHalfWidth: 50,
      target: false,
      flagLayerIdx: -1,
      emojiAtlasIdx: -1,
    };
    for (const k of ["srcX", "tgtX"]) slot[k] = 100;
    for (const k of ["srcY", "tgtY"]) slot[k] = 200;
    for (const k of ["srcScale", "tgtScale"]) slot[k] = 10;
    slot.static = { smallID: 42, verified: false };

    const pass = Object.create(NamePass.prototype) as any;
    const name: any = {
      lerpSpeed: 10,
      nameScaleCap: 10,
      nameScaleFactor: 1,
      cullThreshold: 0.1,
      troopSizeMultiplier: 0.8,
      statusRowOffset: 0.6,
      emojiRowOffset: 0.6,
    };
    Object.assign(pass, {
      settings: { name },
      slots: new Map([["p1", slot]]),
      fontBase: 32,
      fontSize: 32,
    });

    const cameraMatrix = new Float32Array([0.001, 0, 0, 0, 0.001, 0, 0, 0, 1]);
    pass.setMouseWorldPos(160, 160);

    // This cursor position is outside the unboosted nameplate bounds.
    expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(0);

    // Targeting scales the plate to its floor (here the cull threshold),
    // expanding the bounds.
    slot.target = true;
    expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(42);

    // Here the boost is 2, so the cursor remains outside the plate.
    const zoomedMatrix = new Float32Array([0.002, 0, 0, 0, 0.002, 0, 0, 0, 1]);
    expect(pass.hitTestNamePlate(1, zoomedMatrix, 0.1)).toBe(0);

    // The flag extends the hitbox beyond the name text on the left.
    slot.flagLayerIdx = 0;
    pass.setMouseWorldPos(-150, 200);
    expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(42);

    // Without a flag, the same position stays outside the plate.
    slot.flagLayerIdx = -1;
    expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(0);
  });
});

describe("targeted plate floor", () => {
  afterEach(() => {
    window.devicePixelRatio = 1;
  });

  it("keeps the target mark about 12 CSS px tall, measured through the camera", () => {
    for (const dpr of [1, 2]) {
      for (const cssWidth of [1920, 1280]) {
        window.devicePixelRatio = dpr;
        // The renderer sizes its canvas as the Camera does: round(css * dpr).
        const camera = new Camera(10000, 5000);
        camera.resize(cssWidth, 800);
        camera.zoomTo(camera.minZoom);
        const matrix = camera.getMatrix();

        const textDraw = vi.fn();
        const slot: any = {
          alive: true,
          startTime: 0,
          nameHalfWidth: 50,
          target: true,
          flagLayerIdx: -1,
          emojiAtlasIdx: -1,
          srcX: 5000,
          tgtX: 5000,
          srcY: 2500,
          tgtY: 2500,
          srcScale: 1,
          tgtScale: 1,
          static: { smallID: 42, verified: false },
        };
        const pass = Object.create(NamePass.prototype) as any;
        Object.assign(pass, {
          settings: {
            name: {
              lerpSpeed: 10,
              nameScaleCap: 10,
              nameScaleFactor: 1,
              cullThreshold: 0.008,
              troopSizeMultiplier: 0.8,
              statusRowOffset: 0.6,
              emojiRowOffset: 0.6,
            },
            passEnabled: { nameDebug: false },
          },
          slots: new Map([["p1", slot]]),
          fontBase: 32,
          fontSize: 32,
          gl: { canvas: { width: Math.round(cssWidth * dpr) } },
          textProgram: { ready: true, draw: textDraw },
          statusIconProgram: { draw: vi.fn() },
          iconProgram: { draw: vi.fn() },
          stringDataDirty: false,
          cursorDataDirty: false,
          playerDataDirty: false,
          vao: {},
          maxPlayers: 1,
          highlightOwnerID: 0,
        });
        pass.draw(matrix, 1);
        const floor = textDraw.mock.calls[0][7];

        // The shaders boost a targeted plate until its line, measured with
        // the matrix's x scale, reaches the floor; the status row draws the
        // mark 1.1 lines tall. Put that on screen with the camera.
        const lineWorld = floor / Math.hypot(matrix[0], matrix[3]);
        const markWorld = 1.1 * lineWorld;
        const top = camera.worldToScreen(5000, 2500);
        const bottom = camera.worldToScreen(5000, 2500 + markWorld);
        expect(bottom.y - top.y).toBeCloseTo(12, 1);
      }
    }
  });

  it("never sits below the cull threshold, so the plate is always drawn", () => {
    expect(targetPlateFloor(0.5, 1920, 1)).toBe(0.5);
    expect(targetPlateFloor(0.008, 0, 1)).toBe(0.008);
  });

  it("grows the hover bounds of a targeted plate far zoomed out to match", () => {
    const slot: any = {
      alive: true,
      startTime: 0,
      nameHalfWidth: 50,
      target: true,
      flagLayerIdx: -1,
      emojiAtlasIdx: -1,
      srcX: 100,
      tgtX: 100,
      srcY: 200,
      tgtY: 200,
      srcScale: 10,
      tgtScale: 10,
      static: { smallID: 42, verified: false },
    };
    const pass = Object.create(NamePass.prototype) as any;
    Object.assign(pass, {
      settings: {
        name: {
          lerpSpeed: 10,
          nameScaleCap: 10,
          nameScaleFactor: 1,
          cullThreshold: 0.008,
          troopSizeMultiplier: 0.8,
          statusRowOffset: 0.6,
          emojiRowOffset: 0.6,
        },
      },
      slots: new Map([["p1", slot]]),
      fontBase: 32,
      fontSize: 32,
    });
    // Far out: the plate's line is 0.0025 clip units, under the threshold.
    const farOut = new Float32Array([0.0001, 0, 0, 0, 0.0001, 0, 0, 0, 1]);
    const floor = targetPlateFloor(0.008, 1920, 1);

    // The name reaches 100 + 50 * 25/32 * boost: 225 world units at the old
    // floor (the cull threshold), about 278 at the new one.
    pass.setMouseWorldPos(260, 200);
    expect(pass.hitTestNamePlate(1, farOut, 0.008)).toBe(0);
    expect(pass.hitTestNamePlate(1, farOut, floor)).toBe(42);

    pass.setMouseWorldPos(290, 200);
    expect(pass.hitTestNamePlate(1, farOut, floor)).toBe(0);

    // Untargeted, the plate is not boosted at all.
    slot.target = false;
    pass.setMouseWorldPos(260, 200);
    expect(pass.hitTestNamePlate(1, farOut, floor)).toBe(0);
  });
});

describe("NamePass hover test cost", () => {
  function plate(smallID: number, x: number, y: number): any {
    return {
      alive: true,
      startTime: 0,
      nameHalfWidth: 50,
      target: false,
      flagLayerIdx: 0,
      emojiAtlasIdx: -1,
      srcX: x,
      tgtX: x,
      srcY: y,
      tgtY: y,
      srcScale: 10,
      tgtScale: 10,
      static: { smallID, verified: true },
    };
  }

  function passWith(slots: any[]): any {
    const pass = Object.create(NamePass.prototype) as any;
    Object.assign(pass, {
      settings: {
        name: {
          lerpSpeed: 10,
          nameScaleCap: 10,
          nameScaleFactor: 1,
          cullThreshold: 0.1,
          troopSizeMultiplier: 0.8,
          statusRowOffset: 0.9,
          emojiRowOffset: 1.2,
        },
      },
      slots: new Map(slots.map((slot, i) => [`p${i}`, slot])),
      fontBase: 32,
      fontSize: 32,
    });
    return pass;
  }

  const cameraMatrix = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  it("works out the glide only for plates near the cursor", () => {
    const exp = vi.spyOn(Math, "exp");
    try {
      const pass = passWith([
        plate(1, 100, 200),
        plate(2, 5000, 5000),
        plate(3, -4000, 300),
      ]);
      pass.setMouseWorldPos(120, 200);
      expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(1);
      expect(exp).toHaveBeenCalledTimes(1);

      pass.setMouseWorldPos(2000, 2000);
      exp.mockClear();
      expect(pass.hitTestNamePlate(1, cameraMatrix, 0.1)).toBe(0);
      expect(exp).not.toHaveBeenCalled();
    } finally {
      exp.mockRestore();
    }
  });

  it("still finds a plate partway through its glide and growth", () => {
    const slot = plate(7, 0, 0);
    slot.tgtX = 1000;
    slot.tgtY = 400;
    slot.srcScale = 2;
    slot.tgtScale = 20;
    const pass = passWith([slot]);
    // Halfway there: 1 - e^(-10 t) = 0.5.
    const now = Math.log(2) / 10;
    pass.setMouseWorldPos(500, 200);
    expect(pass.hitTestNamePlate(now, cameraMatrix, 0.1)).toBe(7);
    pass.setMouseWorldPos(1000, 400);
    expect(pass.hitTestNamePlate(now, cameraMatrix, 0.1)).toBe(0);
  });
});

describe("NamePass draw hover-owner forwarding", () => {
  it("forwards the camera matrix and hover owner", () => {
    const nowSpy = vi.spyOn(performance, "now").mockReturnValue(1000);
    try {
      const slot: any = {
        alive: true,
        startTime: 0,
        nameHalfWidth: 50,
        target: true,
        flagLayerIdx: -1,
        emojiAtlasIdx: -1,
      };
      for (const k of ["srcX", "tgtX"]) slot[k] = 100;
      for (const k of ["srcY", "tgtY"]) slot[k] = 200;
      for (const k of ["srcScale", "tgtScale"]) slot[k] = 10;
      slot.static = { smallID: 42, verified: false };

      const textDraw = vi.fn();
      const statusDraw = vi.fn();
      const iconDraw = vi.fn();
      const pass = Object.create(NamePass.prototype) as any;
      const name: any = {
        lerpSpeed: 10,
        nameScaleCap: 10,
        nameScaleFactor: 1,
        cullThreshold: 0.1,
        troopSizeMultiplier: 0.8,
        statusRowOffset: 0.6,
        emojiRowOffset: 0.6,
      };
      const cameraMatrix = new Float32Array([
        0.001, 0, 0, 0, 0.001, 0, 0, 0, 1,
      ]);
      Object.assign(pass, {
        settings: { name, passEnabled: { nameDebug: false } },
        slots: new Map([["p1", slot]]),
        fontBase: 32,
        fontSize: 32,
        gl: { canvas: { width: 1920 } },
        textProgram: { ready: true, draw: textDraw },
        statusIconProgram: { draw: statusDraw },
        iconProgram: { draw: iconDraw },
        stringDataDirty: false,
        cursorDataDirty: false,
        playerDataDirty: false,
        vao: {},
        maxPlayers: 1,
        highlightOwnerID: 0,
      });

      pass.setMouseWorldPos(160, 160);
      pass.draw(cameraMatrix, 0.5);

      expect(textDraw.mock.calls[0][0]).toBe(cameraMatrix);
      expect(statusDraw.mock.calls[0][0]).toBe(cameraMatrix);
      expect(iconDraw.mock.calls[0][0]).toBe(cameraMatrix);
      expect(textDraw.mock.calls[0][6]).toBe(42);
      expect(statusDraw.mock.calls[0][3]).toBe(42);
      expect(iconDraw.mock.calls[0][3]).toBe(42);
      // Every program boosts targeted plates to the same floor.
      const floor = textDraw.mock.calls[0][7];
      expect(floor).toBeGreaterThanOrEqual(0.1);
      expect(statusDraw.mock.calls[0][4]).toBe(floor);
      expect(iconDraw.mock.calls[0][4]).toBe(floor);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("FlagAtlasArray disposal", () => {
  it("guards against upload and callbacks when disposed while image is loading", () => {
    let deleted = false;
    const fakeGl: any = {
      MAX_ARRAY_TEXTURE_LAYERS: 256,
      TEXTURE_2D_ARRAY: 0x8c1a,
      RGBA8: 0x8058,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      getParameter: () => 256,
      createTexture: () => ({}),
      deleteTexture: () => (deleted = true),
      bindTexture: () => {},
      texStorage3D: () => {},
      texParameteri: () => {},
      texSubImage3D: vi.fn(),
      generateMipmap: vi.fn(),
    };
    let onReady = false;
    const atlas = new FlagAtlasArray(fakeGl, () => (onReady = true));
    let onload: (() => void) | undefined;
    vi.stubGlobal(
      "Image",
      class {
        width = 32;
        height = 32;
        set onload(fn: () => void) {
          onload = fn;
        }
      },
    );
    atlas.request("http://example.com/flag.png");
    atlas.dispose();
    expect(deleted).toBe(true);
    onload?.();
    expect(fakeGl.texSubImage3D).not.toHaveBeenCalled();
    expect(onReady).toBe(false);
  });
});

describe("SkinAtlasArray", () => {
  it("reuses scratch canvas across uploads", () => {
    const sub = vi.fn();
    const gl: any = new Proxy(
      { createTexture: () => ({}), texSubImage3D: sub },
      { get: (t: any, k: string) => t[k] ?? (() => {}) },
    );
    let canvasCount = 0;
    const orig = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((t) => {
      if (t === "canvas") canvasCount++;
      return orig(t);
    });
    const atlas = new SkinAtlasArray(gl, [], () => {});
    const img = document.createElement("img");
    for (let i = 0; i < 2; i++) (atlas as any).uploadImage(img, i);
    expect(canvasCount).toBe(1);
    expect(sub).toHaveBeenCalledTimes(2);
    atlas.dispose();
  });
});

describe("NamePass capacity", () => {
  function fakeGl(maxTextureSize: number) {
    return {
      MAX_TEXTURE_SIZE: 0x0d33,
      TEXTURE_2D: 0x0de1,
      getParameter: () => maxTextureSize,
      bindTexture: () => {},
      texImage2D: vi.fn(),
    };
  }

  // A pass with room for `capacity` players and `players` registered, built
  // without a GL context (the constructor needs one for shaders and atlases).
  function makePass(capacity: number, players: number, maxTextureSize: number) {
    const pass = Object.create(NamePass.prototype) as any;
    const playerByID = new Map<string, any>();
    for (let i = 0; i < players; i++) {
      const id = `p${i}`;
      playerByID.set(id, { id, smallID: i + 1, displayName: `Tribe ${i}` });
    }
    const textRows = capacity * LINES_PER_PLAYER;
    Object.assign(pass, {
      gl: fakeGl(maxTextureSize),
      settings: { name: { lerpSpeed: 10 } },
      playerByID,
      slots: new Map(),
      playerColors: new Map(),
      slotsWaitingForFlag: new Map(),
      slotsWaitingForCrown: new Map(),
      emojiCharToIndex: new Map(),
      maxPlayers: capacity,
      cpuPlayerData: new Float32Array(PLAYER_DATA_COLS * capacity * 4),
      cpuStringData: new Uint8Array(MAX_CHARS * textRows),
      cpuCursorData: new Float32Array(MAX_CHARS * textRows),
      stringRow: new Uint8Array(MAX_CHARS),
      cursorRow: new Float32Array(MAX_CHARS),
      glyph: {
        advance: new Float32Array(256),
        xOffset: new Float32Array(256),
        visW: new Float32Array(256),
      },
      kernTable: new Int8Array(256 * 256),
      slicePhase: 0,
      stringTex: {},
      cursorTex: {},
      playerDataTex: {},
      iconProgram: { setMaxPlayers: vi.fn() },
      statusIconProgram: { setMaxPlayers: vi.fn() },
      debugProgram: { setMaxPlayers: vi.fn() },
    });
    return pass;
  }

  function tick(pass: any, players: number) {
    const names = new Map<string, any>();
    const states = new Map<number, any>();
    for (let i = 0; i < players; i++) {
      names.set(`p${i}`, { x: i, y: i, size: 10 });
      states.set(i + 1, { isAlive: true, troops: 1000 });
    }
    pass.updateNames(names, states, true);
  }

  it("grows past the header's maxPlayers instead of overflowing", () => {
    const pass = makePass(4, 10, 16384);
    expect(() => tick(pass, 10)).not.toThrow();
    expect(pass.slots.size).toBe(10);
    expect(pass.maxPlayers).toBeGreaterThanOrEqual(10);
    expect(pass.cpuStringData.length).toBe(
      MAX_CHARS * pass.maxPlayers * LINES_PER_PLAYER,
    );
    expect(pass.cpuPlayerData.length).toBe(
      PLAYER_DATA_COLS * pass.maxPlayers * 4,
    );
    expect(pass.iconProgram.setMaxPlayers).toHaveBeenCalledWith(
      pass.maxPlayers,
    );
    // The last player's name row was written into the grown buffer.
    const last = pass.slots.get("p9");
    const row = last.index * LINES_PER_PLAYER * MAX_CHARS;
    expect(pass.cpuStringData[row]).not.toBe(0);
    // Later ticks keep working.
    expect(() => tick(pass, 10)).not.toThrow();
  });

  it("skips nameplates past the GPU's texture limit rather than throwing", () => {
    // MAX_TEXTURE_SIZE 8 holds 8 / LINES_PER_PLAYER = 4 players.
    const pass = makePass(2, 6, 8);
    expect(() => tick(pass, 6)).not.toThrow();
    expect(pass.maxPlayers).toBe(4);
    expect(pass.slots.size).toBe(4);
    expect(pass.slots.has("p5")).toBe(false);
    expect(() => tick(pass, 6)).not.toThrow();
  });
});
