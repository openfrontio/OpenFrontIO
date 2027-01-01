// Follows common.glsl. Skull: a fireball hollows into a screaming face, whose
// eyes light up before the flames carry it away.
// knobs: flame height, eye fire, ember size.

// The face, a row to a line: 48 pixels as 3 x 16 pairs of bits from the left,
// each pair a color, then half the row's width. * is ink 0, + 1, - 2 and # 3.
const highp uvec4 FACE[42] = uvec4[42](
  uvec4(0xffffffffu, 0xffffffffu, 0xffffffffu, 6u), //              ############
  uvec4(0xffffffffu, 0xf555555fu, 0xffffffffu, 9u), //           ###++++++++++++###
  uvec4(0x7fffffffu, 0x40000001u, 0xfffffffdu, 11u), //         ##++**************++##
  uvec4(0x17ffffffu, 0x00000000u, 0xffffffd4u, 13u), //       ##++******************++##
  uvec4(0x017fffffu, 0x00000000u, 0xfffffd40u, 14u), //      #++**********************++#
  uvec4(0x005fffffu, 0x00000000u, 0xfffff550u, 15u), //     #++**********************++++#
  uvec4(0x0017ffffu, 0x00000000u, 0xffffe954u, 16u), //    #++**********************++++--#
  uvec4(0x0005ffffu, 0x00000000u, 0xffffa955u, 17u), //   #++**********************+++++---#
  uvec4(0x0001ffffu, 0x00000000u, 0xffffa955u, 17u), //   #+***********************+++++---#
  uvec4(0x00017fffu, 0x40000000u, 0xfffeaa55u, 18u), //  #++**********************+++++-----#
  uvec4(0x00017fffu, 0x50000000u, 0xfffeaa55u, 18u), //  #++*********************++++++-----#
  uvec4(0x00016fffu, 0x50000000u, 0xfffaaa55u, 19u), // #-++*********************++++++------#
  uvec4(0x00056fffu, 0x54000000u, 0xfffaaa55u, 19u), // #-+++*******************+++++++------#
  uvec4(0x0005afffu, 0x55000000u, 0xfffaaa55u, 19u), // #--++******************++++++++------#
  uvec4(0x0056afffu, 0x55455000u, 0xfffaaa95u, 19u), // #---+++**********++++*++++++++-------#
  uvec4(0x0556bfffu, 0x55541400u, 0xfffeaa95u, 19u), // ##--+++++*******++**++++++++++------##
  uvec4(0x1556bfffu, 0x55500540u, 0xfffeaa95u, 18u), //  #--++++++****+++****+++++++++------#
  uvec4(0x5556ffffu, 0x55414055u, 0xffffaa95u, 18u), //  ##-+++++++++++***++**++++++++-----##
  uvec4(0x56aaffffu, 0x55469001u, 0xffffaa95u, 17u), //   #-----++++*****+--+*++++++++-----#
  uvec4(0x0016ffffu, 0x01a7da40u, 0xffffa800u, 17u), //   #-++********+--+##+--+********---#
  uvec4(0x55afffffu, 0x6af14fa9u, 0xfffffa95u, 17u), //   ###--+++++---##*++*##---++++---###
  uvec4(0xfffeffffu, 0xfff14fffu, 0xffffbfffu, 17u), //   #-#############*++*#############-#
  uvec4(0xfffaffffu, 0xffe00bffu, 0xffffafffu, 17u), //   #--###########-****-###########--#
  uvec4(0xfffaffffu, 0xffe00bffu, 0xffffafffu, 18u), //  ##--###########-****-###########--##
  uvec4(0xfff97fffu, 0xffe00bffu, 0xfffeafffu, 18u), //  #++-###########-****-###########---#
  uvec4(0xffe01fffu, 0xffe41bffu, 0xfff95bffu, 19u), // #+***-##########-+**+-##########-+++-#
  uvec4(0xff805fffu, 0xffa7daffu, 0xfffa02ffu, 19u), // #++***-########--+##+--########-***--#
  uvec4(0xfe016fffu, 0xfe9ff6bfu, 0xfffa95bfu, 19u), // #-++***-######--+####+--######-+++---#
  uvec4(0xa816bfffu, 0xaa7ffdaau, 0xfffea96au, 18u), //  #--++**-------+######+-------++----#
  uvec4(0x05afffffu, 0x557ffd40u, 0xfffffa95u, 17u), //   ###--++*****++######++++++++---###
  uvec4(0x96ffffffu, 0x557d7d05u, 0xffffff96u, 14u), //      ##-++-++**+##++##+++++-++-##
  uvec4(0xd6ffffffu, 0x95400056u, 0xffffff97u, 13u), //       #-++#-+++*******++++-#++-#
  uvec4(0xd6ffffffu, 0x55500410u, 0xffffff97u, 13u), //       #-++#**+**+****++++++#++-#
  uvec4(0xdbffffffu, 0x5d700c30u, 0xffffffe7u, 13u), //       ##-+#**#**#****#++#++#+-##
  uvec4(0xffffffffu, 0x5d700c31u, 0xffffffffu, 12u), //        ####+*#**#****#++#++####
  uvec4(0xffffffffu, 0xffffffffu, 0xffffffffu, 10u), //          ####################
  uvec4(0xefffffffu, 0xaebaaebau, 0xfffffffbu, 11u), //         #-#--#--#----#--#--#-#
  uvec4(0xefffffffu, 0x5d755d75u, 0xfffffffbu, 11u), //         #-#++#++#++++#++#++#-#
  uvec4(0x5bffffffu, 0x55400000u, 0xffffffe5u, 12u), //        #-++***********+++++++-#
  uvec4(0xafffffffu, 0x95555556u, 0xfffffffau, 11u), //         #---++++++++++++++---#
  uvec4(0xffffffffu, 0xaaaaaaaau, 0xffffffffu, 10u), //          ##----------------##
  uvec4(0xffffffffu, 0xffffffffu, 0xffffffffu, 8u) //            ################
);
const int CHEEK = 30; // the first row whose sides stretch when the jaw drops
const int CHIN = 35;  // the first row that moves down with the jaw

