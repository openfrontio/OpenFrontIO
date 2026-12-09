import { beforeEach, describe, expect, it } from "vitest";

import { GameUpdates } from "@openfront/engine-api/game/GameTypes";
import {
  AllianceView,
  GameUpdateType,
} from "@openfront/engine-api/game/GameUpdates";
import { allianceRenewals } from "../../src/client/hud/layers/AllianceRenewals";
import type { GameView } from "../../src/client/view";

const ME = 1;
const ANNA = 2;

describe("alliance renewals", () => {
  let ticks: number;
  let alliances: AllianceView[];
  let game: GameView;

  const players = new Map(
    [ME, ANNA].map((id) => [
      `p${id}`,
      { id: () => `p${id}`, smallID: () => id },
    ]),
  );

  const asked = (playerID: number, allianceID = 7) =>
    ({
      [GameUpdateType.AllianceExtension]: [
        { type: GameUpdateType.AllianceExtension, playerID, allianceID },
      ],
    }) as unknown as GameUpdates;
  const alliance = () => alliances[0];

  beforeEach(() => {
    ticks = 1000;
    // In its window: it ends in 250 ticks, the window is the last 300.
    alliances = [
      {
        id: 7,
        other: `p${ANNA}`,
        createdAt: 0,
        expiresAt: 1250,
        hasExtensionRequest: true,
      },
    ];
    game = {
      ticks: () => ticks,
      myPlayer: () => ({ alliances: () => alliances }),
      player: (id: string) => players.get(id),
      config: () => ({ allianceExtensionPromptOffset: () => 300 }),
    } as unknown as GameView;
  });

  it("is one per game", () => {
    expect(allianceRenewals(game)).toBe(allianceRenewals(game));
    expect(allianceRenewals({ ...game } as GameView)).not.toBe(
      allianceRenewals(game),
    );
  });

  it("knows who asked to renew in the window", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));

    expect(renewals.allyAgreed(alliance())).toBe(true);
    expect(renewals.agreedBy(alliance(), ANNA)).toBe(true);
    expect(renewals.agreedBy(alliance(), ME)).toBe(false);
  });

  it("reads the same updates once, from either layer", () => {
    const renewals = allianceRenewals(game);
    const updates = asked(ANNA);
    renewals.read(updates);
    alliances = [{ ...alliance(), expiresAt: 4000 }];
    renewals.read(updates);
    alliances = [{ ...alliance(), expiresAt: 1250 }];

    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("forgets an ask that renewed the alliance on the same tick", () => {
    const renewals = allianceRenewals(game);
    // Both asked: the game extended the alliance on the tick it says so.
    alliances = [{ ...alliance(), expiresAt: ticks + 3000 }];
    renewals.read(asked(ANNA));

    expect(renewals.allyAgreed(alliance())).toBe(false);
    // Its next window starts afresh.
    ticks += 2800;
    renewals.read(null);
    expect(renewals.inWindow(alliance())).toBe(true);
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("forgets an ask once the alliance is renewed", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));
    ticks++;
    alliances = [{ ...alliance(), expiresAt: ticks + 3000 }];
    renewals.read(asked(ME));

    ticks += 2800;
    renewals.read(null);
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("does not count an ask from later in the game, after a replay seeks back", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));
    ticks = 990;
    renewals.read(null);

    expect(renewals.inWindow(alliance())).toBe(true);
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("forgets an ask once the alliance breaks or expires", () => {
    const renewals = allianceRenewals(game);
    renewals.read(asked(ANNA));
    const ended = alliance();
    alliances = [];
    renewals.read(null);

    // Were it somehow back, it would not have been asked.
    alliances = [ended];
    expect(renewals.allyAgreed(alliance())).toBe(false);
  });

  it("finds my alliance with a player", () => {
    const renewals = allianceRenewals(game);
    expect(renewals.allianceWith(players.get(`p${ANNA}`) as never)?.id).toBe(7);
    expect(renewals.allianceWith(players.get(`p${ME}`) as never)).toBe(
      undefined,
    );
  });
});
