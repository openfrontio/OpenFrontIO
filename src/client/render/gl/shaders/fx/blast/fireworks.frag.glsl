// Follows common.glsl. The fireworks: Peony, Willow and Finale. Each is a big
// shell with smaller ones going off after it.
//
// p is the place in units of the blast's radius, y down, and t the age in
// steps. A shell has a u of its own, 0 to 1 through its life. Keep early returns
// away from an atan: see flash() in skull.frag.glsl.

const float TAU = 6.283185;

// How a shell's sparks fly.
const int ROUND = 0;
const int RING = 1;
const int STAR = 2;

// The share of its rays a firework keeps when it has fewer art pixels than one of
// full size, or they would run together.
float room() {
  return min(1.0, tiles / pixelSize / (big > 0.5 ? 100.0 : 30.0));
}

// A shell: a hot middle, then rays of sparks with a bright tip. v is the place
// from the shell's middle, size its radius, and id tells one from another.
int shell(vec2 v, float u, float size, float rays, float id, int color,
    int shape, float trail, float fall) {
  vec2 q = v / size;
  q.y -= fall * 0.27 * u * u;
  float r = length(q), px = pixelSize / (tiles * size); // an art pixel
  float spread = easeOut(u * 1.85 + 0.105);
  int col = -1;
  // A closer limit made a card round the sums below differently, and that gives other
  // random numbers: another picture.
  if (r < spread + 0.07) {
    // One ray to a slice of the circle, each a little off its middle. Rings and
    // stars keep all of theirs: they still read when those touch. A round shell
    // isn't thinned out below ten, which would look like a few loose pixels.
    float n = shape == ROUND ? max(rays * room(), min(rays, 10.0)) : rays;
    n = floor(n + 0.5);
    if (n == 12.0) n = 13.0; // twelve could be misread
    float slice = TAU / n;
    float a = atan(q.y, q.x + 0.00001) + id, lane = a / slice + 0.5;
    // The 0.5: some cards give n for 0, and half a ray would be another one.
    float ray = floor(mod(floor(lane) + 0.5, n)) + id * 37.0;
    float b = hash(ray), h = hash(ray + 17.4);
    float across = abs(fract(lane) - 0.5 + (h - 0.5) * 0.46) * slice * r;

    float speed = shape == RING ? 0.946 + 0.054 * b
      : shape == STAR ? 0.49 + 0.49 * pow(0.5 + 0.5 * cos(5.0 * a), 1.6)
      : 0.57 + 0.43 * b;
    float tip = spread * speed, back = tip - r;
    float tail = min(tip, trail * (shape == RING ? 0.19 : 0.49)
      * (1.0 - smoothstep(0.24, 1.0, u)) * (0.56 + 0.65 * h));
    float middle = (0.16 + 0.08 * h) * (1.0 - smoothstep(0.07, 0.31, u));

    // Half a ray's width; a hydrogen bomb has room for a dark edge on it.
    float w = (big > 0.5 ? 0.84 : 0.95) * px;
    float bright = 0.55 + room(); // the tip's length, in art pixels
    if (r < middle) col = r < middle * 0.71 ? 0 : color;
    else if (back > -0.5 * px && back < tail + px && u < 0.69 + 0.31 * b
        && across < w * (big > 0.5 ? 1.28 : 1.0)) {
      float grain = hash(ray + floor(back / px * 0.65) * 0.71);
      float burnt = big > 0.5 ? 0.06 + 0.68 * smoothstep(0.25, 0.85, u)
        : 0.3 * smoothstep(0.5, 0.95, u);
      if (back < 1.5 * px || grain > burnt)
        col = across > w ? 3
          : back < bright * px || grain > 0.94 || r < middle * 1.3 ? 0 : color;
    }
  }
  return col;
}

