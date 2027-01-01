#version 300 es
precision highp float;

// A blast's square on the map, looked up in the sheet (BlastSheet.ts). Its
// instances are those of blast.vert.glsl, and the square has to land on exactly
// the same pixels.
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aPlace;
layout(location = 2) in vec4 aLook;
layout(location = 5) in vec3 aInk0;
layout(location = 6) in vec3 aInk1;
layout(location = 7) in vec3 aInk2;
layout(location = 8) in vec3 aInk3;
layout(location = 9) in vec4 aArea;
layout(location = 10) in vec3 aReach;

uniform mat3 uCamera;

invariant gl_Position; // the same sum in both programs gives the same pixels
out vec2 uv;
flat out float tiles;
flat out float fade;
flat out vec4 area;
flat out vec3 ink[4];

void main() {
  tiles = aPlace.z;
  vec2 at = mix(aPos, sign(aPos) * aReach.y, greaterThan(abs(aPos), vec2(1.5)));
  if (max(abs(aPos.x), abs(aPos.y)) > 2.5) at = aPos / 3.0 * aReach.z;
  uv = at * aReach.x;
  fade = aLook.w;
  area = aArea;
  ink[0] = aInk0;
  ink[1] = aInk1;
  ink[2] = aInk2;
  ink[3] = aInk3;

  vec2 world = aPlace.xy + 0.5 + at * aReach.x * tiles;
  vec3 clip = uCamera * vec3(world, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}
