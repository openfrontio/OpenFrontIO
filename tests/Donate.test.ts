import {
  PlayerInfo,
  PlayerType,
  Relation,
} from "@openfront/engine-api/game/GameTypes";
import { GameID } from "@openfront/engine-api/Schemas";
import { DonateGoldExecution } from "@openfront/engine/execution/DonateGoldExecution";
import { DonateTroopsExecution } from "@openfront/engine/execution/DonateTroopExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { setup } from "./util/Setup";

describe("Donate troops to an ally", () => {
  it("Troops should be successfully donated", async () => {
    const gameID: GameID = "game_id";
    const game = await setup("ocean_and_land", {
      infiniteTroops: false,
      donateTroops: true,
    });

    const donorInfo = new PlayerInfo(
      "donor",
      PlayerType.Human,
      null,
      "donor_id",
    );
    const recipientInfo = new PlayerInfo(
      "recipient",
      PlayerType.Human,
      null,
      "recipient_id",
    );

    game.addPlayer(donorInfo);
    game.addPlayer(recipientInfo);

    const donor = game.player(donorInfo.id);
    const recipient = game.player(recipientInfo.id);

    // Spawn both players
    const spawnA = game.ref(0, 10);
    const spawnB = game.ref(0, 15);

    game.addExecution(
      new SpawnExecution(gameID, donorInfo, spawnA),
      new SpawnExecution(gameID, recipientInfo, spawnB),
    );

    // donor sends alliance request to recipient
    const allianceRequest = donor.createAllianceRequest(recipient);
    expect(allianceRequest).not.toBeNull();

    // recipient accepts the alliance request
    if (allianceRequest) {
      allianceRequest.accept();
    }

    // Ensure donor can actually donate the requested amount
    donor.addTroops(6000);
    const donorTroopsBefore = donor.troops();
    const recipientTroopsBefore = recipient.troops();
    game.addExecution(new DonateTroopsExecution(donor, recipientInfo.id, 5000));

    for (let i = 0; i < 5; i++) {
      game.executeNextTick();
    }

    expect(donor.troops() < donorTroopsBefore).toBe(true);
    expect(recipient.troops() > recipientTroopsBefore).toBe(true);
  });
});

describe("Donate gold to an ally", () => {
  it("Gold should be successfully donated", async () => {
    const game = await setup("ocean_and_land", {
      infiniteGold: false,
      donateGold: true,
    });
    const gameID: GameID = "game_id";

    const donorInfo = new PlayerInfo(
      "donor",
      PlayerType.Human,
      null,
      "donor_id",
    );
    const recipientInfo = new PlayerInfo(
      "recipient",
      PlayerType.Human,
      null,
      "recipient_id",
    );

    game.addPlayer(donorInfo);
    game.addPlayer(recipientInfo);

    const donor = game.player(donorInfo.id);
    const recipient = game.player(recipientInfo.id);

    // Spawn both players
    const spawnA = game.ref(0, 10);
    const spawnB = game.ref(0, 15);

    game.addExecution(
      new SpawnExecution(gameID, donorInfo, spawnA),
      new SpawnExecution(gameID, recipientInfo, spawnB),
    );

    // donor sends alliance request to recipient
    const allianceRequest = donor.createAllianceRequest(recipient);
    expect(allianceRequest).not.toBeNull();

    // recipient accepts the alliance request
    if (allianceRequest) {
      allianceRequest.accept();
    }
    game.executeNextTick();

    // Ensure donor can actually donate the requested amount
    donor.addGold(6000n);
    const donorGoldBefore = donor.gold();
    const recipientGoldBefore = recipient.gold();
    game.addExecution(new DonateGoldExecution(donor, recipientInfo.id, 5000));

    game.executeNextTick();
    game.executeNextTick();

    // 1 tick elapsed; PlayerExecution adds 100n passive income from workers
    const passiveIncome = 100n;
    expect(donor.gold()).toBe(donorGoldBefore - 5000n + passiveIncome);
    expect(recipient.gold()).toBe(recipientGoldBefore + 5000n + passiveIncome);
  });

  it("Gold should default to 1/3 when null is passed", async () => {
    const game = await setup("ocean_and_land", {
      infiniteGold: false,
      donateGold: true,
    });
    const dInfo = new PlayerInfo("d", PlayerType.Human, null, "d_id");
    const rInfo = new PlayerInfo("r", PlayerType.Human, null, "r_id");
    game.addPlayer(dInfo);
    game.addPlayer(rInfo);
    const donor = game.player(dInfo.id),
      recipient = game.player(rInfo.id);
    game.addExecution(
      new SpawnExecution("g", dInfo, game.ref(0, 10)),
      new SpawnExecution("g", rInfo, game.ref(0, 15)),
    );
    donor.createAllianceRequest(recipient)?.accept();
    game.executeNextTick();
    const donation = new DonateGoldExecution(donor, rInfo.id, null);
    donor.addGold(9000n);
    const goldBefore = donor.gold(),
      recBefore = recipient.gold();
    game.addExecution(donation);
    game.executeNextTick();
    game.executeNextTick();
    // 1 tick elapsed for donation transfer; PlayerExecution adds 100n passive income from workers
    const passiveIncome = 100n;
    const expectedDonation = goldBefore / 3n;
    expect(donor.gold()).toBe(goldBefore - expectedDonation + passiveIncome);
    expect(recipient.gold()).toBe(recBefore + expectedDonation + passiveIncome);
  });
});