// Willow's big shell: trails that rise, bend over and rain down.
int canopy(vec2 v, float u, float size, float branches, float id, int color,
    float trail, float fall) {
  vec2 q = v / size;
  float scale = size * tiles / pixelSize; // art pixels to a unit of q
  float side = sign(q.x), x = abs(q.x);
  float n = clamp(floor(branches * room() * 0.32), 4.0, 18.0); // to each side
  float grown = 0.14 + 0.98 * easeOut(u * 1.27);
  float longest = trail * (0.81 - 0.61 * u);
  float rise = 2.25 * sqrt(fall), full = 1.2 + room();
  float burnt = big > 0.5 ? 0.025 + 0.69 * smoothstep(0.38, 0.96, u)
    : 0.35 * smoothstep(0.6, 0.96, u);
  int col = -1;
  // Only the branches that can be here: those with a tip this far out, whose tail
  // isn't past it yet. A branch reaches 0.18 + 0.86 * (j + 0.3 to 0.72) / n.
  float behind = 0.87 * grown - longest;
  float from = ((x - 0.001) / grown - 0.18) / 0.86 * n - 0.73;
  float to = behind < 0.01 ? n : ((x + 0.001) / behind - 0.18) / 0.86 * n - 0.29;
  for (int i = int(max(ceil(from), 0.0)); i < 18; i++) {
    float j = float(i);
    if (j >= n || j > to) break;
    float b = hash(id + j * side), h = hash(id + j * side + 21.0);
    float f = (j + 0.3 + 0.42 * h) / n;
    // The branch's curve, y at each z, which is x in units of its reach.
    float reach = 0.18 + 0.86 * f, z = x / reach;
    // With the root of fall, the top of the curve is as high at any gravity.
    float lift = rise * (0.38 + 0.52 * (1.0 - f * f) + 0.38 * (b - 0.5));
    float drop = fall * (1.26 + 0.41 * h);
    float tip = grown * (0.87 + 0.13 * h);
    if (z > tip || z < tip - longest || u > 0.76 + 0.24 * b)
      continue;
    float y = (drop * z - lift) * z, slope = (2.0 * drop * z - lift) / reach;
    // Both in art pixels: how far off the curve, and how far behind the tip.
    float off = abs(q.y - y) * scale * inversesqrt(1.0 + min(12.0, slope * slope));
    if (off > 1.02) continue;
    float back = (tip - z) * reach * scale * sqrt(1.0 + slope * slope);
    if (back > 2.0 && hash(floor(back * 0.5) + j + id) < burnt) continue;
    if (off < 0.68)
      col = back < full || mod(back + 4.0 * b, 9.0) < 1.3 ? 0 : color;
    else if (col < 0) col = 3;
  }
  return length(q) < 0.14 * (1.0 - smoothstep(0.03, 0.19, u)) ? 0 : col;
}

// Peony knobs: bursts, rays, trail length. Willow: branches, trail length,
// gravity. Finale: shells, spread, star size. Peony (51) is the default case.
int display(vec2 p, float t) {
  vec3 k = kind == 52 ? knobs : kind == 53 ? vec3(32.0, 1.0, 1.0)
    : vec3(knobs.yz, 1.0);
  float trail = k.y, fall = k.z;
  float rays = k.x * (big > 0.5 ? 1.68 : 0.62);
  float total = (kind == 52 ? 4.0 : knobs.x) + 3.0 * big;
  if (PLAIN > 0.5) total = min(total, 3.0 + big);

  // The big shell, and a second one inside it.
  int col = -1, c = -1;
  float id = hash(9.0) * 6.28;
  if (kind == 52) {
    vec2 v = p - vec2(0.0, 0.09);
    float u = t / 0.99;
    // Heavy trails would fall out of the edge, so they get a smaller canopy.
    float size = 0.99 / (1.0 + 0.3 * max(fall - 1.0, 0.0));
    col = canopy(v, u, size, rays, id, 2, trail, fall);
    c = shell(v, u * 1.9, 0.455, rays * 0.56, id + 3.0, 2, ROUND, trail, fall);
  } else if (kind == 53 && t < 0.65) {
    vec2 v = p + vec2(0.0, 0.06);
    float u = t / 0.65, n = rays * 1.65;
    col = shell(v, u, 0.99, n, id, 2, RING, trail, fall);
    c = shell(v, u, 0.99 * knobs.z, n * 0.56, id + 3.0, 1, STAR, trail, fall);
  } else if (t < 0.65) {
    vec2 v = p + vec2(0.0, 0.06);
    float u = t / 0.65;
    col = shell(v, u, 0.99, rays, id, 2, ROUND, trail, fall);
    c = shell(v, u, 0.634, rays * 0.56, id + 3.0, 2, ROUND, trail, fall);
  }
  if (c >= 0) col = c;

  // The small ones around it, one after the other.
  float around = hash(1.0) * 6.28;
  // Spread over the blast's life, but never so far apart that it goes dark.
  float span = kind == 52 ? 0.39 : kind == 53 ? 0.54 : 0.45;
  float gap = total < 2.5 ? 0.35 : min(span / (total - 2.0), 0.35);
  // Those before this one are over: none lasts longer than 0.46.
  for (int i = int(max(ceil((t - 0.596) / gap), 1.0)); i < 12; i++) {
    float j = float(i);
    if (j >= total) break;
    float start = total < 2.5 ? 0.4 : 0.135 + (j - 1.0) * gap;
    float u = (t - start) / min(0.46, 1.0 - start);
    if (u < 0.0) break; // nor has any after it begun
    if (u >= 1.0) continue;
    float size = kind == 53 ? 0.31 + 0.14 * hash(j + 7.0) : 0.48;
    float far = 0.43 + 0.09 * hash(j + 4.0);
    if (kind == 53) { // a wide spread stops at the edge, which would cut them
      far = 0.29 + 0.34 * hash(j + 4.0);
      far = min(far * knobs.y, max(far, 1.0 - size));
    }
    int turnOf = i % 3;
    int shape = kind != 53 || turnOf == 2 ? ROUND : turnOf == 1 ? STAR : RING;
    c = shell(p - turn(around + j * 2.4) * vec2(far, 0.0), u, size,
      rays * (big > 0.5 ? 0.56 : 0.66) * (shape == RING ? 1.65 : 1.0),
      hash(j + 9.0) * 6.28, 1 + (i + 1) % 3, shape, trail, fall);
    if (c >= 0) col = c;
  }
  return col;
}

