/**
 * In a team game the team colour replaces a pattern's primary colour. A
 * pattern that is mostly secondary would then show little of its team, so it
 * is drawn inverted: the same shape, with the majority in the team colour.
 */

import { decodePatternData } from "@openfront/shared/PatternDecoder";
import type { PlayerPattern } from "@openfront/shared/WireSchemas";
import { base64url } from "jose";

const HEADER_BYTES = 3;

/**
 * The pattern to draw for a player on a team. When more than half of it is
 * secondary, the bits are flipped and the two palette colours exchanged, so
 * the palette's primary becomes the accent and border. Otherwise, and for a
 * pattern without a palette (the theme then colours it in team shades), the
 * pattern is returned as it is.
 */
export function teamPattern(pattern: PlayerPattern): PlayerPattern {
  const palette = pattern.colorPalette;
  if (!palette) return pattern;

  let decoded: ReturnType<typeof decodePatternData>;
  try {
    decoded = decodePatternData(pattern.patternData, base64url.decode);
  } catch {
    // Whoever draws the pattern reports the bad data.
    return pattern;
  }

  const { width, height, bytes } = decoded;
  let secondary = 0;
  for (let i = 0; i < width * height; i++) {
    secondary += (bytes[HEADER_BYTES + (i >> 3)] >> (i & 7)) & 1;
  }
  if (secondary * 2 <= width * height) return pattern;

  const inverted = bytes.map((b, i) => (i < HEADER_BYTES ? b : b ^ 0xff));
  return {
    ...pattern,
    patternData: base64url.encode(inverted),
    colorPalette: {
      ...palette,
      primaryColor: palette.secondaryColor,
      secondaryColor: palette.primaryColor,
    },
  };
}
