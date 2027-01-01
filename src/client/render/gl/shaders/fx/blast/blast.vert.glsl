#version 300 es
precision highp float;

// One square or octagon per blast, as wide as it is by now. See the layout table in
// FxBlastPass.ts.
layout(location = 0) in vec2 aPos;    // corner, -1..1, or 2 or 3 (see main)
layout(location = 1) in vec4 aPlace;  // x, y, radius (tiles), age 0..1
layout(location = 2) in vec4 aLook;   // seed, lite, pixelSize, fade
layout(location = 3) in vec4 aKnobs;  // the style's own settings, solid radius
layout(location = 4) in vec4 aSolid;  // solid pace, kind, big, plain
layout(location = 5) in vec3 aInk0;
layout(location = 6) in vec3 aInk1;
layout(location = 7) in vec3 aInk2;
layout(location = 8) in vec3 aInk3;
// Where it goes in the sheet: middle and half its width (texels), and the size of
// a block (tiles). All 0 for a blast drawn straight on the map.
layout(location = 9) in vec4 aArea;
// How much of its radius it reaches at this moment, 0 to 1: blastReach(). Where the
// corners of that square are cut off: blastCut(). And how wide its hole is: blastHole().
layout(location = 10) in vec3 aReach;

uniform mat3 uCamera;
uniform float uSheet; // the sheet's width when drawing on it, 0 for the map

invariant gl_Position; // as in sheet.vert.glsl

// Named as the style code uses them; common.glsl says what each one is.
// Unpacked they use 15 vectors, WebGL2's guaranteed minimum: don't add another.
out vec2 uv;
flat out float age;
flat out float seed;
flat out float tiles;
flat out float lite;
flat out float pixelSize;
flat out float fade;
flat out float big;
flat out int kind;
flat out vec3 solid;
flat out vec3 knobs;
flat out vec3 ink[4];

void main() {
  tiles = aPlace.z;
  // A 2 stands for where the corner is cut off, a 3 for a side of the hole:
  // SHAPE_VERTS in FxBlastPass.ts.
  vec2 at = mix(aPos, sign(aPos) * aReach.y, greaterThan(abs(aPos), vec2(1.5)));
  if (max(abs(aPos.x), abs(aPos.y)) > 2.5) at = aPos / 3.0 * aReach.z;
  uv = at * aReach.x;
  age = aPlace.w;
  seed = aLook.x;
  lite = aLook.y;
  pixelSize = aLook.z;
  fade = aLook.w;
  knobs = aKnobs.xyz;
  solid = vec3(aKnobs.w, aSolid.x, aSolid.w);
  kind = int(aSolid.y + 0.5);
  big = aSolid.z;
  ink[0] = aInk0;
  ink[1] = aInk1;
  ink[2] = aInk2;
  ink[3] = aInk3;

  vec2 world = aPlace.xy + 0.5 + at * aReach.x * tiles; // from the middle of the tile
  vec3 clip = uCamera * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);

  if (uSheet > 0.0) {
    // A texel to a block, with the color's number for its color.
    uv = at * aArea.z * aArea.w / tiles;
    for (int i = 0; i < 4; i++) ink[i] = vec3(float(i + 1) / 255.0, 0.0, 0.0);
    gl_Position = vec4((aArea.xy + at * aArea.z) * 2.0 / uSheet - 1.0, 0.0, 1.0);
  }
}
