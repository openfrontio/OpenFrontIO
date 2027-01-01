#version 300 es
precision highp float;

// Draws a blast from the sheet: which block this pixel is in, then its color.

uniform highp sampler2D sheet; // 0 for nothing, else the color's number plus 1

in vec2 uv;           // as in common.glsl
flat in float tiles;
flat in float fade;
flat in vec4 area;    // middle in the sheet (texels), half its width, and the
                      // tiles in a block
flat in vec3 ink[4];

out vec4 result;

void main() {
  // The same sum as artPixel() and pixels(), so that the edges of the blocks
  // are on the same pixels.
  ivec2 at = ivec2(floor(uv * tiles / area.w)) + ivec2(area.xy);
  int color = int(texelFetch(sheet, at, 0).r * 255.0 + 0.5) - 1;
  if (color < 0) discard;
  vec3 inks[4] = vec3[4](ink[0], ink[1], ink[2], ink[3]); // see paint()
  result = vec4(inks[color], fade);
}
