import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import { scriptedGameStart, TestDataMapLoader } from "../../util/ScriptedGame";

const self = Object.assign(new EventTarget(), { postMessage: vi.fn() });
const send = (data: object) =>
  self.dispatchEvent(new MessageEvent("message", { data }));
const posted = (type: string) =>
  self.postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === type);

afterAll(() => void vi.unstubAllGlobals());

test("catches up in small batches, without waiting for timers", async () => {
  vi.stubGlobal("self", self);
  await import("@openfront/engine/worker/Worker.worker");
  const start = scriptedGameStart();
  const { gameMap, gameMapSize } = start.config;
  const loader = new TestDataMapLoader("world");
  const map = await loadMapFiles(loader, gameMap, gameMapSize);
  send({ type: "init", id: "init", gameStartInfo: start, map });
  await vi.waitFor(() => expect(posted("initialized")).toHaveLength(1));

  vi.stubGlobal("setTimeout", vi.fn());
  for (let turnNumber = 0; turnNumber < 40; turnNumber++) {
    send({ type: "turn", turn: { turnNumber, intents: [] } });
  }
  const batches = () => posted("game_update_batch").map((m) => m.gameUpdates);
  await vi.waitFor(() => expect(batches().flat()).toHaveLength(40));
  expect(Math.max(...batches().map((b) => b.length))).toBeLessThanOrEqual(4);
});