// The color at a place counted in the face's own pixels from the middle of its
// top row, or -1. drop is how far the jaw has dropped.
int face(vec2 at, int drop) {
  int y = int(floor(at.y)), x = int(floor(abs(at.x)));
  if (y < 0 || y >= 42 + drop) return -1;
  highp uvec4 row = FACE[y < CHIN ? y : max(CHIN, y - drop)];
  if (x < int(row.w)) {
    int column = 24 + int(floor(at.x));
    highp uint bits = column < 16 ? row.x : column < 32 ? row.y : row.z;
    return int((bits >> uint(2 * (column % 16))) & 3u);
  }
  // The sides of the open mouth.
  if (y < CHEEK || y >= 38 + drop) return -1;
  int rim = 14 - int(float(y - CHEEK) * 3.0 / (8.0 + float(drop)));
  if (x > rim) return -1;
  return x == rim || x < rim - 2 ? 3 : x == rim - 1 && at.x < 0.0 ? 1 : 2;
}

// The flashes the two skulls start from. Keep them out of skull() and
// smallSkull(): with an early return there, Direct3D's compiler dropped one
// flash without a word, and for the other failed in a way that loses the WebGL
// context once the program draws.
// Eleven points: twelve could be misread.
int flash(vec2 p, float t) {
  float d = 0.45 + 5.0 * t - length(p)
    - 0.095 * cos(11.0 * atan(p.y, p.x) + seed);
  return d > 0.14 ? 0 : d > 0.045 ? 1 : d > 0.0 ? 2 : -1;
}
int smallFlash(vec2 g) {
  g += 0.5;
  float r = length(g) + 2.0 * cos(8.0 * atan(g.y, g.x));
  return r < 6.0 ? 0 : r < 8.5 ? 1 : -1;
}

int skull(vec2 p, float t) {
  float r = length(p), a = atan(p.y, p.x);
  float grown = easeOut(t * 3.9), gone = sat((t - 0.54) * 2.2);

  // The fireball, with tongues of flame over its top half.
  float wave = 0.06 * sin(9.0 * a - 13.0 * t) + 0.04 * cos(17.0 * a + t * 19.0);
  float fire = 0.90 * grown + wave - r - 1.12 * gone;
  float v = p.y + 0.5 * gone;
  float curl = p.x + 0.072 * sin(10.0 * v - 2.0 + 9.0 * t)
    + 0.04 * cos(15.0 * v + 13.0 * t);
  float tongue = knobs.x * (0.16 * sin(23.0 * curl + 9.0 * t)
    + 0.13 * sin(37.0 * curl - 7.0 * t) + 0.06 * cos(53.0 * curl));
  if (v < 0.0)
    fire = max(fire, (0.78 + v + min(0.0, 0.4 - abs(p.x)) * 1.7 + tongue) * grown
      - 1.0 + grown - gone);
  int col = fire > 0.38 ? 0 : fire > 0.18 ? 1 : fire > 0.045 ? 2
    : fire > 0.0 ? 3 : -1;

  // The face, burning away from the chin up.
  vec2 q = p * 30.0 + vec2(0.0, 19.0 + floor(9.0 * gone));
  float burn = q.y / 40.0 + 0.32 * tongue + 0.13 * sin(q.x * 0.48 + t * 17.0);
  if (t > 0.12 && burn < 1.48 - 1.8 * gone && r < easeOut((t - 0.12) * 6.0)) {
    int s = face(q, int(6.0 * easeOut((t - 0.26) * 7.0)));
    if (s >= 0) {
      if (q.y < 17.0) s = min(s, col < 0 ? 2 : col);
      if (q.y < 15.0) s = burn < 0.21 + tongue ? 1 : 0; // the scalp is on fire
      if (q.y >= 17.0 && s == 3 && q.y < 30.0 && t > 0.31) {
        vec2 eye = vec2(abs(q.x) - 8.0, q.y - 24.0 + 0.22 * (abs(q.x) - 8.0));
        float d = (abs(eye.x) + abs(eye.y) * 1.55) / max(0.1, knobs.y);
        if (d < 4.0) s = d < 2.0 ? 0 : 1;
      }
      col = s;
    }
  }

  // A hydrogen bomb has room for a bright line around the fire.
  if (big > 0.5 && PLAIN < 0.5 && r > 0.71 && fire > 0.015 && fire < 0.036) col = 1;

  // Embers flying out, one to a slice of the circle.
  float slices = big > 0.5 ? 7.0 : 4.0;
  float slice = floor(a * slices), b = hash(slice);
  if (t > 0.19 && PLAIN < 0.5 && (r > 0.81 || col < 0)) {
    vec2 ember = turn(-(slice + 0.5) / slices) * p;
    ember.x -= 0.57 + 0.43 * fract(t * 1.65 + b);
    if (max(abs(ember.x) * 0.65, abs(ember.y)) < 0.041 * knobs.z * (1.0 - gone))
      col = b > 0.4 ? 0 : 1;
  }
  return col;
}

