// The mirror stores sqrt(linear radiance / 4). Alpha encodes world height,
// giving accurate parallax right down to boot contact. Zero is open sky.
uniform highp sampler2D poolImage;
uniform vec4 poolFrame;
uniform mat4 viewProjection;

// Exact unpolarised air-to-water reflectance, especially useful at the
// shallow angles available in the camera room.
float waterFresnel(float cosI) {
  const float n=1.333;
  float cosT=sqrt(1.-(1.-cosI*cosI)/sq(n));
  float rs=(cosI-n*cosT)/(cosI+n*cosT);
  float rp=(n*cosI-cosT)/(n*cosI+cosT);
  return .5*(rs*rs+rp*rp);
}

vec3 reflectedScene(vec3 ray, vec3 V, float range, float film, float rough) {
  float fallbackLod=1.9+3.5*(1.-film);
  if(poolFrame.w<.5 || ray.y<=.001)return reflection(ray,fallbackLod);
  vec2 uv=gl_FragCoord.xy/poolFrame.xy;
  float tag=textureLod(poolImage,uv,0.).a;
  float elevation=tag<=.015?7.:1.8*max(0.,tag-.09)/max(.01,1.-tag);
  // A flat normal projects back to exactly the current pixel at any
  // depth. Perturbations should vanish at contact and grow with distance
  // behind the water. Project the reflected position back in camera space.
  float travel=min(23.,elevation/max(V.y,.03));
  vec3 ghost=pos+travel*vec3(ray.x,-ray.y,ray.z);
  vec4 clip=viewProjection*vec4(ghost,1.);
  vec2 bent=clip.xy/max(.02,clip.w)*.5+.5;
  vec2 shift=bent-uv;
  shift*=min(1.,.035/max(.00001,length(shift)));
  vec2 sampleAt=uv+shift;
  float portion=travel/(range+travel);
  float deviation=.0025+.017*sq(1.-film)+.015*rough*rough;
  float mip=clamp(log2(max(1.,deviation*poolFrame.z*portion)),0.,3.9);
  vec4 hit=textureLod(poolImage,sampleAt,mip);
  vec2 border=min(sampleAt,1.-sampleAt);
  float confidence=smoothstep(.001,.021,min(border.x,border.y))*smoothstep(.012,.09,hit.a);
  vec3 reflected=4.*hit.rgb*hit.rgb;
  if(confidence>.999)return reflected;
  return mix(reflection(ray,fallbackLod),reflected,confidence);
}
