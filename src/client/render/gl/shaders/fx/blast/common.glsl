#version 300 es
precision highp float;

// The start of every blast shader: FxBlastPass puts it before the group's own
// file, which adds the styles and main().

in vec2 uv;                 // -1..1 across the blast's square, y down
flat in float age;          // 0..1 through the blast
flat in float seed;         // differs from place to place
flat in float tiles;        // the square's half width, in map tiles
flat in float lite;         // 1 = the small drawing made for warheads
flat in float pixelSize;    // tiles
flat in float fade;         // opacity of the whole blast
flat in float big;          // 1 = hydrogen bomb
flat in int kind;           // which style: BlastStyles.ts
flat in vec3 solid;         // the solid part's radius (tiles), its pace against
                            // the whole blast (not in Crystal and
                            // Shockwave: see there), and PLAIN
#define PLAIN solid.z       // 1 = without loose detail, in a crowd or far out
flat in vec3 knobs;         // the style's own settings, up to three
flat in vec3 ink[4];        // bright to dark; index it through paint()

out vec4 result;

float hash(float n) { return fract(sin(n * 31.31 + seed) * 7143.7); }
float h2(vec2 v) {
  return fract(sin(dot(v + seed * 0.37, vec2(127.1, 311.7))) * 43758.5453);
}
mat2 turn(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
float sat(float x) { return clamp(x, 0.0, 1.0); }
// 0 to 1, fast at first.
float easeOut(float x) { x = 1.0 - sat(x); return 1.0 - x * x; }

// Where the new styles draw this pixel: the middle of its art pixel, which is
// px tiles wide, in units of the blast's radius. Art pixels with a corner past
// that radius are left out whole, so nothing reaches further and none is cut.
vec2 artPixel(float px) {
  vec2 at = (floor(uv * tiles / px) + 0.5) * px;
  if (length(abs(at) + 0.5 * px) > solid.x) discard;
  return at / tiles;
}

// Draws this pixel in one of the four colors, or nothing when col is -1. Call it
// and artPixel() once in main(), outside the branches: Direct3D's compiler can
// fail when a discard is in a branch with a big function.
// Some drivers can't index an input with a variable, hence the copy.
void paint(int col) {
  if (col < 0) discard;
  vec3 inks[4] = vec3[4](ink[0], ink[1], ink[2], ink[3]);
  result = vec4(inks[col], fade);
}
