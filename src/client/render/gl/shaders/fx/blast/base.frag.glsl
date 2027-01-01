// Follows common.glsl. The normal burst's picture recolored, the Shockwave and
// Sparkles drawn over it, and Pixels. BURST_* come from FxBlastPass.

uniform sampler2D atlas; // the normal effects atlas
uniform highp sampler2D stamps; // the pictures of Sparkles

// The normal burst in the item's colors: each of its six shades becomes one of
// the four inks.
int burst() {
  int frame = min(int(age * float(BURST_FRAMES)), BURST_FRAMES - 1);
  ivec2 at = ivec2((uv * 0.5 + 0.5) * float(BURST_SIZE));
  at = clamp(at, 0, BURST_SIZE - 1);
  // A few flecks lie past the circle. Drop each art pixel whose far corner
  // does: measured from its center, so that none is cut in half.
  float middle = float(BURST_SIZE) * 0.5;
  vec2 corner = abs(vec2(at) + 0.5 - middle) + 0.5;
  bool isIn = length(corner) * tiles <= solid.x * middle;
  vec4 s = texelFetch(atlas, at + ivec2(frame * BURST_SIZE, BURST_TOP), 0);
  int col = 3;
  if (s.g > 0.45) col = 2;
  if (s.g > 0.82) col = 1;
  if (s.b > 0.9) col = 0;
  if (!isIn || s.a < 0.5) col = -1;
  return col;
}

const float PX = 2.0; // tiles in one art pixel of Shockwave and Sparkles

// A layered ring that breaks apart, a dashed echo ring behind it and sparks
// between them. knobs: thickness, 1 when it has no burst, and 1 when it doesn't
// waver (FULL_RINGS in FxBlastPass.ts). solid.y is how far it has spread, in tiles:
// ringSpread() in BlastLimits.ts, worked out once a blast and frame because this runs
// for every pixel.
int shockwave() {
  float t = floor(age * 26.0) / 26.0;
  vec2 w = (floor(uv * tiles / PX) + 0.5) * PX;
  float R = min(solid.y, tiles - 3.0); // so that the square doesn't cut it
  float r = length(w);
  int col = -1;

  // In art pixels. However thick, it stays a ring with a hole in it. BlastLimits.ts
  // has the same sums.
  float usual = max(knobs.x * (1.3 - 0.6 * t), 2.0), most = 0.6 * R / PX;
  // Most of a wide one is empty: only the ring, and the echo and sparks inside it, are
  // worth working out.
  float hole = R - (min(usual + 2.0, most) + 0.81) * PX;
  if (PLAIN < 0.5) hole = min(hole, R * 0.62 - 2.01 * PX);
  if (r > hole && r < R + 0.81 * PX) {
    float a = atan(w.y, w.x) / 6.2832 + 0.5, seg = floor(a * 44.0);
    float n = h2(vec2(seg, floor(age * 9.0))), k = h2(vec2(seg, 7.0));
    if (knobs.z > 0.5) n = 0.5;
    float d = (R + (n - 0.5) * PX * 1.6 - r) / PX;
    float band = min(usual + (k > 0.8 ? 2.0 : 0.0), most);
    if (d >= 0.0 && d < band && k > smoothstep(0.62, 1.04, t) * 1.05) {
      float q = d / band;
      col = d < 1.0 ? 0 : q < 0.45 ? 1 : q < 0.75 ? 2 : 3;
    }

    float echo = (R * 0.62 - r) / PX;
    float dash = h2(vec2(floor(a * 30.0 + t * 4.0), 3.0));
    if (PLAIN < 0.5 && t > 0.12 && t < 0.8 && echo >= 0.0 && echo < 2.0 && dash > 0.32 + t * 0.5)
      col = echo < 1.0 ? 1 : 2;

    float spark = h2(floor(w / PX));
    if (PLAIN < 0.5 && col < 0 && r < R - band * PX && r > R * 0.68 && spark > 0.955 + 0.04 * t)
      col = spark > 0.985 ? 0 : spark > 0.97 ? 1 : 2;
  }
  // The burst has the first moments to itself.
  bool isShown = solid.y >= min(24.0, tiles * 0.6);
  return knobs.y > 0.5 || isShown ? col : -1;
}

// Streaks that open into stars. The processor has drawn them already
// (SparklesStamp.ts): this looks up the block, 0 for nothing or else the color's
// number plus 1. knobs: the middle of its stamp (texels).
int sparkles() {
  ivec2 at = ivec2(floor(uv * tiles / PX)) + ivec2(knobs.xy);
  return int(texelFetch(stamps, at, 0).r * 255.0 + 0.5) - 1;
}

