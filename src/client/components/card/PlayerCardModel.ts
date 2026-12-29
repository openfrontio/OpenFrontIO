import type { Cosmetics } from "@openfront/shared/CosmeticSchemas";
import type { LevelBadge } from "@openfront/shared/LevelBadgeWire";
import type {
  PlayerCard,
  PlayerCardRefs,
  TrackerStat,
} from "@openfront/shared/PlayerCardSchemas";
import type { StaffRole } from "@openfront/shared/StaffTag";

// Everything one player card shows, resolved: equipped items looked up in
// the catalogue (an item the catalogue doesn't have is null, so the card
// shows the default for that slot rather than nothing at all; a title the
// catalogue doesn't have is no title). Taunts are held back: a saved one
// stays on the loadout, but isn't shown.
export interface PlayerCardView {
  username: string;
  clanTag: string | null;
  // The staff tag, shown in place of the clan tag. Display only.
  staff?: StaffRole;
  // Null for a player without a level (progression off, level hidden).
  badge: LevelBadge | null;
  background: {
    name: string;
    url: string;
    rarity: string;
    animation?: unknown;
  } | null;
  title: { name: string; text: string; accent?: string } | null;
  trackers: { stat: TrackerStat; value: number }[];
}

interface PlayerCardInput {
  username: string;
  clanTag: string | null;
  staff?: StaffRole;
  badge: LevelBadge | null;
  card?: PlayerCard | PlayerCardRefs | null;
}

export function buildPlayerCardView(
  input: PlayerCardInput,
  cosmetics: Cosmetics | null,
): PlayerCardView {
  const card = input.card ?? null;
  const bg =
    card?.background !== undefined
      ? cosmetics?.cardBackgrounds?.[card.background]
      : undefined;
  const title =
    card?.title !== undefined ? cosmetics?.cardTitles?.[card.title] : undefined;
  return {
    username: input.username,
    clanTag: input.clanTag,
    ...(input.staff === undefined ? {} : { staff: input.staff }),
    badge: input.badge,
    background:
      bg === undefined
        ? null
        : {
            name: bg.name,
            url: bg.url,
            rarity: String(bg.rarity),
            animation: bg.animation,
          },
    title:
      title === undefined
        ? null
        : { name: title.name, text: title.text, accent: title.accent },
    // A tracker with no value (win rate under 10 games) shows no line.
    trackers: (card?.trackers ?? []).flatMap((t) =>
      t.value === undefined ? [] : [{ stat: t.stat, value: t.value }],
    ),
  };
}

// The Standard card with nothing equipped: a preview of the card for a
// player who doesn't own one yet.
export function defaultPlayerCardView(
  username: string,
  clanTag: string | null,
  badge: LevelBadge | null = null,
): PlayerCardView {
  return {
    username,
    clanTag,
    badge,
    background: null,
    title: null,
    trackers: [],
  };
}

// A tracker's value as the card shows it: win rate as a whole percent
// ("57%"), the rest through formatTracker. Gold runs to billions, so it is
// short everywhere ("8.8B").
export function formatTrackerValue(
  stat: TrackerStat,
  value: number,
  compact: boolean,
): string {
  if (stat === "win_rate" && Number.isFinite(value)) {
    return `${Math.round(value)}%`;
  }
  return formatTracker(value, compact || stat === "gold_earned");
}

// A tracker's value: "38,912", or "38.9k" / "1.2M" / "8.8B" where space is
// short.
// "—" for a value that isn't known (NaN: the Inventory's preview of a stat
// the server hasn't sent).
export function formatTracker(value: number, compact: boolean): string {
  if (!Number.isFinite(value)) return "—";
  if (!compact || Math.abs(value) < 1000) return value.toLocaleString();
  const [divisor, suffix] =
    Math.abs(value) >= 1_000_000_000
      ? [1_000_000_000, "B"]
      : Math.abs(value) >= 1_000_000
        ? [1_000_000, "M"]
        : [1000, "k"];
  const shown = Math.floor((value / divisor) * 10) / 10;
  return `${shown % 1 === 0 ? shown.toFixed(0) : shown.toFixed(1)}${suffix}`;
}