describe("Donate troops to a non ally", () => {
  it("Troops should not be donated", async () => {
    const game = await setup("ocean_and_land", {
      infiniteTroops: false,
      donateTroops: true,
    });
    const gameID: GameID = "game_id";

    const donorInfo = new PlayerInfo(
      "donor",
      PlayerType.Human,
      null,
      "donor_id",
    );
    const recipientInfo = new PlayerInfo(
      "recipient",
      PlayerType.Human,
      null,
      "recipient_id",
    );

    game.addPlayer(donorInfo);
    game.addPlayer(recipientInfo);

    const donor = game.player(donorInfo.id);
    const recipient = game.player(recipientInfo.id);

    // Spawn both players
    const spawnA = game.ref(0, 10);
    const spawnB = game.ref(0, 15);

    game.addExecution(
      new SpawnExecution(gameID, donorInfo, spawnA),
      new SpawnExecution(gameID, recipientInfo, spawnB),
    );

    // Donor sends alliance request to Recipient
    const allianceRequest = donor.createAllianceRequest(recipient);
    expect(allianceRequest).not.toBeNull();

    // Donor rejects the Recipient
    if (allianceRequest) {
      allianceRequest.reject();
    }

    const donorTroopsBefore = donor.troops();
    const recipientTroopsBefore = recipient.troops();

    game.addExecution(new DonateTroopsExecution(donor, recipientInfo.id, 5000));
    game.executeNextTick();

    // Troops should not be donated since they are not allies
    expect(donor.troops() >= donorTroopsBefore).toBe(true);
    expect(recipient.troops() >= recipientTroopsBefore).toBe(true);
  });
});

describe("Donate Gold to a non ally", () => {
  it("Gold should not be donated", async () => {
    const game = await setup("ocean_and_land", {
      infiniteGold: false,
      donateGold: true,
    });
    const gameID: GameID = "game_id";

    const donorInfo = new PlayerInfo(
      "donor",
      PlayerType.Human,
      null,
      "donor_id",
    );
    const recipientInfo = new PlayerInfo(
      "recipient",
      PlayerType.Human,
      null,
      "recipient_id",
    );

    game.addPlayer(donorInfo);
    game.addPlayer(recipientInfo);

    const donor = game.player(donorInfo.id);
    const recipient = game.player(recipientInfo.id);

    // Spawn both players
    const spawnA = game.ref(0, 10);
    const spawnB = game.ref(0, 15);

    game.addExecution(
      new SpawnExecution(gameID, donorInfo, spawnA),
      new SpawnExecution(gameID, recipientInfo, spawnB),
    );

    // Donor sends alliance request to Recipient
    const allianceRequest = donor.createAllianceRequest(recipient);
    expect(allianceRequest).not.toBeNull();

    // Donor rejects the Recipient
    if (allianceRequest) {
      allianceRequest.reject();
    }

    const donorGoldBefore = donor.gold();
    const recipientGoldBefore = donor.gold();

    game.addExecution(new DonateGoldExecution(donor, recipientInfo.id, 5000));
    game.executeNextTick();

    // Gold should not be donated since they are not allies
    expect(donor.gold() >= donorGoldBefore).toBe(true);
    expect(recipient.gold() >= recipientGoldBefore).toBe(true);
  });
});

