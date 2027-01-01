// Follows common.glsl. The styles that grow out of the middle and then go out: Boil,
// Crust, Whorl, Shatter, Thunder, Spill and Claw. main() has what they share.
//
// v is the place in units of the shape's radius, turned by the seed; e is how
// far it has grown and late how far it has gone, both 0 to 1. Whorl, Shatter and
// Thunder get p instead, in units of the blast's radius, before it is grown and
// turned: they see to both themselves.
//
// An early return beside an atan can break Direct3D's compiler: see flash() in
// skull.frag.glsl. boil() and boilAgain() have one and compile cleanly, but check
// the compiler's log before adding another.

const float TAU = 6.283185;

float angleOf(vec2 v) { return atan(v.y, v.x + 0.00001); }

// Rolling lobes around the middle. knobs: lobes, overlap, burnout.
int boil(vec2 v, float t, float e, float late) {
  float lobes = lite > 0.5 ? 5.0 : knobs.x;
  float overlap = lite > 0.5 ? 1.3 : knobs.y;
  int col = -1;
  // Bigger lobes would be cut off at the edge, so they all move in to fit. A
  // warhead's are always this big, and it keeps the look it started with.
  if (lite < 0.5) v *= 1.0 + 0.36 * max(overlap - 1.0, 0.0);
  if (length(v) > 0.29 + 0.49 * e + 0.44 * overlap) return col;
  for (int i = 0; i < 10; i++) {
    float j = float(i);
    if (j >= lobes) break;
    float b = hash(j), angle = j * 2.4;
    vec2 q = v - vec2(cos(angle), sin(angle)) * (0.29 + (0.24 + b * 0.25) * e);
    float w = (0.23 + 0.16 * hash(j + 33.0)) * overlap * (1.0 - late * 0.55);
    float d = length(q) / w;
    if (d > 1.11) continue;
    d += 0.064 * sin(atan(q.y, q.x + 0.0001) * 5.0 + j)
      + 0.04 * cos(q.x * 24.0);
    if (d < 1.0 && d > max(0.0, (t - 0.55) * knobs.z + 0.17 * b)) {
      col = d > 0.85 ? 3 : d > 0.65 ? 2 : 1;
      if (length(q + vec2(0.04, 0.085)) < w * 0.52) col = 0;
      if (t > 0.56 && d < 0.75) col = 2;
    }
  }
  return col;
}

// Molten plates around glowing seams. knobs: plate count, seams, opening.
int crust(vec2 v, float t, float late) {
  // With big art pixels it has bigger plates and wider seams, or the picture
  // would break up into dots. On a warhead both are fixed. BlastLimits.ts has the
  // same most plates and narrowest seams.
  float across = tiles / pixelSize;
  float plates = lite > 0.5 ? 2.6 : min(knobs.x, across * 0.2);
  float seams = lite > 0.5 ? 0.11 : max(knobs.y, 0.7 * plates / across);
  // Each plate is the area nearest its middle; a seam is where two are as near.
  vec2 q = v * plates;
  float first = 20.0, second = 20.0, tone = 0.0;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
    vec2 id = floor(q) + vec2(i, j);
    float n = dot(id, vec2(17.0, 53.0)), b = hash(n);
    float d = length(q - id - 0.12 - 0.76 * vec2(b, hash(n + 6.0)));
    if (d < first) {
      second = first;
      first = d;
      tone = b;
    } else second = min(second, d);
  }
  float seam = second - first, r = length(v);
  float edge = 0.76 + 0.12 * (tone - 0.5) + 0.047 * sin(5.0 * angleOf(v));
  int col = -1;
  if (r < edge && r > late * knobs.z) {
    col = r > edge - 0.069 ? 3 : seam < seams ? 0 : seam < seams * 2.0 ? 1
      : tone < 0.51 ? 2 : 3;
    if (t < 0.35 && r < 0.67 - t) col = 1;
    if (t > 0.58 && seam < (t - 0.58) * 0.77) col = -1;
  }
  return col;
}

