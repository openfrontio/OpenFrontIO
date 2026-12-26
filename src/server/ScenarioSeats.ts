import type { LobbyScenario } from "@openfront/engine-api/Schemas";
import { randomInt } from "crypto";

/**
 * Deals one of the scenario's nations to each of `players` players, at
 * random. In a team scenario each player joins a team with the fewest
 * players so far that has a nation left, so the teams stay as even as
 * their nations allow. The caller seats no more players than nations.
 */
export function dealScenarioNations(
  scenario: LobbyScenario,
  players: number,
): string[] {
  // A free-for-all scenario's nations are all on one "team".
  const left = new Map<string, string[]>();
  scenario.nations.forEach((id, i) => {
    const team = scenario.teams?.[i] ?? "";
    left.set(team, [...(left.get(team) ?? []), id]);
  });
  const seated = new Map<string, number>();
  const dealt: string[] = [];
  for (let p = 0; p < players; p++) {
    const open = [...left.keys()].filter((t) => left.get(t)!.length > 0);
    const fewest = Math.min(...open.map((t) => seated.get(t) ?? 0));
    const teams = open.filter((t) => (seated.get(t) ?? 0) === fewest);
    const team = teams[randomInt(teams.length)];
    const nations = left.get(team)!;
    dealt.push(nations.splice(randomInt(nations.length), 1)[0]);
    seated.set(team, fewest + 1);
  }
  return dealt;
}
