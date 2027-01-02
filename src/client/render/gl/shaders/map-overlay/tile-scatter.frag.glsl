#version 300 es
precision highp float;
precision highp int;

flat in uvec2 vState;

// R16UI or RG16UI color attachment — integer output type required.
layout(location = 0) out uvec4 fragColor;

void main() {
  fragColor = uvec4(vState, 0u, 0u);
}
