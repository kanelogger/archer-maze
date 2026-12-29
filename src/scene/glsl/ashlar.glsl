// Dressed stone in metres. Courses follow the corner stones, independent
// of cell boundaries or camera position. Every block has a fixed source,
// patina, orientation, edge wear and roughness.
uniform sampler2D masonry;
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

vec3 quarry(vec2 p){
  vec3 v=fract(p.xyx*vec3(.1031,.1030,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.xxy+v.yzz)*v.zyx);
}

// Interiors of individual blocks in the original masonry atlas. UVs start
// at the bottom of the image. Ignore the original mortar and bake no light.
const vec4 blocks[14]=vec4[](
  vec4(.021,.828,.138,.145),vec4(.196,.839,.346,.124),vec4(.616,.832,.347,.139),
  vec4(.026,.662,.276,.121),vec4(.366,.671,.288,.123),vec4(.716,.669,.256,.113),
  vec4(.116,.476,.414,.122),vec4(.603,.477,.305,.113),
  vec4(.019,.314,.399,.104),vec4(.477,.313,.220,.102),vec4(.779,.316,.206,.097),
  vec4(.139,.145,.244,.113),vec4(.438,.148,.365,.112),vec4(.321,.021,.312,.079)
);

vec3 dressedStone(vec2 p,float wall,vec2 slope,float nearWeight,vec2 detail,vec3 grain,
                  out vec2 bevel,out float openness,out float roughness){
  vec2 dx=dFdx(p),dy=dFdy(p);
  // A displaced continuous seam shared by both neighbours. The coarse wave
  // is bedding error; small chips are sampled from unlit mineral detail.
  // Keep chip sizes physical, not tied to the pixel footprint. The coarser
  // levels guide erosion, the full band still shades the granite itself.
  vec3 flake=textureLod(albedo,p*.59+wall*.16,3.8).rgb;
  vec3 bed=textureLod(albedo,p*.288-vec2(wall*.03,0.),4.05).rgb;
  float damage=smoothstep(.035,.175,.52-flake.g+.4*(.5-bed.r));
  vec2 erode=(grain.gr-.49)*.004+(flake.br-.48)*(.087+.066*damage);
  p+=erode+vec2(.034*sin(p.y*1.27+p.x*.8),.009*sin(2.7*p.x+wall)+.013*sin(.71*p.x+wall*2.));
  const float rise=.664;
  float y=(p.y+.18+.017*sin(p.y*2.5+wall))/rise;
  float course=floor(y);
  vec3 lift=quarry(vec2(wall,course));
  float run=1.19+.74*lift.x;
  float x=(p.x+.157*sin(1.67*p.x+7.*lift.y)+.24*cos(p.x*.73+wall))/run+lift.z;
  vec2 size=vec2(run,rise),f=fract(vec2(x,y));
  vec3 cut=quarry(vec2(floor(x)+wall*31.,course+7.1*wall));
  // Round the corners and taper the weathered shoulders into deep joints.
  vec2 edge=(.5-abs(f-.5))*size;
  float radius=.022+.071*cut.z;
  vec2 r=radius-edge;
  float dist=radius-(length(max(r,0.))+min(0.,max(r.x,r.y)));
  dist-=.003+.007*cut.x+.037*damage;
  // A split opens from one bed joint. Carry its broken arris through
  // a short branching fracture, keyed to this particular block.
  float pixel=min(.051,.52*(length(dx)+length(dy)));
  float fracture=0.,lip=0.;
  if(cut.x<.36 && pixel<.022){
    float runout=(cut.y<.5?f.y:1.-f.y)*rise;
    float across=(f.x-.18-.64*fract(cut.z*4.72))*run;
    float slopeX=(cut.y-.5)*1.33;
    float drift=(flake.g-.48)*.163+(grain.g-.48)*.026+(bed.r-.46)*.243;
    float split=across+slopeX*runout+drift;
    float join=.067+cut.z*.123;
    float branch=split-(runout-join)*(.4+cut.x)-.052*(flake.b-.43);
    float taper=1.-smoothstep(.103+.14*cut.y,.29+.33*cut.z,runout);
    float fork=smoothstep(join-.014,join+.026,runout)*(1.-smoothstep(join+.05,join+.141,runout));
    float width=.002+.006*taper;
    float fade=1.-smoothstep(.006,.022,pixel);
    float close=1.-smoothstep(width-pixel,width+pixel,abs(split));
    float minor=1.-smoothstep(.003-pixel,.003+pixel,abs(branch));
    fracture=fade*max(taper*close,fork*minor*.71);
    lip=taper*fade*sign(split)*(1.-smoothstep(.003,.026,abs(split)));
    // Widen the split where the exposed corner has flaked away.
    float chip=.043+.067*cut.z-.78*abs(split)-.91*runout+.081*(flake.r-.51);
    dist-=max(0.,chip)*fade;
  }
  float slopeWidth=.017+.033*cut.y+.029*damage;
  float face=smoothstep(.002,slopeWidth,dist);
  vec2 axis=max(r,.0001);
  vec2 direction=normalize(axis)*sign(.5-f);
  float rounding=(1.-smoothstep(.005,slopeWidth,dist))*smoothstep(-.009,.013,dist);
  bevel=direction*rounding*(.38+.58*cut.z+.48*damage);
  bevel.x+=.39*lip;
  float grout=1.-smoothstep(-pixel,.008+pixel,dist);
  openness=(.61+.39*face)*(1.-.31*grout)*(1.-.55*fracture);
  roughness=mix(.55+.32*cut.y,.95,grout);

  vec4 atlas=blocks[int(floor(cut.x*14.))];
  vec2 flip=2.*step(vec2(.5),cut.yz)-1.;
  vec2 offset=slope*nearWeight*(.004+.012*(1.-face))/size;
  // Each block samples a different part of its slab. Keep the sampling
  // footprint inside the source even where parallax exposes a joint.
  vec3 crop=quarry(cut.xy*93.7);
  vec2 span=.72+.24*crop.zx;
  vec2 origin=.5+(crop.xy-.5)*(.97-span);
  vec2 coord=atlas.xy+atlas.zw*(origin+span*flip*(f-.5-offset));
  vec2 scale=flip*span*atlas.zw/size;
  vec3 large=textureGrad(masonry,coord,dx*scale,dy*scale).rgb;
  // The broad pits and chips must catch the same moving light as the
  // fine granite. Use a central difference in metres on this slab alone.
  // Fade unresolved slopes before a texel spans the entire feature.
  float chisel=face*(1.-smoothstep(.006,.023,pixel));
  if(chisel>.001){
    vec2 stepU=vec2(scale.x*.012,0.),stepV=vec2(0.,scale.y*.012);
    vec2 sx=dx*scale,sy=dy*scale;
    vec2 gradient=vec2(
      textureGrad(masonry,coord+stepU,sx,sy).g-textureGrad(masonry,coord-stepU,sx,sy).g,
      textureGrad(masonry,coord+stepV,sx,sy).g-textureGrad(masonry,coord-stepV,sx,sy).g);
    // Limit the slope around bright lichen. It is mostly a change in
    // reflectance and should not grow spiky silhouettes under a sconce.
    bevel+=gradient*(.73*chisel*inversesqrt(1.+9.*dot(gradient,gradient)));
  }
  vec3 salt=textureGrad(albedo,detail*.33+cut.xy,dx*1.31,dy*1.31).rgb;
  vec3 stone=large*(.91+.22*cut.y)*(.78+.43*salt);
  stone*=mix(vec3(.79,.85,.87),vec3(1.11,1.02,.93),cut.z);
  stone*=mix(.94,1.06,smoothstep(.28,.76,grain.g));
  stone*=1.-.52*fracture+.061*abs(lip);
  // Water running down from the coping crosses several courses. The stone
  // stays damp near the footing, with moss spreading out of recessed joints.
  float runoff=textureLod(albedo,p*vec2(.63,.073)+wall*.23,4.6).g;
  float splash=1.-smoothstep(.08,1.6,p.y+.53*(bed.g-.46));
  float soak=smoothstep(.47,.62,.77*runoff+.23*flake.g+.064*splash);
  float damp=sat(.65*soak+.41*splash+.15*damage);
  roughness=mix(roughness,.385,damp*(1.-grout));
  stone*=1.-.19*damp;
  float moss=(1.-smoothstep(.34,.56,bed.g))*(.25+.75*damage);
  float colony=smoothstep(.39,.68,.37*(1.-flake.g)+.48*damp+.53*moss+.13*(1.-face));
  stone=mix(stone,stone*vec3(.69,.91,.51),colony);
  vec3 mortar=mix(vec3(.26,.247,.22),vec3(.101,.145,.067),max(moss,colony))*(.44+grain);
  stone=mix(stone,mortar,(1.-face)*moss*.6);
  return mix(stone,mortar,grout);
}
