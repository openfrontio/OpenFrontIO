#version 300 es
precision highp float;

// The square cells that the boat wakes are drawn in, those of all boats in one buffer
// (WakePass.ts). WakeCells.ts says where they are and what is in them.

layout(location = 0) in vec4 aPlace; // its middle (tiles), tiles that the boat had made
                                     //   since at the last tick, and those of this tick
layout(location = 1) in float aOwner;
layout(location = 2) in uint aColor; // 0 = nothing, or see wake.frag.glsl

uniform mat3 uCamera;
uniform float uTickPart; // how much of the tick has passed, 0 to 1
uniform float uCellSize; // tiles

out vec2 vWorld;         // tiles
flat out float vMade;    // tiles that the boat has made since
flat out int vOwner;
flat out int vColor;

void main() {
  vMade = aPlace.z + aPlace.w * uTickPart;
  vOwner = int(aOwner + 0.5);
  vColor = int(aColor);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) - 0.5;
  // An empty cell has no size.
  vWorld = aPlace.xy + corner * (aColor == 0u ? 0.0 : uCellSize);
  vec3 clip = uCamera * vec3(vWorld, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}
