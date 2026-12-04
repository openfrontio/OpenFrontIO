import { describe, expect, it } from "vitest";
import { AttacksDisplay } from "../../src/client/hud/layers/AttacksDisplay";
import { MessageType, UnitType } from "../../src/core/game/Game";
import { GameUpdateType } from "../../src/core/game/GameUpdates";

const MY_SMALL_ID = 1;
const BOAT_ID = 42;

function makeBoat() {
  const boat = {
    isRetreating: false,
    active: true,
    isActive: () => boat.active,
    type: () => UnitType.TransportShip,
    transportShipState: () => ({ isRetreating: boat.isRetreating, troops: 0 }),
  };
  return boat;
}

function makeDisplay(boat: ReturnType<typeof makeBoat>) {
  let updates: Record<number, unknown[]> = {
    [GameUpdateType.UnitIncoming]: [
      {
        type: GameUpdateType.UnitIncoming,
        unitID: BOAT_ID,
        message: "",
        messageType: MessageType.NAVAL_INVASION_INBOUND,
        playerID: MY_SMALL_ID,
      },
    ],
  };
  const myPlayer = {
    isAlive: () => true,
    smallID: () => MY_SMALL_ID,
    incomingAttacks: () => [],
    outgoingAttacks: () => [],
    units: () => [],
  };
  const game = {
    inSpawnPhase: () => false,
    myPlayer: () => myPlayer,
    updatesSinceLastTick: () => {
      const u = updates;
      updates = { [GameUpdateType.UnitIncoming]: [] };
      return u;
    },
    unit: (id: number) => (id === BOAT_ID ? boat : undefined),
  };
  const d = new AttacksDisplay();
  (d as any).game = game;
  (d as any).requestUpdate = () => {};
  return d;
}

const incoming = (d: AttacksDisplay) => (d as any).incomingBoats as unknown[];

describe("AttacksDisplay incoming boats", () => {
  it("lists an enemy boat heading for my coast", () => {
    const boat = makeBoat();
    const d = makeDisplay(boat);
    d.tick();
    expect(incoming(d)).toEqual([boat]);
  });

  it("drops the boat once it retreats (#6638)", () => {
    const boat = makeBoat();
    const d = makeDisplay(boat);
    d.tick();
    expect(incoming(d)).toHaveLength(1);

    boat.isRetreating = true;
    d.tick();
    expect(incoming(d)).toEqual([]);
    expect((d as any).incomingBoatIDs.has(BOAT_ID)).toBe(false);
  });

  it("drops the boat once it is no longer active", () => {
    const boat = makeBoat();
    const d = makeDisplay(boat);
    d.tick();

    boat.active = false;
    d.tick();
    expect(incoming(d)).toEqual([]);
  });
});
