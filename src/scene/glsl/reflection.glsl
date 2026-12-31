uniform sampler2D skyImage;
uniform vec4 skyFrame;
// Reflected longitude is relative to the actual moon in this seeded sky.
// At oblique directions fall back to the diffuse cloud bank.
vec3 skyReflection(vec3 dir,float blur,vec3 cloud) {
  float longitude=atan(dir.x*moon.z-dir.z*moon.x,dot(dir.xz,moon.xz)+.000001);
  float latitude=asin(clamp(dir.y,-1.,1.));
  const float turn=6.28318530718;
  vec2 skyUv=skyFrame.xy+vec2(longitude,3.*(skyFrame.w-latitude))*skyFrame.z/turn;
  vec2 survey=lunarUV(skyUv,skyFrame.xy);
  vec3 skyLight=lunarRadiance(survey,skyFrame.xy,textureLod(skyImage,survey,blur).rgb);
  float sector=1.-smoothstep(.87,1.12,abs(longitude));
  float visible=smoothstep(.13,.29,dir.y)*sector;
  return mix(cloud*skySpectrum(),skyLight*skyLight*1.46,visible);
}