// The face for warheads: half of each row, from the nose out, as pairs of bits,
// and above those half the row's width.
const highp uint SMALL_FACE[15] = uint[15](
  393216u, //    ************
  462848u, //   +************+
  544768u, //  ++************++
  544768u, //  ++************++
  587008u, //  ##++********++##
  556992u, //  +####******####+
  557041u, //  +#####*++*#####+
  557041u, //  +#####*++*#####+
  548819u, //  ++###+*##*+###++
  472067u, //   #+****##****+#
  578816u, //  #+++********+++#
  396492u, //    #*#*#**#*#*#
  397311u, //    ############
  396492u, //    #*#*#**#*#*#
  328533u //     #++++++++#
);

// The warhead's skull in a small ragged flame, drawn on its own grid of 36
// pixels. g is the pixel, counted from the middle.
int smallSkull(vec2 g, float t) {
  float x = g.x < 0.0 ? -g.x - 1.0 : g.x, y = g.y, k = floor(t * 10.0);
  float gone = sat((t - 0.6) * 2.5), b = h2(g + 3.0);

  // Round below, with tongues above that change at every step.
  float grown = t < 0.2 ? 0.72 : 1.0;
  float n = hash(floor((g.x + 30.0) / 2.0) + k * 7.0);
  float top = (-6.0 - (2.0 + 9.0 * n) * knobs.x * (1.0 - x * x / 130.0)) * grown
    - 4.0 * gone;
  float side = (10.6 - 0.045 * (y - 1.0) * (y - 1.0)
    + (hash(y + k * 5.0) - 0.5) * 2.0) * grown * (1.0 - 0.75 * gone);
  float low = (11.5 - 0.05 * x * x) * grown - 15.0 * gone;
  float d = min(min(side - x, (y - top) * 0.7), low - y);
  int col = -1;
  if (d > 0.0 && b >= gone * 0.9) col = d < 1.6 ? 2 : 1;
  if (col == 1 && y < -5.0 && y > -6.0 - 5.0 * n && x < 6.0 && n > 0.45) col = 0;
  if (t < 0.2) return col == 1 && d > 4.0 ? 0 : col;

  int row = int(y) + 5;
  if (row >= 0 && row < 15 && float(row) < 15.0 - 19.0 * gone && b >= gone * 0.8) {
    highp uint line = SMALL_FACE[row];
    if (x < float(line >> 16u)) {
      col = int((line >> uint(2 * int(x))) & 3u);
      if (g.x > 3.0 && col < 2 && row < 11) col++; // the shaded side
      if (t > 0.35 && row == 6 && x >= 3.0 && x < 5.0) col = 0; // the eyes light up
    }
  }
  return col;
}

void main() {
  float steps = lite > 0.5 ? 10.0 : big > 0.5 ? 32.0 : 23.0;
  float t = floor(age * steps) / steps;
  vec2 p = artPixel(pixelSize);
  int col = -1;
  if (kind == 48 && lite > 0.5) {
    vec2 g = floor(p * 18.0);
    col = t < 0.1 ? smallFlash(g) : smallSkull(g, t);
  } else if (kind == 48) col = t < 0.065 ? flash(p, t) : skull(p, t);
  paint(col);
}
