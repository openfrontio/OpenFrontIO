// Follows common.glsl. The styles that draw a picture: Mushroom, Implode,
// Circuit, Crystal, Bloom and Glitch.
//
// p is the place in units of the blast's radius, y down, and t the age in steps.

// A hydrogen bomb has room for more puffs, tracks and so on, unless it is plain.
#define MORE (big > 0.5 && PLAIN < 0.5)
// How many pictures there are of a whole blast.
#define STEPS (lite > 0.5 ? 10.0 : big > 0.5 ? 32.0 : 23.0)

// A stem of fire under a cap of puffs, over a ring of dust. The cap rolls up
// and comes apart into curls. knobs: cap width, stem width, puffs.
int mushroom(vec2 p, float t) {
  float gone = smoothstep(0.49, 1.0, t);
  float n = lite > 0.5 ? 4.0 : MORE ? knobs.z + 4.0
    : PLAIN > 0.5 ? min(knobs.z, 5.0) : knobs.z;
  // How far the cap reaches to the sides: its underside, or its outer puffs. When
  // a wide one would pass the edge the whole picture shrinks to fit, so that
  // nothing is cut off.
  float side = 1.0 - 1.0 / n;
  float wide = knobs.x * max(0.98, 0.325 + 0.84 * side - 0.10 * side * side);
  p *= max(wide, 1.0) / (0.45 + 0.55 * easeOut(t * 2.6));
  float x = abs(p.x), y = p.y + 0.22 * t;
  int col = -1;

  float dust = length(vec2(p.x / 0.84, (y - 0.49) / 0.18));
  if (dust < 1.0 - gone && dust > gone * 2.0)
    col = dust > 0.84 ? 3 : dust > 0.62 ? 2 : 1;

  float bend = y + 0.04;
  float stem = knobs.y
    * (0.17 + 0.55 * bend * bend + 0.03 * sin(19.0 * y - 11.0 * t));
  if (y < 0.57 - gone && y > -0.35 && x < stem * (1.0 - gone))
    col = x > stem * 0.76 ? 3 : x > stem * 0.51 ? 2 : x > stem * 0.27 ? 1 : 0;

  // The underside of the cap.
  vec2 q = vec2(p.x / knobs.x, y + 0.21 + 0.14 * gone);
  float under = length(q * vec2(1.08, 2.25))
    + 0.055 * cos(atan(q.y * 1.85, q.x) * n + seed + t * 4.0);
  if (under < 1.0 - gone * 1.6) col = under > 0.92 ? 3 : q.y > 0.1 ? 2 : 1;

  // The puffs, from the outside in. None reaches past this box.
  if (abs(q.x) > 1.3 || q.y < -0.75 || q.y > 0.55) return col;
  for (int i = 0; i < 15; i++) {
    float j = float(i);
    if (j >= n) break;
    float lane = floor(j * 0.5);
    if (mod(j, 2.0) > 0.5) lane = n - 1.0 - lane;
    float u = (lane + 0.5) / n * 2.0 - 1.0, b = hash(j);
    vec2 z = q - vec2(u * (0.84 + 0.12 * gone),
      0.28 * u * u - 0.116 + 0.045 * sin(lane * 3.0 + t * 8.0) - 0.25 * gone * b);
    float size = (0.27 + 0.055 * b - 0.10 * u * u) * (1.0 - gone * (1.0 + b * 0.6));
    if (size <= 0.0) continue;
    z /= size;
    float r = length(z);
    if (r >= 1.0 || r <= gone * 0.94) continue;
    col = r > 0.91 && z.y > 0.15 ? 3
      : z.y > 0.45 ? 2
      : length(z + vec2(0.16, 0.22)) < 0.64 && gone < 0.45 ? 0 : 1;
    if (MORE && length(z - vec2(0.3, 0.32)) < 0.25) col = 2;
  }
  return col;
}

