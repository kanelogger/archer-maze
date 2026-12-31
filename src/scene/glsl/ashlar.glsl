// Stone walls and their lighting. All dimensions in metres.
uniform int lampCount;
varying vec4 fixtureLight;
uniform vec4 mount; // half width, half height, rise and light probe offset

// Recessed joints lose grazing light first. A wick is an extended
// emitter, so part of its light still reaches just behind the lip.
float jointTransmission(float cosine,float openness,float radius){
  return smoothstep(-radius,.025+.6*(1.-openness),cosine);
}

// The emitter lies 42 cm off the mounting plane. On that plane the wood,
// shade and oil reservoir block light close to the fixings. An extended
// wick leaves a soft penumbra, strongest near the wall and the lower cup.
float mountingShadow(vec3 delta,vec3 faceNormal){
  if(abs(dot(faceNormal,delta)-mount.w)>.005)return 0.;
  float x=abs(dot(delta.xz,vec2(faceNormal.z,-faceNormal.x)));
  vec2 panel=abs(vec2(x,delta.y+mount.z))-mount.xy;
  float distanceToWood=length(max(panel,0.));
  float shade=1.-smoothstep(.0,.084,distanceToWood);
  // Project the rolled iron lips above and below the wick. The shade is
  // wider than the oil cup. Soften their edges as the penumbra opens.
  float h=abs(delta.y);
  float side=delta.y<0.?1.:.83;
  float cone=smoothstep(.143,.334,h)*(1.-smoothstep(.41,.94,h));
  cone*=1.-smoothstep(side*(.083+.15*h),side*(.191+.25*h),x);
  float bracket=(1.-smoothstep(.013,.053,x))*(1.-smoothstep(.092,.147,abs(delta.y+.46)));
  float lip=1.-smoothstep(.011,.056,abs(h-.264-.16*x));
  lip*=1.-smoothstep(.12,.207,x);
  return max(max(shade*.94,bracket*.87),max(cone*.72,lip*.58));
}

uniform sampler2D surveyRelief;

// Optical depth in the original material. Shift a surface sample in
// the tangent plane only. The nominal wall and the shadow caster remain
// coincident with the projectile collision plane.
vec2 stoneIntersection(vec2 tc0,vec2 slope,vec2 gx,vec2 gy,float detail){
  if(detail<.001)return tc0;
  #if QUALITY >= 3
    const int samples=14;
  #elif QUALITY >= 2
    const int samples=9;
  #elif QUALITY >= 1
    const int samples=5;
  #else
    const int samples=3;
  #endif
  const float stepDepth=.88/float(samples);
  // The 2 m source has a 44.8 mm fitted full height range. Both
  // the relief and the surface tile are scaled by the same factor.
  vec2 ray=slope*detail*.0448/vec2(2.,1.);
  vec2 offset=ray*.19;
  float previous=.95;
  for(int j=0;j<samples;j++){
    offset-=ray*stepDepth;
    float h=textureGrad(surveyRelief,tc0+offset,gx,gy).a*1.25-.25;
    float miss=.95-h-stepDepth*float(j+1);
    if(miss<=0.){
      offset+=ray*stepDepth*sat(-miss/max(.00001,previous-miss));
      break;
    }
    previous=miss;
  }
  return tc0+offset;
}

vec3 photographed(vec2 p,float wall,vec2 slope,float nearWeight,vec3 grain,
                  out vec2 bevel,out float openness,out float roughness){
  vec2 dx=dFdx(p),dy=dFdy(p);
  vec2 uvScale;
  vec2 tc0=surveyUV(p,wall,uvScale);
  vec2 gx=dx*uvScale,gy=dy*uvScale;
  vec2 tc1=stoneIntersection(tc0,vec2(sign(uvScale.x),1.)*slope,gx,gy,nearWeight);
  vec4 rock=textureGrad(surveyColor,tc1,gx,gy);
  vec4 shape=textureGrad(surveyRelief,tc1,gx,gy);
  float occlusion=sat(1.25*rock.a-.25);
  float height=sat(1.25*shape.a-.25);
  vec2 slopeMap=vec2(sign(uvScale.x),1.)*(shape.rg*2.-1.);
  float nz=sqrt(max(.17,1.-dot(slopeMap,slopeMap)));
  float pixel=.5*(length(dx)+length(dy));
  float strength=.64-.33*smoothstep(.003,.021,pixel);
  bevel=-strength*slopeMap/nz;
  float trough=1.-smoothstep(.21,.67,height);
  openness=(.29+.71*occlusion)*(1.-.29*trough);
  roughness=clamp(.11+shape.b+.19*trough,.33,.95);
  // A dry, neutral calibration and a separate water/vegetation layer.
  vec3 stone=rock.rgb*dryStone;
  vec3 flake=textureLod(albedo,p*.33+wall*.16,3.8).rgb;
  float crust=smoothstep(.39,.6,flake.g+.21*grain.g-.1);
  stone*=.828+.28*crust;
  stone*=.94+.14*smoothstep(.25,.71,grain.g);
  float blot=textureLod(albedo,p*.212+wall*.21,4.7).g;
  stone*=mix(vec3(.81,.87,.92),vec3(1.17,1.13,1.08),smoothstep(.35,.61,blot));
  // Porous streak sheltered behind the hanging lantern.
  vec3 smudge=fixtureLight.xyz-pos;
  float soot=exp2(-sq(length(smudge.xz)-.45)*17.)*smoothstep(.12,.74,-smudge.y)*(1.-smoothstep(.77,1.52,-smudge.y));
  stone*=1.-.21*soot*fixtureLight.w;
  stone=mix(stone,vec3(dot(stone,vec3(.24,.63,.13))),.49);
  float lichen=smoothstep(.48,.69,.82*(1.-flake.g)+.22*trough);
  stone*=mix(vec3(1.),vec3(.72,.94,.56),lichen);
  vec2 drainage=p*vec2(.59,.078)+wall*.14;
  float runoff=textureLod(albedo,drainage,4.6).g;
  float splash=1.-smoothstep(.09,1.48,p.y+.25*(flake.g-.46));
  float soak=smoothstep(.48,.65,.73*runoff+.27*flake.g+.062*splash+.046*weather.y);
  float damp=sat(.62*soak+.42*splash+.16*weather.x);
  roughness=mix(roughness,.31,damp*(1.-trough*.68));
  stone*=1.-.19*damp;
  // Keep the photographic low frequencies and attenuate the highest
  // contrast grains that would alias under a moving grazing highlight.
  vec3 average=textureLod(surveyColor,tc1,4.55).rgb*dryStone;
  float luma=max(.11,dot(average,vec3(.24,.63,.13)));
  float ratio=dot(rock.rgb*dryStone,vec3(.24,.63,.13))/luma;
  stone*=clamp(1.+.25*(1.-ratio),.86,1.11);
  return stone;
}
