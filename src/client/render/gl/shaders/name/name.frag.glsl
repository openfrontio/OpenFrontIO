#version 300 es
precision highp float;

uniform sampler2D uAtlas;
uniform float uDistRange;
uniform float uOutlineWidth;
uniform float uNightAmbient;
uniform vec3  uOutlineColor;
uniform float uOutlineUsePlayerColor;
uniform float uFillUsePlayerColor;
uniform float uHoverGlowWidth; // px the white hover glow extends past the outline
uniform float uHoverGlowAlpha; // peak opacity of the hover glow

in vec2 vUV;
in vec4 vPlayerColor;   // player territory color (rgb) + alpha
in float vNameShade;      // name fill grayscale shade (0.0 = black)
flat in float vHighlight; // 1.0 when this player is hovered (white glow)
flat in float vStaff;     // staff tag role (STAFF_ROLES index + 1), 0 = none
flat in float vTagT;      // place along the tag, 0 .. 1
out vec4 fragColor;

// Staff tag colours (packages/shared/src/StaffTag.ts STAFF_TAG_STYLE): the
// two ends of each role's gradient; a solid role repeats its colour.
const vec3 STAFF_JR_MOD     = vec3(1.0, 0.50196, 0.0);              // #ff8000
const vec3 STAFF_MOD        = vec3(0.89412, 0.49804, 0.21569);      // #e47f37
const vec3 STAFF_LEAD_MOD_A = vec3(1.0, 0.72941, 0.14902);          // #ffba26
const vec3 STAFF_LEAD_MOD_B = vec3(1.0, 0.0, 0.26667);              // #ff0044
const vec3 STAFF_ADMIN_A    = vec3(0.0, 0.94510, 1.0);              // #00f1ff
const vec3 STAFF_ADMIN_B    = vec3(0.55294, 0.0, 1.0);              // #8d00ff
const vec3 STAFF_OF_TEAM_A  = vec3(1.0, 1.0, 1.0);                  // #ffffff
const vec3 STAFF_OF_TEAM_B  = vec3(0.0, 0.51765, 0.81961);          // #0084d1

vec3 staffTagColor(int role, float t) {
  if (role == 1) return STAFF_JR_MOD;
  if (role == 2) return STAFF_MOD;
  if (role == 3) return mix(STAFF_LEAD_MOD_A, STAFF_LEAD_MOD_B, t);
  if (role == 5) return mix(STAFF_OF_TEAM_A, STAFF_OF_TEAM_B, t);
  return mix(STAFF_ADMIN_A, STAFF_ADMIN_B, t);
}

float median(float r, float g, float b) {
  return max(min(r, g), min(max(r, g), b));
}

void main() {
  // Degenerate fragment — skip
  if (vPlayerColor.a <= 0.0) discard;

  // Border darkens with night: t² stays dark longer, snaps toward the
  // outline color late in the day cycle.
  float t = 1.0 - uNightAmbient;
  float borderT = t * t;

  // Compute fill color: player color, or per-type grayscale shade
  // (black for human, grayer for nation/bot). Applies in day and night.
  vec3 defaultFill = vec3(vNameShade);
  vec3 fillColor = mix(defaultFill, vPlayerColor.rgb, uFillUsePlayerColor);
  // The staff tag keeps its role colour; the name after it is unchanged.
  if (vStaff > 0.5) fillColor = staffTagColor(int(vStaff + 0.5), vTagT);

  vec3 msd = texture(uAtlas, vUV).rgb;
  float sd = median(msd.r, msd.g, msd.b);

  vec2 unitRange = uDistRange / vec2(textureSize(uAtlas, 0));
  vec2 screenTexSize = 1.0 / fwidth(vUV);
  float screenPxRange = max(0.5 * dot(unitRange, screenTexSize), 1.0);

  float screenPxDist = screenPxRange * (sd - 0.5);
  float fillAlpha = clamp(screenPxDist + 0.5, 0.0, 1.0);

  // The SDF saturates at sd=0 (screenPxDist = -screenPxRange*0.5).
  // Reserve a 1px margin so saturated fragments always get alpha=0.
  float maxOutline = max(screenPxRange * 0.5 - 1.0, 0.0);
  float effectiveOutline = min(uOutlineWidth, maxOutline);

  vec3 color;
  float coverage;
  if (uOutlineWidth > 0.0) {
    float outlineDist = screenPxDist + effectiveOutline;
    float outlineAlpha = clamp(outlineDist + 0.5, 0.0, 1.0);

    vec3 nightOutlineColor = mix(vec3(0.0), uOutlineColor, borderT);
    vec3 borderColor = mix(nightOutlineColor, vPlayerColor.rgb, uOutlineUsePlayerColor);
    color = mix(borderColor, fillColor, fillAlpha);
    coverage = outlineAlpha;
  } else {
    color = fillColor;
    coverage = fillAlpha;
  }

  // Soft white glow behind the hovered player's name. Width is clamped to
  // the SDF margin past the outline so it never hard-clips at the quad edge.
  if (vHighlight > 0.5 && uHoverGlowAlpha > 0.0) {
    float glowWidth = min(uHoverGlowWidth, max(maxOutline - effectiveOutline, 0.0));
    if (glowWidth > 0.0) {
      float g = clamp(1.0 + (screenPxDist + effectiveOutline) / glowWidth, 0.0, 1.0);
      float glowAlpha = g * g * uHoverGlowAlpha;
      float total = coverage + glowAlpha * (1.0 - coverage);
      if (total > 0.0) {
        color = mix(vec3(1.0), color, coverage / total);
        coverage = total;
      }
    }
  }

  fragColor = vec4(color, vPlayerColor.a * coverage);
}