// Implode, first half: streaks fall into a dark core as it shuts.
// knobs: streaks, core radius, flare height.
int implodeStreaks(vec2 p, float t) {
  float r = length(p), u = sat(t / 0.43);
  float core = knobs.y * (1.0 - 0.84 * u * u);
  if (r < core * 1.22) return r < core ? 3 : 0;
  float n = lite > 0.5 ? 8.0 : MORE ? knobs.x * 2.0 : knobs.x;
  float a = (atan(p.y, p.x) / 6.283185 + 0.5) * n + seed;
  float b = hash(floor(a));
  float across = abs(fract(a) - 0.5) * r;
  float tip = (0.67 + 0.32 * b) * (1.0 - u * u);
  if (across < 0.10 * (1.0 - u) + 0.04 && r < tip
      && r > tip * (0.23 + 0.42 * b))
    return r < tip * 0.66 ? 0 : r < tip * 0.83 ? 1 : 2;
  bool beam = abs(abs(p.y) - 0.075 * (1.0 - u)) < 0.034
    && abs(p.x) < 0.94 * (1.0 - u);
  return beam ? 1 : -1;
}

// Implode, second half: the core snaps open as a flash to both sides. v is how
// far through that it is.
int implodeFlash(vec2 p, float v) {
  float gap = sat((v - 0.27) * 1.37); // opens in the middle
  float x = abs(p.x), z = abs(p.y) / knobs.z;
  float k = x + z * 3.9;
  if (k < 1.0 - 0.23 * v && x > gap - 0.03) return k > 0.87 ? 2 : k > 0.67 ? 1 : 0;
  if (x * 6.0 + z * 1.52 < 1.0 - v && z > gap) return 1;
  bool trail = lite < 0.5 && PLAIN < 0.5 && x > 0.22 + gap * 0.81 && x < 0.97
    && abs(z - 0.13 * v - 0.06) < 0.026;
  return trail ? 2 : -1;
}

// Circuit: a chip sends pulses along stepped tracks, which light up a square
// at each end. All four sides are alike. knobs: tracks, track width in tiles,
// terminal size. BlastLimits.ts has the same numbers for n, square and thick.
int circuit(vec2 p, float t) {
  // Half a square's width. With big art pixels it grows, to show its outline.
  float usual = MORE ? 0.049 : 0.083;
  float n = lite > 0.5 ? 2.0 : MORE ? knobs.x + 2.0 : knobs.x;
  float square = min(knobs.z * max(usual, 1.45 * pixelSize / tiles), 0.45 / n);
  float shrink = 1.0 + max(square - usual, 0.0); // bigger ones would be cut off
  p *= shrink;
  float cell = shrink * pixelSize / tiles; // an art pixel, as p measures it
  // The squares' dark outline starts here. Bigger squares get at least an art
  // pixel of it, as long as that leaves room for the light inside.
  float rim = 0.69;
  if (square > usual)
    rim = min(rim, max(1.0 - 1.01 * cell / square, cell / square));
  if (abs(p.y) > abs(p.x)) p = p.yx;
  float x = abs(p.x), y = p.y;
  // Half a track's width: less than the gap between two, but over half an art
  // pixel, or a track could fall between pixels.
  float thick = min(knobs.y * (big > 0.5 ? 0.79 : 0.5) / tiles, 0.17 / n);
  thick = max(thick, 0.55 * pixelSize / tiles);
  // Small squares line up with the art pixels, or some of their outline would fall
  // between them: a whole number of pixels to each side of the middle one.
  float whole = square < 2.99 * cell ? max(1.0, floor(square / cell)) : 0.0;
  bool isSquare = false; // which no other track may cross
  int col = -1;
  for (int i = 0; i < 7; i++) {
    float j = float(i);
    if (j >= n) break;
    float lane = (j + 0.5) / n - 0.5, b = hash(j + sign(p.x) * 7.0);
    // Each runs out close to the others, steps aside at bend and goes on.
    float bend = 0.56 - 0.32 * abs(lane), end = 0.912 - 0.32 * abs(lane) - 0.05 * b;
    float near = 0.48 * lane, far = 0.94 * lane;
    float u = t * 1.61 - 0.055 * b;
    float front = 0.435 + u, back = (u - 0.76) * 1.55;
    float k = max(abs(x - end), abs(y - far)) / square;
    bool track = abs(y - (x < bend ? near : far)) < thick
      || (abs(x - bend) < thick
        && abs(y - 0.5 * (near + far)) < 0.5 * abs(far - near));
    bool light = k <= 0.34, outline = k > rim;
    if (whole > 0.5) {
      // In art pixels, and as far in as it takes for all of it to be in the blast.
      float side = whole + 0.5, row = floor(far / cell) + 0.5;
      float edge = shrink / cell - 0.01, corner = abs(row) + side;
      float most = sqrt(edge * edge - corner * corner) - side;
      vec2 middle = vec2(min(floor(end / cell), floor(most - 0.5)) + 0.5, row) * cell;
      float steps = floor(max(abs(x - middle.x), abs(y - middle.y)) / cell + 0.5);
      k = steps > whole ? 1.0 : 0.0;
      light = steps < 0.5;
      outline = steps > whole - 0.5;
    }
    if (k < 1.0 && front > end && back < end + 0.12) {
      col = outline ? 3 : light ? 0 : 1;
      isSquare = true;
    } else if (!isSquare && track && x > 0.19 && x < end && x < front && x > back)
      col = front - x < 0.16 ? 0 : front - x < 0.62 ? 1 : 2;
  }
  if (x < 0.26 && t < 0.65) // the chip, its frame at least an art pixel wide
    col = x > min(0.207, 0.26 - 1.01 * cell) ? 3 : abs(p.x) + abs(p.y) > 0.195 ? 2 : 0;
  return col;
}

