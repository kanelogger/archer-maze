// Cardinal irradiance lobes, integrated over the local skyline. Use the
// true normal including garment folds. Near the top of a wall the sky
// becomes an unobstructed hemisphere independently of the valley floor.
uniform sampler2D skyAccess;
float sideSky(vec3 normal,vec2 at,float height) {
  vec4 lobes=textureLod(skyAccess,at/85.5,0.);
  vec2 facing=mix(lobes.zw,lobes.xy,step(vec2(0.),normal.xz));
  float side=dot(facing,normal.xz*normal.xz);
  float aperture=side+normal.y*normal.y*(.25+.53*max(0.,normal.y));
  return mix(aperture,1.,smoothstep(1.,4.5,height));
}
