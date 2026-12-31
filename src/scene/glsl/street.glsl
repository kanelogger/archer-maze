const mat2 streets = mat2(.99875,.04998,-.04998,.99875);
const float settScale=3.36;
vec2 streetChart(vec2 p) {
  vec2 uv=streets*p;
  // Long courses settle slowly. A second variation on a different axis
  // keeps straight joints from lining up for the entire length of a lane.
  uv+=.156*sin(p.yx*.46+p*vec2(.18,.25))+.038*cos(p*1.52+p.yx*.31);
  return uv/settScale;
}