// How long Crystal's prisms are, step by step, as parts of their full length. The
// middle one shoots up, goes a little too far, and settles back: atom bomb, hydrogen
// bomb, warhead. Each later one has a row of its own steps: big bombs, warhead.
const float LEAD[20] = float[20](
  0.47, 0.72, 0.92, 1.0, 0.965, 1.0, 1.0, 1.0,
  0.47, 0.64, 0.81, 0.94, 1.0, 0.96, 0.98, 1.0,
  0.47, 0.86, 1.0, 1.0);
const float FOLLOW[7] = float[7](0.39, 0.76, 0.97, 1.04, 1.0, 0.58, 0.94);

// The same for the prism this many places from the middle one, of so many places. The
// ones to both sides follow from the inside out, the last few steps before the fan is
// whole.
float opened(float pose, float place, float places) {
  bool small = lite > 0.5;
  float first = small ? 2.0 : 5.0 + big, last = small ? 2.0 : 6.0 + big * 3.0;
  float since = pose
    - floor(mix(first, last, (place - 1.0) / max(places - 1.0, 1.0)) + 0.5);
  return place < 0.5 ? LEAD[int(min(pose, 7.0) + (small ? 16.0 : big * 8.0))]
    : since < 0.0 ? 0.0
    : FOLLOW[int(clamp(since, 0.0, 4.0) + (small ? 5.0 : 0.0))];
}