// A number from 0 to 1 for this look. In whole numbers, or look 97 would get 0 on one
// graphics card and 1 on another.
float share(int times) {
  return float(int(seed + 0.5) * times % 97) / 97.0;
}

// Which of the 12 steps t is, from 0.
int stepOf(float t) { return clamp(int(t * 12.0 + 0.5), 0, 11); }

// The flash Whorl and Thunder start from. r is how far out this is and reach how far
// the flash goes, both in units of the radius, and px is an art pixel in them.
int startFlash(int col, float r, float reach, float px) {
  // In art pixels. A half always goes down: round() differs between graphics cards.
  float edge = max(4.0, floor(reach / px + 0.499));
  return r >= edge * px ? col : r < floor(0.71 * edge + 0.5) * px ? 0 : 1;
}

// A ribbon that winds outwards, then burns away from the middle. knobs: curl, width.
//
// It is one line on purpose. Separate arms that curl the same way around a middle
// could be misread when something covers one of them.
//
// How far along the ribbon each step starts, in turns, and ends, as a part of it all.
const float WHORL_FROM[12] = float[12](
  0.0, 0.12, 0.12, 0.12, 0.12, 0.12, 0.12, 0.23, 0.45, 0.85, 1.31, 1.78);
const float WHORL_TO[12] = float[12](
  0.0, 0.335, 0.525, 0.69, 0.825, 0.92, 0.98, 1.0, 1.0, 1.0, 1.0, 1.0);
int whorl(vec2 p, float t, float late, float px) {
  int j = stepOf(t);
  float r = length(p);
  float turns = 2.22 + 0.095 * knobs.x;
  float pitch = 0.876 / turns; // from one winding to the next
  float spin = 0.09 + 0.18 * share(37) + 0.031 * float(j);
  float a = fract(spin - atan(p.y, p.x) / TAU);
  // The place on the nearest winding, in turns along the ribbon.
  float s = floor(r / pitch - a + 0.5) + a;
  float from = WHORL_FROM[j], to = WHORL_TO[j] * turns;
  float w = pitch * (0.235 + 0.29 * knobs.y) * (1.0 - 0.49 * sat(s / turns));
  // Thinner as it goes, and towards both ends, but always a pixel or two wide.
  float taper = min(1.0, 0.22 + 7.0 * max(0.0, min(s - from, to - s)));
  w = max(1.02 * px, w * (1.0 - 0.53 * late) * taper);
  float d = (r - s * pitch) / w;
  int col = -1;
  if (s > from && s < to && abs(d) < 1.0)
    col = d < -0.59 ? 0 : d < 0.06 ? 1 : d < 0.63 ? 2 : 3;
  if (j == 0) col = startFlash(-1, r, 0.15, px);
  return col;
}

// A number from -1 to 1 for this look, for where Shatter's cracks are. In whole
// numbers, as share() is.
float nudge(int times) {
  return float((int(seed + 0.5) * times + 17) % 97 - 48) / 48.0;
}

// A pane of glass that cracks into seven pieces, which slide apart. knobs: how closely
// they fit, how deep their cut edges look.
//
// No two pieces are alike and nothing turns, on purpose. Alike plates that lean the same
// way around a middle could be misread when something covers one of them.
//
// Each step's size, gap between the pieces, how far they have slid and how much of
// their edges is gone.
const vec4 SHATTER_STEPS[12] = vec4[12](
  vec4(0.165, 0.0, 0.0, 0.0),
  vec4(0.34, 0.0, 0.0, 0.0),
  vec4(0.51, 0.0, 0.0, 0.0),
  vec4(0.65, 0.016, 0.012, 0.0),
  vec4(0.68, 0.032, 0.046, 0.0),
  vec4(0.695, 0.044, 0.083, 0.0),
  vec4(0.705, 0.052, 0.122, 0.0),
  vec4(0.71, 0.064, 0.157, 0.0),
  vec4(0.71, 0.071, 0.193, 0.009),
  vec4(0.71, 0.081, 0.232, 0.024),
  vec4(0.71, 0.092, 0.266, 0.044),
  vec4(0.71, 0.105, 0.3, 0.063));