// Warheads get simpler ones, drawn on their own grid of 36 pixels with strokes
// two wide, so that many at once still read. g is the pixel, from the middle.

int tinyFlash(vec2 g, int color) {
  float r = length(g);
  return r < 4.5 ? 0 : r < 7.0 ? color : -1;
}

// Straight rays that let go of the middle once u passes cut.
int tinyRays(vec2 g, float u, float reach, float n, float rot, int color,
    float cut) {
  float a = atan(g.y, g.x) + rot, slice = TAU / n, r = length(g);
  float off = a - floor(a / slice + 0.5) * slice;
  float x = r * cos(off), y = abs(r * sin(off));
  float tip = reach * easeOut(u * 1.5 + 0.12);
  bool isTip = x > tip - 2.0;
  return x < tip && x > tip * sat((u - cut) * 1.7) && y < (isTip ? 1.25 : 0.95)
    ? (isTip ? 0 : color) : -1;
}

int tinyPeony(vec2 g, float u, int color, int other) {
  int col = tinyRays(g, u, 16.0, 10.0, seed, color, 0.3);
  return col >= 0 || u > 0.6 ? col
    : tinyRays(g, u, 9.0, 10.0, seed + 0.314, other, 0.15);
}

// Unused for now: Willow is not offered for warheads.
int tinyWillow(vec2 g, float u, int color) {
  g *= 1.0 + 0.19 * max(knobs.z - 1.0, 0.0); // as in display()
  float x = abs(g.x), tip = easeOut(u * 1.35 + 0.1), tail = max(0.12, u * 1.6 - 0.7);
  float drop = 13.0 * (0.5 + 0.5 * knobs.z);
  int col = -1;
  for (int i = 0; i < 4; i++) {
    float a = 1.32 - 0.47 * float(i), reach = 18.0 * cos(a), z = x / reach;
    if (z > tip || z < tail) continue;
    float lift = 20.0 * sin(a), y = (drop * z - lift) * z - 2.0;
    float slope = (2.0 * drop * z - lift) / reach;
    if (abs(g.y - y) < 1.1 * sqrt(1.0 + min(slope * slope, 16.0)))
      col = tip - z < 2.2 / reach ? 0 : color;
  }
  return col;
}

int tinyFinale(vec2 g, float u, int color, int other) {
  float dash = floor((atan(g.y, g.x) / TAU + 0.5) * 12.0);
  bool isBright = mod(dash, 2.0) < 1.0; // every other dash, and gone sooner
  bool isRing = u < 0.9 && abs(length(g) - 15.0 * easeOut(u * 1.5 + 0.1)) < 1.25;
  int star = u < 0.8 ? tinyRays(g, u, 10.0, 5.0, 0.314, other, 0.3) : -1;
  return !isRing ? star : !isBright ? color : u > 0.5 ? -1 : 0;
}

void main() {
  float steps = lite > 0.5 ? 10.0 : big > 0.5 ? 32.0 : 23.0;
  float t = floor(age * steps) / steps;
  vec2 p = artPixel(pixelSize);
  int col;
  if (lite > 0.5) {
    vec2 g = p * 18.0;
    int color = 1 + int(hash(7.0) * 3.0), other = 1 + color % 3;
    float u = (t - 0.15) / 0.85;
    col = t < 0.15 ? tinyFlash(g, color)
      : kind == 51 ? tinyPeony(g, u, color, other)
      : kind == 52 ? tinyWillow(g, u, color)
      : kind == 53 ? tinyFinale(g, u, color, other) : -1;
  } else col = display(p, t);
  paint(col);
}