// A fan of prisms that shoots up, the middle one first, and splits.
// knobs: prisms, width, spread. solid.y: the age at which Impact lets go of it.
int crystal(vec2 p, float t) {
  float n = lite > 0.5 ? 3.0 : MORE ? knobs.x + 4.0 : knobs.x;
  float gone = smoothstep(0.51, 1.0, t);
  // The steps of the opening, spread over the time from there to where the fan is
  // whole: from then on this is the plain growth it had before.
  float whole = lite > 0.5 ? 4.0 : big > 0.5 ? 14.0 : 10.0;
  bool opening = t * STEPS < whole - 0.5;
  float open = age <= solid.y ? 0.0 : min(whole - 1.0,
    1.0 + floor((whole - 1.0) * (age - solid.y) / (whole / STEPS - solid.y)));
  float middle = floor((n - 1.0) * 0.5);
  // Only the prisms that can be here, going by the direction from where they meet. The
  // flying halves are up to 2 * gone of a prism's width to the side.
  vec2 v = p - vec2(0.0, 0.48);
  float here = knobs.z < 0.1 ? 0.0 : (atan(v.x, -v.y) / (2.41 * knobs.z) + 0.5) * n - 0.5;
  float sine = min(1.0, knobs.y * (MORE ? 0.125 : 0.182) * (1.0 + 2.0 * gone)
    / max(length(v), 0.0001));
  // At least the angle with that sine.
  float around = knobs.z < 0.1 ? n
    : (sine + 0.571 * sine * sine * sine) / (2.41 * knobs.z) * n + 0.05;
  int col = -1;
  for (int i = int(max(ceil(here - around), 0.0)); i < 13; i++) {
    float j = float(i);
    if (j >= n || j > here + around) break;
    float part = opening ? opened(open, abs(j - middle), floor(n * 0.5)) : 1.0;
    if (part <= 0.0) continue;
    float lane = (j + 0.5) / n - 0.5, off = abs(lane), b = hash(j);
    vec2 q = turn(-lane * 2.41 * knobs.z) * v;
    float x = q.x / (knobs.y * (MORE ? 0.125 : 0.182) * (1.0 - 0.62 * off));
    float y = -q.y;
    float tall = (1.43 - 1.32 * off + 0.08 * b)
      * (opening ? part : 0.47 + 0.53 * easeOut((t - 0.17 * off) * 2.6));
    float split = tall * 0.63 + 0.07 * x;
    if (y > split) { // the top half flies off
      y -= gone * 0.37;
      x += gone * (b - 0.5) * 4.0;
      if (y < split) continue;
    }
    if (abs(x) > 1.0 - gone || y < gone * 1.43 || y > tall - 0.25 * abs(x))
      continue;
    int c = y > tall - 0.39 + 0.14 * abs(x) ? (x < 0.0 ? 0 : 1)
      : x < -0.69 ? 0 : x < -0.12 ? 1 : x < 0.7 ? 2 : 3;
    if (y < 0.085 || abs(x) > 0.91) c = 3;
    if (col < 0 || off < 0.01) col = c; // the middle one is in front
  }
  return col;
}

