#version 300 es
precision highp float;
precision highp usampler2D;

uniform usampler2D uTrailTex;     // R16UI — trail texel: owner smallID (bits 0-11)
                                  //   + nuke bit (bit 12) + bit 13 for a tile that is in
                                  //   uTrailSteps; 0 = no trail
uniform sampler2D  uPalette;      // RGBA32F — player colors
uniform sampler2D  uAffiliation;  // RGBA8 — affiliation colors (row 0 = border, row 1 = unit)
uniform sampler2D  uEffect;       // RGBA32F — trail effect, keyed by ownerID. Stacked blocks
                                  //   of MAX_TRAIL_COLORS rows: block 0 = transportShipTrail,
                                  //   block 1 = nukeTrail. Within a block (rowBase = block start):
                                  //   row r = color r's rgb; spare alphas hold scalars:
                                  //   row 0.a = color count (0 = no effect → territory color),
                                  //   row 1.a = styleId (0 = gradient, 1 = transition,
                                  //     2 = flat: spiral, and a wake while those are off,
                                  //     FIRST_WAKE_STYLE_ID on = the boat wakes),
                                  //   row 2.a = scalar0 (gradient colorSize / transition freq),
                                  //   row 3.a = scalar1 (gradient movementSpeed)
#ifdef TRAIL_PATHS
// For the boat wakes, whose line depends on how far each tile is from the boat.
uniform usampler2D uTrailSteps;   // RG16UI — the tile's path (0 = none, a line as today)
                                  //   and its distance from where the path starts, in tiles.
                                  //   In pages, see TrailStepPages.ts
uniform usampler2D uTrailPages;   // R16UI — the page of each square of the map, from 1, or 0
uniform highp sampler2D uBoatHeads; // RGBA32F — how far along its path each boat is, in
                                  //   tiles, and the x and y of its tile, from path
                                  //   FIRST_BOAT_SLOT on
uniform int uHasBoatHeads;        // whether that one is there
uniform int uHasWakes;            // whether WakePass draws the wakes that move
uniform float uLineTime;          // seconds, or 0 with reduced motion
#endif
uniform vec2 uMapSize;
uniform float uTrailAlpha;
uniform float uTime;              // seconds, for animated effect styles
uniform int uAltView;

in vec2 vWorldPos;
out vec4 fragColor;

// The player's territory colour.
vec3 ownerColor(uint owner) {
  float u = (float(owner) + 0.5) / float(PALETTE_SIZE);
  return texture(uPalette, vec2(u, 0.25)).rgb;
}

#ifdef TRAIL_PATHS
// The path of a tile and how far along it the tile is, or 0.
uvec2 trailStep(ivec2 tile) {
  int page = int(texelFetch(uTrailPages, tile / PAGE_TILES, 0).r) - 1;
  if (page < 0) return uvec2(0u);
  ivec2 at = ivec2(page % PAGES_ACROSS, page / PAGES_ACROSS);
  return texelFetch(uTrailSteps, at * PAGE_TILES + tile % PAGE_TILES, 0).rg;
}

// The line of a boat with a wake. Its first number is the boat in uBoatHeads. WakeLines.ts
// does the same sums for wakeLine and wakeFade, so change both together.
// Alpha 0 = none.
vec4 boatLine(int boat, int owner, int style, int count, float distance, vec2 tile) {
  vec3 head = texelFetch(uBoatHeads, ivec2(boat, 0), 0).rgb;
  float behind = head.r - distance;
  float size = texelFetch(uEffect, ivec2(owner, 2), 0).a;

  if (style == WAKE_LINE_ID || style == WAKE_FADE_ID) {
    // Not over the boat, whose middle has its owner's colour. It is a diamond of two tiles
    // to each side (UnitPass), which is also right on a slant and where the way bends back.
    vec2 away = abs(tile - head.gb);
    if (away.x + away.y < 2.5) return vec4(0.0);
  }

  if (style == WAKE_LINE_ID) {
    // Bands that go 5 tiles a second back over the map, as the boat goes on. The 0.01
    // keeps the edge of a band on its tile on cards that round down a whole number.
    float band = floor((0.01 - distance - 5.0 * uLineTime) / size);
    int i = int(band - float(count) * floor((band + 0.5) / float(count)) + 0.5);
    return vec4(texelFetch(uEffect, ivec2(owner, i), 0).rgb, uTrailAlpha);
  }
  if (style == WAKE_FADE_ID) {
    // From the first colour at the boat to the second. It sways, there and back in 4
    // seconds. This is the one wake with blended colours.
    float sway = 0.125 * sin(uLineTime * 1.5707963);
    float part = clamp((behind / size + sway - 0.29) / 0.71, 0.0, 1.0);
    vec3 from = texelFetch(uEffect, ivec2(owner, 0), 0).rgb;
    vec3 to = texelFetch(uEffect, ivec2(owner, min(count, 2) - 1), 0).rgb;
    return vec4(mix(from, to, part), uTrailAlpha);
  }

  // Behind a wake that moves: its clearest colours in long bands that stand still, at 40%.
  // It comes as the wake goes, which is from 10 to 20.5 tiles back (wake.frag.glsl).
  int lineColors = 1;
  if (texelFetch(uEffect, ivec2(owner, WAKE_LINE_ROW + 1), 0).a > 0.5) lineColors = 2;
  if (texelFetch(uEffect, ivec2(owner, WAKE_LINE_ROW + 2), 0).a > 0.5) lineColors = 3;
  float band = floor(distance / 32.0);
  int i = int(band - float(lineColors) * floor((band + 0.5) / float(lineColors)) + 0.5);
  // The first number has the clearest colour's on top, for main().
  int color = (int(texelFetch(uEffect, ivec2(owner, WAKE_LINE_ROW + i), 0).a + 0.5) & 15) - 1;
  float shown = uHasWakes == 1 ? clamp((behind - 10.0) / 10.5, 0.0, 1.0) : 1.0;
  return vec4(texelFetch(uEffect, ivec2(owner, color), 0).rgb, 0.4 * shown);
}