// Two long cracks leave three strips, each cut across at its own place and slant. Which
// way a strip slides, where its first cut is, that one's slope, and the step it comes at.
const vec4 SHATTER_STRIPS[3] = vec4[3](
  vec4(-1.0, -0.13, -0.56, 2.0),
  vec4(0.0, -0.5, 0.35, 3.0),
  vec4(0.77, -0.16, -0.28, 3.0));
// The step at which each piece is gone, three to a strip.
const int SHATTER_ENDS[9] = int[9](10, 12, 0, 9, 10, 9, 12, 11, 0);
int shatter(vec2 p, float t) {
  int j = stepOf(t), look = int(seed + 0.5);
  float gap = SHATTER_STEPS[j].y * (1.42 - knobs.x);
  float slid = SHATTER_STEPS[j].z;
  vec2 v = p / SHATTER_STEPS[j].x;
  float x = look % 2 == 0 ? -v.x : v.x, y = v.y;

  // Which strip this is in, and how far along the slant they are stacked on.
  float tilt = 0.24 + 0.11 * nudge(37);
  float down = y + tilt * x;
  float top = -0.39 - 0.23 * x + 0.061 * nudge(53);
  float bottom = 0.226 + 0.09 * x + 0.063 * nudge(29);
  int strip = down < top ? 0 : down < bottom ? 1 : 2;
  vec4 its = SHATTER_STRIPS[strip];
  down -= slid * its.x;
  y -= slid * its.x;
  // Its edges and its middle. 2 is far outside the pane.
  float above = strip == 0 ? -2.0 : strip == 1 ? top : bottom;
  float below = strip == 0 ? top : strip == 1 ? bottom : 2.0;
  float off = down - 0.5 * (max(above, -1.0) + min(below, 1.0));

  // Which piece of the strip, and the cuts at both its ends. Only the middle strip has a
  // second cut: in the others it is outside the pane.
  float first = its.y + its.z * off + 0.07 * nudge(43);
  float second = (strip == 1 ? 0.31 : 2.0) - 0.215 * off + 0.05 * nudge(11);
  int part = x > second ? 2 : x > first ? 1 : 0;
  float left = part == 0 ? -2.0 : part == 1 ? first : second;
  float right = part == 0 ? first : part == 1 ? second : 2.0;
  int piece = strip * 3 + part;

  // How far this is from each edge of its piece, before and after the cuts.
  float since = max(0.0, float(j) - its.w + 1.0);
  bool isCut = since > 0.0;
  float open = min(1.0, since * 0.44) * gap;
  float drift = slid * min(1.0, since * 0.32)
    * (part == 0 ? -0.93 : right > 1.5 ? 0.85 : 0.13);
  float rim = 1.0 - length(vec2(x - drift, y + tilt * drift));
  float side = isCut ? min(x - left, right - x) - open - abs(drift) * 0.63 : 3.0;
  float band = j >= 2 ? min(down - above, below - down) - gap : 3.0;
  float d = min(min(side, band), rim);

  // The cut edges are bright where they face up or left, and dark elsewhere.
  float upper = min(isCut ? x - left - open : 3.0, j >= 2 ? down - above - gap : 3.0);
  float lower = min(isCut ? right - x - open : 3.0, j >= 2 ? below - down - gap : 3.0);
  bool isLit = min(upper, y < -0.12 ? rim : 3.0) < lower;
  int face = ((isCut ? piece : strip * 3) * 7 + look) % 5 < 2 ? 1 : 2;
  if (x - 0.62 * y < -0.18 && j < 6) face = 0;
  if (x + 0.87 * y > 0.46 && j >= 5 && face == 1) face = 2;

  float gone = SHATTER_STEPS[j].w * (0.74 + 0.085 * float((piece * 31 + look) % 7));
  int col = d < gone + 0.023 ? 3
    : d < gone + (0.028 + 0.132 * knobs.y) * 1.38 ? (isLit ? 0 : 3) : face;
  // Still whole: a bright pane with a rim.
  if (j < 2) col = rim < 0.165 ? 2 : x + 0.32 * y < 0.11 ? 0 : 1;
  if (d <= gone || j >= SHATTER_ENDS[piece]) col = -1;
  return col;
}

