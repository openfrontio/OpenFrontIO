#version 300 es
precision highp float;
precision highp usampler2D;

// Boat wakes, in half-tile cells of one colour each (WakeCells.ts, WakePatterns.ts).

uniform usampler2D uTerrain; // R8UI, bit 7 = land
uniform sampler2D uEffect;   // the effect palette: rows 0 to 7 are the boat trail's
uniform ivec2 uMapSize;

in vec2 vWorld;
flat in float vMade;
flat in int vOwner;
flat in int vColor;          // the colour's number and one more, and SOFT_BIT if faint
out vec4 fragColor;

void main() {
  // The coast is where it is on the map, also inside a cell.
  ivec2 tile = ivec2(floor(vWorld));
  bool isOutside = tile.x < 0 || tile.y < 0 || tile.x >= uMapSize.x || tile.y >= uMapSize.y;
  if (isOutside) discard;
  if ((texelFetch(uTerrain, tile, 0).r & 128u) != 0u) discard;

  // Full for the first 10 tiles, then evenly to nothing at 20.5.
  float strength = clamp((41.0 - floor(vMade * 2.0 + 0.5)) / 21.0, 0.0, 1.0);
  vec3 color = texelFetch(uEffect, ivec2(vOwner, (vColor & COLOR_BITS) - 1), 0).rgb;
  fragColor = vec4(color, strength * (vColor >= SOFT_BIT ? 0.42 : 0.96));
}
