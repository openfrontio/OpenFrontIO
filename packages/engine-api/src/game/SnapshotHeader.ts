import { ClientID, GameConfig } from "../Schemas";
import { PlayerID, PlayerType } from "./GameTypes";

/** What a snapshot holds that a host needs before it can restore it. */
export interface SnapshotHeader {
  format: number;
  gitCommit: string;
  gameID: string | null;
  tick: number;
  gameConfig: GameConfig;
  /** The human players, by the clientID their intents must carry. */
  humans: { clientID: ClientID; name: string }[];
  /**
   * Every player the snapshot restores, in its order, with the name and type
   * the restored player takes.
   */
  players: { id: PlayerID; name: string; type: PlayerType }[];
}