// Zigzags between 0 and 1, once for every whole x.
float zigzag(float x) { return 1.0 - abs(2.0 * fract(x) - 1.0); }

// A jagged ring of lightning that races outwards. knobs: bend, thickness.
//
// It is five uneven arcs around nothing on purpose. Bolts out of a middle
// could be misread when something covers one of them.
//
// How far out each step is, and where one arc ends and the next starts, in turns.
const float THUNDER_REACH[12] = float[12](
  0.0, 0.28, 0.4, 0.54, 0.665, 0.76, 0.815, 0.84, 0.854, 0.865, 0.87, 0.875);
// 0.1655 is 5.52 art pixels on a hydrogen bomb: 0.165 would be a half, and go down.
const float THUNDER_FLASH[4] = float[4](0.145, 0.215, 0.1655, 0.098);
const float THUNDER_CUTS[6] = float[6](0.0, 0.225, 0.37, 0.65, 0.757, 1.0);
int thunder(vec2 p, float t, float px) {
  int j = stepOf(t);
  float r = length(p), reach = THUNDER_REACH[j];
  float fading = max(0.0, float(j) - 6.0); // steps since it began to
  float turned = share(37), phase = share(53);
  float a = fract(atan(p.y, p.x) / TAU + turned);
  float weight = 0.032 + 0.37 * knobs.y;
  float along = fract(a + 0.014 * zigzag(3.0 * a + phase));
  int i = along < THUNDER_CUTS[1] ? 0 : along < THUNDER_CUTS[2] ? 1
    : along < THUNDER_CUTS[3] ? 2 : along < THUNDER_CUTS[4] ? 3 : 4;
  // How far along its arc this is, 0 to 1, and how near an end of it.
  float u = (along - THUNDER_CUTS[i]) / (THUNDER_CUTS[i + 1] - THUNDER_CUTS[i]);
  float end = min(u, 1.0 - u);
  float jagged = 0.165 * (zigzag(17.0 * a + phase) - 0.55)
    + 0.085 * (zigzag(7.0 * a + phase) - 0.5);
  float edge = reach
    * (1.0 + (0.5 + 1.25 * knobs.x) * (1.0 - 0.15 * fading) * jagged);
  float w = max(0.7 * px, 1.14 * weight * (1.0 - 0.102 * fading)
    * min(1.0, 0.37 + end * 3.7));
  float d = (r - edge) / w;
  int col = -1;
  // Short sparks behind the front.
  if (j >= 3 && j < 10 && i != 3 && u > 0.09 + 0.074 * fading && u < 0.235
      && abs(r - reach + 0.19) < max(0.65 * px, weight * 0.44)) col = 1;
  // The gaps between the arcs widen as they fade.
  float gap = 0.057 + 0.012 * float(i % 3)
    + fading * (0.062 + 0.012 * float(i % 2));
  if (j > 0 && end > gap && abs(d) < 1.0)
    col = abs(d) < 0.42 ? 0 : d > 0.73 ? 3 : d > 0.0 ? 2 : 1;
  if (j < 4) col = startFlash(col, r, THUNDER_FLASH[j], px);
  return col;
}

