#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  // Safety yellow-green stands out over allied territory.
  fragColor = vec4(0.90, 1.0, 0.0, 0.94);
}
