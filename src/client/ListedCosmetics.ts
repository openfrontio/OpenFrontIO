import {
  type Cosmetics,
  type Effect,
  isWaitingStyle,
} from "@openfront/shared/CosmeticSchemas";

/** Whether an effect's style waits for its switch. */
export function isWaitingEffect({ effectType, attributes }: Effect): boolean {
  return isWaitingStyle(effectType, attributes.type);
}

/**
 * The catalogue without what players can't come across yet: the effects whose style
 * waits for its switch, and each pack with one of them. Such a pack goes whole, as
 * nobody should buy what they can't see all of.
 */
export function listedCosmetics(cosmetics: Cosmetics): Cosmetics {
  const byType = Object.entries(cosmetics.effects ?? {});
  const waiting = new Set(
    byType
      .flatMap(([, byName]) => Object.values(byName ?? {}))
      .filter(isWaitingEffect)
      .map((effect) => effect.name),
  );
  if (waiting.size === 0) return cosmetics;
  return {
    ...cosmetics,
    effects: Object.fromEntries(
      byType.map(([effectType, byName]) => [
        effectType,
        Object.fromEntries(
          Object.entries(byName ?? {}).filter(
            ([, effect]) => !isWaitingEffect(effect),
          ),
        ),
      ]),
    ),
    packs: Object.fromEntries(
      Object.entries(cosmetics.packs ?? {}).filter(
        ([, { items }]) =>
          !items.some(
            ({ type, name }) => type === "effect" && waiting.has(name),
          ),
      ),
    ),
  };
}