describe("Self donation prevention", () => {
  it("Should evaluate isFriendly(this) to true but disallow donating to self", async () => {
    const game = await setup("ocean_and_land", {
      infiniteGold: false,
      infiniteTroops: false,
      donateGold: true,
      donateTroops: true,
    });
    const gameID: GameID = "game_id";

    // Create a player with team=0/null (default/FFA)
    const playerInfo = new PlayerInfo(
      "player_self",
      PlayerType.Human,
      null,
      "self_id",
    );
    game.addPlayer(playerInfo);

    const player = game.player(playerInfo.id);
    const spawnA = game.ref(0, 10);

    game.addExecution(new SpawnExecution(gameID, playerInfo, spawnA));
    game.executeNextTick();

    // Assert player.isFriendly(player) === true
    expect(player.isFriendly(player)).toBe(true);

    // Assert canDonateGold and canDonateTroops return false for self
    expect(player.canDonateGold(player)).toBe(false);
    expect(player.canDonateTroops(player)).toBe(false);

    // Try executing DonateGoldExecution and DonateTroopsExecution on self
    player.addGold(1000n);
    player.addTroops(1000);
    const goldBefore = player.gold();
    const troopsBefore = player.troops();

    game.addExecution(new DonateGoldExecution(player, player.id(), 500));
    game.addExecution(new DonateTroopsExecution(player, player.id(), 500));
    game.executeNextTick();

    // Verify no changes occurred to gold or troops (execution failed/aborted)
    expect(player.gold()).toBeGreaterThanOrEqual(goldBefore);
    expect(player.troops()).toBeGreaterThanOrEqual(troopsBefore);
  });

  it("uses actual transferred balance when updating nation relation", async () => {
    const game = await setup(
      "ocean_and_land",
      {
        infiniteGold: false,
        infiniteTroops: false,
        donateGold: true,
        donateTroops: true,
      },
      [
        new PlayerInfo("s", PlayerType.Human, null, "s_id"),
        new PlayerInfo("n1", PlayerType.Nation, null, "n1_id"),
        new PlayerInfo("n2", PlayerType.Nation, null, "n2_id"),
      ],
    );
    const sender = game.player("s_id");
    const n1 = game.player("n1_id");
    const n2 = game.player("n2_id");
    sender.conquer(game.ref(0, 10));
    n1.conquer(game.ref(0, 12));
    n2.conquer(game.ref(0, 15));
    sender.createAllianceRequest(n1)?.accept();
    sender.createAllianceRequest(n2)?.accept();
    sender.addGold(1n);
    sender.setTroops(10_000);
    n2.setTroops(0);
    game.addExecution(
      new DonateGoldExecution(sender, "n1_id", 1_000_000),
      new DonateTroopsExecution(sender, "n2_id", 10_000),
    );
    game.executeNextTick(); // init with 10_000 troops
    sender.removeTroops(sender.troops() - 1); // drain before tick() runs
    game.executeNextTick();
    expect(n1.gold()).toBe(1n);
    expect(n2.troops()).toBe(1);
    expect(n1.relation(sender)).toBe(Relation.Neutral);
    expect(n2.relation(sender)).toBe(Relation.Neutral);
  });
});

// GrosFront: the lobby's donation toggles are off by default in free-for-all,
// yet allied humans must always be able to help each other.
describe("Donations between allied humans with the lobby toggles off", () => {
  async function allies() {
    const game = await setup("ocean_and_land", {
      infiniteTroops: false,
      donateGold: false,
      donateTroops: false,
    });
    const a = new PlayerInfo("a", PlayerType.Human, null, "a_id");
    const b = new PlayerInfo("b", PlayerType.Human, null, "b_id");
    const c = new PlayerInfo("c", PlayerType.Human, null, "c_id");
    game.addPlayer(a);
    game.addPlayer(b);
    game.addPlayer(c);
    game.addExecution(
      new SpawnExecution("game_id", a, game.ref(0, 10)),
      new SpawnExecution("game_id", b, game.ref(0, 15)),
      new SpawnExecution("game_id", c, game.ref(0, 5)),
    );
    for (let i = 0; i < 3; i++) game.executeNextTick();
    const [pa, pb, pc] = [a, b, c].map((i) => game.player(i.id));
    pa.createAllianceRequest(pb)?.accept();
    return { game, pa, pb, pc };
  }

  it("allies can donate gold and troops", async () => {
    const { pa, pb } = await allies();
    expect(pa.canDonateGold(pb)).toBe(true);
    expect(pa.canDonateTroops(pb)).toBe(true);
  });

  it("a player who is not an ally still cannot receive", async () => {
    const { pa, pc } = await allies();
    expect(pa.canDonateGold(pc)).toBe(false);
    expect(pa.canDonateTroops(pc)).toBe(false);
  });
});
