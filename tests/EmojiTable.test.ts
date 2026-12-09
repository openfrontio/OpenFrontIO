import {
  AllPlayers,
  PlayerInfo,
  PlayerType,
} from "@openfront/engine-api/game/GameTypes";
import {
  EmojiIntentSchema,
  flattenedEmojiTable,
} from "@openfront/engine-api/Schemas";
import { EmojiExecution } from "@openfront/engine/execution/EmojiExecution";
import emojiAtlasMeta from "../resources/atlases/emoji-atlas-meta.json";
import { setup } from "./util/Setup";

const CAT = 60;

describe("Emoji table", () => {
  // An index is what goes on the wire and into replays, so the table only grows
  it("keeps existing indices and appends the cat at 60", () => {
    expect(flattenedEmojiTable[0]).toBe("😀");
    expect(flattenedEmojiTable[58]).toBe("🐔");
    expect(flattenedEmojiTable[59]).toBe("🐀");
    expect(flattenedEmojiTable[CAT]).toBe("🐈");
    expect(flattenedEmojiTable).toHaveLength(61);
  });

  it("accepts the cat's index in an intent and nothing past it", () => {
    const intent = (emoji: number) =>
      EmojiIntentSchema.safeParse({
        type: "emoji",
        recipient: AllPlayers,
        emoji,
      }).success;
    expect(intent(CAT)).toBe(true);
    expect(intent(CAT + 1)).toBe(false);
  });

  it("has an atlas cell for every emoji, inside the atlas", () => {
    const { width, height, cellSize, cols, emojis } = emojiAtlasMeta as {
      width: number;
      height: number;
      cellSize: number;
      cols: number;
      emojis: Record<string, number>;
    };
    const rows = height / cellSize;
    for (const emoji of flattenedEmojiTable) {
      const cell = emojis[emoji];
      expect(cell, emoji).toBeDefined();
      expect(cell % cols, emoji).toBeLessThan(width / cellSize);
      expect(Math.floor(cell / cols), emoji).toBeLessThan(rows);
    }
  });

  it("sends the cat to everyone", async () => {
    const game = await setup("big_plains", {}, [
      new PlayerInfo("human", PlayerType.Human, "c1", "human"),
    ]);
    const human = game.player("human");
    game.addExecution(new EmojiExecution(human, AllPlayers, CAT));
    // The first tick initializes the execution, the second sends the emoji
    game.executeNextTick();
    game.executeNextTick();
    expect(human.outgoingEmojis()).toEqual([
      expect.objectContaining({ message: "🐈", recipientID: AllPlayers }),
    ]);
  });
});