// A thrown splash. knobs: peaks, droplets, hollowing.
int spill(vec2 v, float t, float late) {
  float peaks = lite > 0.5 ? 5.0 : knobs.x;
  float hollow = knobs.z * (lite > 0.5 ? 1.45 : 0.77);
  float a = angleOf(v), r = length(v);
  float wave = sin(a * peaks + sin(a * 3.0) * (lite > 0.5 ? 0.59 : 1.7));
  float lip = 0.62 + 0.17 * wave + 0.1 * cos(a * 3.0 - 0.6);
  float d = r - lip;
  int col = -1;
  if (lite > 0.5) {
    // Drain the valleys first. The tips separate into solid drops.
    float split = sat((t - 0.44) * (1.85 + 0.78 * hollow));
    float bead = r - (lip - 0.14 + late * 0.09);
    float dist = bead * bead + 0.056 * (1.0 - wave);
    float limit = 0.150 - 0.108 * split - 0.034 * late;
    float inside = min(-d, limit - dist);
    if (inside > 0.0 && r > t * t * hollow * 0.44)
      col = inside < limit * 0.21 ? 3 : bead < -0.035 ? 0 : bead > 0.04 ? 2 : 1;
  } else {
    // Keep the scalloped rim, then drain the shallow parts first.
    float opening = min(t, 0.60);
    // The hole has five sides: with four it could be misread.
    float drain = opening * opening * hollow + 0.09 * sin(a * 5.0);
    drain = mix(drain, max(max(0.40, lip - 0.25), hollow * 0.45), min(1.0, late * 2.05));
    drain += late * late * 0.16;
    if (d < 0.0 && r > max(0.0, drain)) {
      col = d > -0.06 + 0.042 * late ? 3 : d > -0.15 ? 2 : d > -0.24 ? 1 : 0;
      if (t > 0.5 && d < -0.24) col = 1;
      if (late > 0.0 && d < -0.15 + 0.09 * late)
        col = r < drain + 0.045 ? 0 : 1;
    }
  }
  // In a large splash the second wave follows the existing lip.
  if (big > 0.5 && PLAIN < 0.5 && t > 0.16) {
    float crest = lip * (t - 0.16) * 1.27;
    if (r < crest && r > crest * (0.42 + 1.83 * late))
      col = r > crest * 0.72 ? 1 : 0;
  }
  if (lite < 0.5 && PLAIN < 0.5) for (int i = 0; i < 7; i++) {
    float j = float(i), size = knobs.y * (1.0 + 0.34 * late) * (0.45 + hash(j + 5.0) * 0.6);
    // Big ones stay a little nearer, so that the edge doesn't cut them.
    float far = min(0.76 + hash(j) * 0.15, 1.01 - size);
    vec2 q = v - turn(j * 2.4) * vec2(far, 0.0);
    if (length(q) < size) col = q.y < 0.0 ? 0 : 2;
  }
  return col;
}

// Torn slashes side by side. knobs: cuts, spacing, thickness.
int claw(vec2 v, float late, float t) {
  vec2 q = turn(-0.98) * v;
  float side = floor(knobs.x * 0.5); // how many there are to each side
  // Five can't be as far apart as three, or the edge would cut the outer ones.
  // BlastLimits.ts has the same limit, and how much of a single one shows.
  float gap = min(knobs.y, 0.72 / max(side, 1.0));
  float j = round(q.x / gap);
  float u = q.y + 0.18 * j; // along the slash, -1 to 1
  float f = q.x - j * gap + 0.08 * u * u;
  // Draw the heel up the cut while the point stays put.
  float taper = abs(u - late * 0.48) / (1.0 - late * 0.48);
  float w = knobs.z * (1.0 - taper) * (1.0 - late * (lite > 0.5 ? 0.52 : 0.73));
  int col = -1;
  if (abs(j) <= side && length(v) < 0.98 && abs(f) < w
      && abs(u) < 0.92 && abs(u) > 0.05 - late - 0.16 * hash(j))
    col = f < -0.48 * w ? 3 : f < 0.0 ? 2 : f < 0.55 * w ? 1 : 0;
  // A single pass up the cut. Never fill the spaces between cuts.
  if (big > 0.5 && PLAIN < 0.5 && col > 0 && abs(u - (t * 3.0 - 1.4)) < 0.25)
    col = col == 3 ? 2 : 0;
  return col;
}