// A blast of big square blocks, shaded with ordered dither. It fills the damage
// area in two or three steps and burns out in place, while loose blocks fly on
// past it. Slam (33) throws out spokes, Split (34) cracks into plates and throws
// clusters, and Surge (35) burns from the middle behind a broken ring.
// knobs: block size (tiles), dither, spread density.
int pixels() {
  float px = knobs.x;
  // From here on, all lengths are in blocks.
  vec2 id = floor(uv * tiles / px), w = id + 0.5, corner = abs(w) + 0.5;
  float r = length(w), limit = solid.x / px, edge = tiles / px;

  // It moves in steps: 16 for the solid part (t), the same pace after it (late).
  float moves = floor(age * solid.y * 16.0);
  float t = moves / 16.0, late = moves / (16.0 * solid.y);
  int col = -1;

  // The solid part. The furthest corner decides, so no block passes the limit.
  if (t < 1.0 && dot(corner, corner) <= limit * limit) {
    // A 4x4 Bayer matrix, -0.5 to 0.5.
    vec2 m2 = mod(id, 2.0), m1 = floor(mod(id, 4.0) * 0.5);
    float B = (4.0 * mod(2.0 * m2.x + 3.0 * m2.y, 4.0)
      + mod(2.0 * m1.x + 3.0 * m1.y, 4.0) + 0.5) / 16.0 - 0.5;
    float d = r / limit, clump = h2(floor((id + 1.0) / 3.0));
    // How far it has spread, the color (0 is hottest) and when the block goes.
    float n = h2(id), grown, heat, gone;
    if (kind == 33) {
      grown = 0.64 + moves * 0.225;
      heat = 3.1 * d * d + 2.25 * t - 0.87;
      gone = 0.5 + 0.26 * n + 0.24 * clump;
    } else if (kind == 34) {
      grown = 0.5 + moves * 0.21;
      bool isCrack = min(mod(id.x + floor(id.y / 4.0), 4.0),
        mod(id.y + floor(id.x / 5.0), 4.0)) < 0.5;
      heat = 2.65 * d * d + 2.6 * t + clump * 0.85 - 1.0
        + (isCrack && t > 0.24 ? 1.35 : 0.0);
      gone = isCrack ? 0.385 + 0.2 * n : 0.61 + 0.28 * clump + 0.11 * n;
    } else {
      grown = 0.56 + moves * 0.24;
      // A hot band moves out once.
      heat = 2.2 * d + 2.2 * t - 0.76 - 1.6 * max(0.0, 1.0 - abs(d - 1.8 * t) * 4.0);
      gone = 0.38 + 0.32 * d + 0.21 * n + 0.09 * clump;
    }
    // The four blocks around the middle always show; FxBlastPass sees that they
    // fit.
    bool isIn = r < 0.72 || d < min(grown, 1.08) + 0.07 * (clump - 0.5);
    if (isIn && t < gone)
      col = int(clamp(floor(heat + knobs.y * B), 0.0, 3.0));
  }

  // The flying blocks: one packet to a slice of the circle, clear of the solid
  // part and not past the item's size, where the square would cut them.
  if (col < 0 && late > 0.045 && late < 0.985 && r > limit + 1.48
      && r < edge + 0.1 && max(corner.x, corner.y) <= edge + 0.00001) {
    float start = limit + 1.5, room = max(0.0, edge - limit - 1.55);
    // How far the first and the last of them can be, or a little past that. Most of a
    // wide one is empty: only what is between is worth working out.
    float first = 0.19, last = easeOut(late * 1.12), tail = 7.1, past = 1.1;
    if (kind == 34) {
      first = 0.0;
      last = smoothstep(0.08, 0.79, late + 0.09);
      tail = 2.5;
      past = 2.3;
    } else if (kind == 35) {
      first = 0.87;
      last = easeOut(late * 1.55);
      tail = 5.1;
    }
    if (r > start + room * first * last - tail && r < start + room * last + past) {
      float slices = lite > 0.5 ? min(10.0, knobs.z)
        : kind == 34 ? ceil(knobs.z * 0.55) : knobs.z;
      float n = h2(id), slice = (atan(w.y, w.x) / 6.2831853 + 0.5) * slices;
      float a = hash(floor(slice) + 11.0), b = hash(floor(slice) + 61.0);
      float wide = 6.2831853 * r / slices; // the slice's width here
      float side = abs(fract(slice) - 0.5 + (a - 0.5) * 0.35) * wide;
      // back is how far behind the front of the packet this block is.
      float back;
      bool hit;
      if (kind == 33) {
        float run = easeOut(late * 1.12);
        back = start + room * (0.19 + 0.81 * b) * run - r;
        hit = late < 0.72
          ? side < 0.96 && back > -0.85 && back < 3.0 + floor(5.0 * a)
          : side < 0.78 && back > -0.85 && back < 2.25;
      } else if (kind == 34) {
        // Loose clusters that set off one by one, come apart and get smaller.
        float run = smoothstep(0.08, 0.79, late + 0.18 * (a - 0.5));
        back = start - 0.1 + room * (0.12 + 0.88 * b) * run - r;
        float size = late < 0.72 ? 1.95 : 1.54;
        hit = side < size && abs(back) < size + 0.4 && late >= 0.07 + 0.22 * a
          && (late < 0.51 || n > late - 0.46)
          && (late <= 0.57 || side >= 0.58 || a <= 0.4);
      } else {
        float run = easeOut(late * 1.55);
        back = start + room * (0.87 + 0.13 * b) * run - r;
        hit = side < min(1.7, 0.35 * wide) && back > -0.5
          && back < (late < 0.6 ? 2.75 : 1.3);
        // A shorter echo behind it.
        if (a > 0.3 && late > 0.22 && abs(back - 4.0) < 1.0 && side < 0.86)
          hit = true;
      }
      if (lite > 0.5) hit = side < 0.83 && abs(back) < 1.05;
      // The gaps between them stay open, and each goes out at its own time.
      if (hit && side <= max(0.28, 0.5 * wide - 0.72) && late < 0.77 + 0.205 * b)
        col = int(clamp(
          floor(late * 2.6 + 0.56 * back + 0.55 * a + 0.44 * n), 0.0, 3.0));
    }
  }
  return col;
}

void main() {
  int col = -1;
  if (kind == 21) col = burst();
  else if (kind == 30) col = shockwave();
  else if (kind == 31) col = sparkles();
  else if (kind == 33 || kind == 34 || kind == 35) col = pixels();
  paint(col);
}
