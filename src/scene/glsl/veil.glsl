uniform sampler2D lunarMap;
uniform vec4 stormAxis;
float moonAt(vec3 p){
  vec2 uv=(p.xz+(1.5-p.y)*moon.xz/moon.y)/85.5;
  vec2 opacity=textureLod(lunarMap,uv,0.).rg;
  return mix(opacity.x,opacity.y,stormAxis.w);
}