// The second bursts, inside the first on a hydrogen bomb: reach is how far they
// have got and a the angle, slowly turning. Spill and Claw draw their own above,
// and Whorl, Shatter and Thunder have none.
// No burst has four or six of anything: in pixels, those could be misread.

int boilAgain(int col, vec2 v, float reach, float late) {
  if (length(v) > reach * 0.63 + 0.21) return col;
  for (int i = 0; i < 5; i++) {
    vec2 q = v - turn(float(i) * 1.2566 + 0.3) * vec2(reach * 0.63, 0.0);
    float d = length(q) / (0.19 - 0.07 * late)
      + 0.075 * sin(atan(q.y, q.x + 0.001) * 5.0);
    if (d < 1.0 && d > late * 0.99)
      col = d > 0.82 ? 3 : d > 0.64 ? 2 : d > 0.38 ? 1 : 0;
  }
  return col;
}

// Crust's second burst.
int ringAgain(int col, float r, float a, float reach, float late) {
  float d = r
    / (reach * (0.85 + 0.13 * sin(7.0 * a) + 0.06 * cos(11.0 * a)));
  if (d < 1.0 && d > late * 1.12)
    col = d > 0.87 ? 3 : d > 0.7 ? 2 : d > 0.5 ? 1 : 0;
  return col;
}

void main() {
  float t = floor(age * 12.0) / 12.0; // it moves in 12 steps
  float e = 1.0 - pow(1.0 - t, 2.6);
  float late = smoothstep(0.55, 1.08, t);
  vec2 p = artPixel(pixelSize);
  float grown = 0.19 + 0.805 * e;
  vec2 v = turn(seed * 0.51) * p / grown;

  int col = -1;
  if (kind == 0) col = boil(v, t, e, late);
  else if (kind == 1) col = crust(v, t, late);
  else if (kind == 2) col = whorl(p, t, late, pixelSize / tiles);
  else if (kind == 3) col = shatter(p, t);
  else if (kind == 4) col = thunder(p, t, pixelSize / tiles);
  else if (kind == 6) col = spill(v, t, late);
  else if (kind == 7) col = claw(v, late, t);

  if (big > 0.5 && PLAIN < 0.5 && t > 0.16 && kind < 2) {
    float u = sat((t - 0.16) * 1.22);
    float reach = 0.12 + 0.37 * easeOut(u);
    float a = angleOf(v) + seed + u * 0.5, r = length(v);
    if (kind == 0) col = boilAgain(col, v, reach, late);
    else col = ringAgain(col, r, a, reach, late);
  }

  // Boil and Crust go out in chunks, and what is left cools down. The others have
  // their own endings above.
  if (kind <= 1 && t >= 0.66) {
    vec2 at = p * tiles / pixelSize; // in art pixels
    float chunk = fract(sin(dot(floor(at * 0.23) + seed,
      vec2(127.1, 311.7))) * 43758.5453);
    float small = hash(dot(floor(at * 0.30), vec2(37.0, 1.0)));
    if (chunk < (t - 0.65) * 1.65 || small < (t - 0.66) * 0.36) col = -1;
    else if (col >= 0) col = chunk > 0.86 && col < 2 ? 1 : chunk > 0.69 ? 2 : 3;
  }

  // The flash it starts from. Whorl, Shatter and Thunder have drawn their own.
  float core = kind >= 2 && kind <= 4 ? 0.0
    : max(0.0, 0.76 - t * (kind == 7 ? 3.65 : 1.57));
  float r = length(v);
  if (r < core) col = r < core * 0.77 ? 0 : 1;

  paint(col);
}