#endif

void main() {
  ivec2 tc = ivec2(floor(vWorldPos));
  if (tc.x < 0 || tc.y < 0 || tc.x >= int(uMapSize.x) || tc.y >= int(uMapSize.y))
    discard;

  uint trailVal = texelFetch(uTrailTex, tc, 0).r;
  uint owner = trailVal & 0xFFFu;       // bits 0-11 = owner smallID
  if (owner == 0u) discard;
  uint isNuke = (trailVal >> 12) & 1u;  // bit 12 = nuke trail

#ifdef TRAIL_PATHS
  if (uAltView == 0 && ((trailVal >> 13) & 1u) == 1u) {  // bit 13 = it is in uTrailSteps
    uvec2 tileStep = trailStep(tc);
    int path = int(tileStep.x);
    int boat = path - FIRST_BOAT_SLOT;
    if (isNuke == 0u && uHasBoatHeads == 1 && boat >= 0 && boat < MAX_BOAT_PATHS) {
      int count = int(texelFetch(uEffect, ivec2(int(owner), 0), 0).a + 0.5);
      int style = int(texelFetch(uEffect, ivec2(int(owner), 1), 0).a + 0.5);
      if (count > 0 && style >= FIRST_WAKE_STYLE_ID) {
        fragColor = boatLine(boat, int(owner), style, count, float(tileStep.y), vec2(tc));
        if (fragColor.a == 0.0) discard;
        return;
      }
    }
  }
#endif

  vec3 color;
  float alpha = uTrailAlpha;
  if (uAltView != 0) {
    // Alt view recolors everything by affiliation — effects stay off so the
    // strategic overlay reads consistently.
    color = texelFetch(uAffiliation, ivec2(int(owner), 1), 0).rgb;
  } else {
    int o = int(owner);
    // Boat trails read block 0; nuke trails read block 1 (rows offset by
    // MAX_TRAIL_COLORS). The effect attributes are otherwise identical.
    int rowBase = isNuke == 1u ? MAX_TRAIL_COLORS : 0;
    int count = int(texelFetch(uEffect, ivec2(o, rowBase), 0).a + 0.5);
    int boatStyle = int(texelFetch(uEffect, ivec2(o, 1), 0).a + 0.5);
    if (count <= 0) {
      // No effect — fall back to the player's territory color.
      color = ownerColor(owner);
    } else if (isNuke == 0u && boatStyle >= FIRST_WAKE_STYLE_ID &&
               boatStyle != WAKE_LINE_ID && boatStyle != WAKE_FADE_ID) {
      // Behind a boat wake that moves, where it isn't known which boat's the tile is or
      // how far back: the clearest colour, as strong as the rest of that line.
      int numbers = int(texelFetch(uEffect, ivec2(o, WAKE_LINE_ROW), 0).a + 0.5);
      color = texelFetch(uEffect, ivec2(o, (numbers >> 4) - 1), 0).rgb;
      alpha = 0.4;
    } else if (count == 1) {
      // Single color — flat trail.
      color = texelFetch(uEffect, ivec2(o, rowBase), 0).rgb;
    } else if (int(texelFetch(uEffect, ivec2(o, rowBase + 1), 0).a + 0.5) >= 2) {
      // flat, in the first color. For spiral it is the missile's spine: the
      // vortex itself renders as ribbon geometry above this pass
      // (SpiralRibbonPass). wakeLine and wakeFade are flat too where it isn't known how
      // far back a tile is.
      color = texelFetch(uEffect, ivec2(o, rowBase), 0).rgb;
    } else if (int(texelFetch(uEffect, ivec2(o, rowBase + 1), 0).a + 0.5) == 1) {
      // transition — the whole trail is one color at a time, cross-fading
      // through the list over time. frequency = color changes per second.
      float frequency = texelFetch(uEffect, ivec2(o, rowBase + 2), 0).a;
      float t = uTime * frequency;
      int i = int(t) % count;
      int j = (i + 1) % count;
      vec3 a = texelFetch(uEffect, ivec2(o, rowBase + i), 0).rgb;
      vec3 b = texelFetch(uEffect, ivec2(o, rowBase + j), 0).rgb;
      color = mix(a, b, fract(t));
    } else {
      // gradient — cyclic gradient banded across the map (world-space diagonal),
      // scrolling over time so a moving trail shifts hue along it. colorSize
      // = band width in tiles; movementSpeed = tiles/sec the bands travel.
      float colorSize = max(texelFetch(uEffect, ivec2(o, rowBase + 2), 0).a, 0.001);
      float movementSpeed = texelFetch(uEffect, ivec2(o, rowBase + 3), 0).a;
      float cycle = colorSize * float(count);
      float phase =
        fract((vWorldPos.x + vWorldPos.y - uTime * movementSpeed) / cycle);
      float f = phase * float(count);
      int i = int(f) % count;
      int j = (i + 1) % count;
      vec3 a = texelFetch(uEffect, ivec2(o, rowBase + i), 0).rgb;
      vec3 b = texelFetch(uEffect, ivec2(o, rowBase + j), 0).rgb;
      color = mix(a, b, fract(f));
    }
  }
  fragColor = vec4(color, alpha);
}