// Layers of petals around a bright middle. knobs: petals, width, middle.
//
// A ring of shapes that all lean the same way could be misread, most of all
// when the land hides one of the colors. So nothing here may lean: each petal is the
// same on both sides of its own middle line, and shade falls on the side away from a
// light that stays at the upper left, never on the same side all round. A petal, or
// the gap between two, points along the art pixels or straight across them, or the
// pixels themselves would make them lean. Bloom.test.ts measures this.
// Each layer has two petals fewer than the one before, but never under five.
int bloom(vec2 p, float t) {
  float cell = pixelSize / tiles, r = length(p), a = atan(p.y, p.x);
  // Too few art pixels for a petal's details: round buds, all alike.
  bool coarse = cell > 0.057;
  float layers = lite > 0.5 ? 1.0 : 2.0 + big * (1.0 - PLAIN);
  float first = floor(seed * 0.5) * 0.7853982, gap = 0.5 * mod(seed, 2.0);
  int col = -1;
  for (int i = 0; i < 3; i++) {
    float j = float(i);
    if (j >= layers) break;
    float n = max(5.0, knobs.x - 2.0 * j), u = t - j * 0.065;
    if (u < 0.0) break;
    if (coarse && n == 6.0) n = 5.0; // six fat buds could be misread
    float arc = 6.283185 / n, aside = 0.5 * mod(j, 2.0) + gap;
    float s = (a - first) / arc + 0.5 + aside;
    float reach = (0.52 + 0.47 * easeOut(u * 2.35)) * (1.0 - j * 0.33);
    // Past the end of all its petals, even of one that falls away.
    float longest = 0.58 + max(0.423, knobs.y * 1.87 / n);
    if (r > reach * longest + 0.36 * smoothstep(0.49 - 0.05 * j, 0.85, u)) continue;
    float nearest = 1.0;
    // The petal this is in and the nearer one beside it. Where they meet, only the
    // outline around both is drawn.
    for (int k = 0; k < 2; k++) {
      float petal = floor(s);
      if (k > 0) petal += fract(s) < 0.5 ? -1.0 : 1.0;
      petal = floor(mod(petal + 0.5, n)); // the 0.5: some cards give n for 0
      float b = coarse ? 0.5 : hash(petal + j * 32.0);
      float gone = smoothstep(0.49 - 0.05 * j, 0.85 + 0.15 * b, u);
      if (gone > 0.999) continue;
      float angle = first + (petal - aside) * arc;
      vec2 axis = vec2(cos(angle), sin(angle)), side = vec2(-axis.y, axis.x);
      vec2 q = vec2(dot(p, axis) - reach * 0.57 - gone * 0.35, dot(p, side));
      vec2 size = vec2(0.423, knobs.y * 1.87 / n) * reach * (1.0 - gone);
      float d = length(q / size);
      // How far it is to the petal's edge, negative inside.
      float edge = d * (d - 1.0) / max(length(q / (size * size)), 0.0001);
      if (d >= 1.0 || edge >= nearest) continue;
      nearest = edge;
      bool inner = q.x < 0.45 * size.x;
      if (coarse) col = lite < 0.5 && i == 0 ? 2 : 1;
      else if (gone < 0.11 && edge > -max(0.03, 1.05 * cell)) col = 3;
      else if (inner && size.y > 3.5 * cell
          && abs(q.y) < max(0.092 * size.y, 0.6 * cell)) col = 0; // never a tie: 0.5
      else if (inner && size.y > 2.5 * cell
          && q.y * (side.x + side.y) > 0.3536 * size.y) col = 2;
      else col = i == 1 && d < 0.76 ? 0 : 1;
    }
  }
  float middle = knobs.z * (0.69 + 0.31 * easeOut(t * 4.0))
    * (1.0 - smoothstep(0.39, 0.69, t));
  if (r < middle)
    col = coarse ? 0 : r > min(middle * 0.79, middle - 1.05 * cell) ? 3
      : r > middle * 0.59 ? 1 : 0;
  return col;
}

// A ball in strips that slide apart. knobs: slices, side shift, echo width.
int glitch(vec2 p, float t) {
  float n = lite > 0.5 ? 6.0 : MORE ? knobs.x * 2.0 : knobs.x;
  float strip = floor(p.y * n * 0.5);
  float b = hash(strip), gone = sat((t - 0.44) * 1.82);
  float shift = 2.0 * hash(strip + floor(t * 3.0) * 19.0) - 1.0;
  float size = 0.35 + 0.50 * easeOut(t * 2.87);
  float x = p.x - shift * knobs.y * (0.5 + t);
  float span = sqrt(max(0.0, size * size - p.y * p.y));
  if (span < 0.01 || gone > b * 0.68 + 0.31) return -1;
  float past = abs(x) - span;
  if (past > 0.0 && past < knobs.z * 0.135) return x > 0.0 ? 2 : 1; // the echo
  if (past > 0.0 || abs(x) < gone * 1.36) return -1;
  if (b < 0.17) return 3;
  float k = length(vec2(x, p.y)) / size;
  return k > 0.89 ? 3 : k > 0.71 ? 2 : k > 0.5 || b > 0.81 ? 1 : 0;
}

void main() {
  float t = floor(age * STEPS) / STEPS;
  vec2 p = artPixel(pixelSize);
  int col = -1;
  if (kind == 40) col = mushroom(p, t);
  else if (kind == 41)
    col = t < 0.53 ? implodeStreaks(p, t) : implodeFlash(p, (t - 0.53) / 0.47);
  else if (kind == 43) col = circuit(p, t);
  else if (kind == 44) col = crystal(p, t);
  else if (kind == 45) col = bloom(p, t);
  else if (kind == 47) col = glitch(p, t);
  paint(col);
}
