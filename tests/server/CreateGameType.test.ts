import { CustomGameMap, GameType } from "@openfront/engine-api/game/GameTypes";
import { GameConfigPatchSchema } from "@openfront/engine-api/Schemas";
import {
  CreateGameInputSchema,
  isPrivateGameInput,
} from "@openfront/shared/WorkerSchemas";
import { describe, expect, it } from "vitest";
import { testGameConfig } from "../util/Wire";

// The create_game endpoint (src/server/Worker.ts) parses the body with
// CreateGameInputSchema and then only accepts private games.
function accepts(body: unknown): boolean {
  const parsed = CreateGameInputSchema.safeParse(body);
  expect(parsed.success).toBe(true);
  return isPrivateGameInput(parsed.data);
}

describe("create_game game type", () => {
  it("accepts a private game", () => {
    expect(accepts(testGameConfig({ gameType: GameType.Private }))).toBe(true);
  });

  it("rejects a public game", () => {
    expect(accepts(testGameConfig({ gameType: GameType.Public }))).toBe(false);
  });

  it("rejects a singleplayer game", () => {
    expect(accepts(testGameConfig({ gameType: GameType.Singleplayer }))).toBe(
      false,
    );
  });

  it("rejects a Custom map, whose files a lobby can't carry", () => {
    const body = testGameConfig({
      gameType: GameType.Private,
      gameMap: CustomGameMap,
    });
    expect(CreateGameInputSchema.safeParse(body).success).toBe(false);
    expect(
      GameConfigPatchSchema.safeParse({ gameMap: CustomGameMap }).success,
    ).toBe(false);
  });

  it("drops a customMap, which only a singleplayer game sets", () => {
    const body = {
      ...testGameConfig({ gameType: GameType.Private }),
      customMap: { id: "MAPTEST1", version: 1, hash: "ab".repeat(32) },
    };
    const parsed = CreateGameInputSchema.parse(body);
    expect(parsed).toBeDefined();
    expect(parsed).not.toHaveProperty("customMap");
  });

  it("accepts an empty body, which gets the private default", () => {
    const parsed = CreateGameInputSchema.parse({});
    expect(parsed).toBeUndefined();
    expect(isPrivateGameInput(parsed)).toBe(true);
  });
});
