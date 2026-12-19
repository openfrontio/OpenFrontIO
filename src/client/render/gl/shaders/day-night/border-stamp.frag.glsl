#version 300 es
precision highp float;
precision highp usampler2D;

uniform usampler2D uTileTex;
uniform sampler2D uPalette;
uniform sampler2D uBorderTex;     // RGBA8 — border flags from BorderComputePass
uniform sampler2D uDefenseCoverageTex; // R8 — 1.0 = defended by same-owner post
uniform sampler2D uAffiliation;   // 256×2 RGBA8 — affiliation colors (row 0 = border)
uniform vec2 uMapSize;
uniform int uAltView;
uniform uint uHighlightOwner;
uniform float uHighlightBrighten;
uniform float uDefenseCheckerDarken;
uniform float uEmbargoTintRatio;
uniform float uFriendlyTintRatio;
uniform vec3 uEmbargoTint;
uniform vec3 uFriendlyTint;
uniform int uAllianceView;        // 1 = outline the allies flagged in uIsAlly
uniform usampler2D uIsAlly;       // R8UI — 1 px per owner. 1 = ally of the hovered player
uniform vec3 uAllyColor;

in vec2 vWorldPos;
out vec4 fragColor;

uint ownerAt(ivec2 tc) {
  return texelFetch(uTileTex, tc, 0).r & uint(OWNER_MASK);
}

// True when a tile within ALLY_OUTLINE_TILES of tc belongs to someone else,
// i.e. tc is on the inside edge of its owner's land.
bool nearEdge(ivec2 tc, uint owner) {
  ivec2 hi = ivec2(uMapSize) - 1;
  for (int dy = -ALLY_OUTLINE_TILES; dy <= ALLY_OUTLINE_TILES; dy++) {
    for (int dx = -ALLY_OUTLINE_TILES; dx <= ALLY_OUTLINE_TILES; dx++) {
      ivec2 p = clamp(tc + ivec2(dx, dy), ivec2(0), hi);
      if (ownerAt(p) != owner) return true;
    }
  }
  return false;
}

void main() {
  ivec2 tc = ivec2(floor(vWorldPos));
  if (tc.x < 0 || tc.y < 0 || tc.x >= int(uMapSize.x) || tc.y >= int(uMapSize.y)) discard;

  uint raw = texelFetch(uTileTex, tc, 0).r;
  uint owner = raw & uint(OWNER_MASK);

  // Alliance view: a thick outline just inside each ally's land. The fill is
  // left alone, so every player keeps their own color.
  if (uAllianceView != 0 && owner != 0u &&
      texelFetch(uIsAlly, ivec2(int(owner), 0), 0).r == 1u &&
      nearEdge(tc, owner)) {
    fragColor = vec4(uAllyColor, 1.0);
    return;
  }

  // Read pre-computed border flags from BorderComputePass
  vec4 borderData = texelFetch(uBorderTex, tc, 0);
  float borderType = borderData.r;      // 0=interior, ~0.5=normal, ~1.0=highlight
  bool defense = texelFetch(uDefenseCoverageTex, tc, 0).r > 0.5; // same-owner defense post nearby
  float relation = borderData.a;        // 0.0=neutral, ~0.5=friendly, ~1.0=embargo

  bool isBorder = borderType > 0.25;
  bool isHighlightBorder = borderType > 0.75 || (uHighlightOwner != 0u && owner == uHighlightOwner);

  // --- Border stamp: full-brightness border color ---
  if (isBorder && owner != 0u) {
    vec3 bc;
    if (uAltView != 0) {
      // Alt-view: pure affiliation color from palette row 0
      bc = texelFetch(uAffiliation, ivec2(int(owner), 0), 0).rgb;
    } else {
      float u = (float(owner) + 0.5) / float(PALETTE_SIZE);
      bc = texture(uPalette, vec2(u, 0.75)).rgb;
      if (isHighlightBorder) {
        bc = mix(bc, vec3(1.0), uHighlightBrighten);
      }
      // Relationship tint (applied BEFORE defense checkerboard, matching game)
      if (relation > 0.75) {
        bc = mix(bc, uEmbargoTint, uEmbargoTintRatio);
      } else if (relation > 0.25) {
        bc = mix(bc, uFriendlyTint, uFriendlyTintRatio);
      }
      // Defense bonus: checkerboard darken (applied AFTER tint, matching game)
      if (defense) {
        bool checker = ((tc.x + tc.y) & 1) == 1;
        if (checker) bc *= uDefenseCheckerDarken;
      }
    }
    fragColor = vec4(bc, 1.0);
    return;
  }

  discard;
}
