precision highp float;
varying vec3 pos, norm, tint, shadowPoint;
varying vec2 tc;
varying vec2 actorCut;
uniform vec3 cameraPosition, moon, haze;
uniform vec3 rightAxis, upAxis;
uniform vec4 emitters[13];
uniform vec3 radiance[13];
uniform vec4 figures[8];
uniform vec4 sightWindow;
#ifdef SIGHT_COVERAGE
varying float foreground;
#else
uniform vec4 sightBody;
#endif
#ifdef CLOTH
uniform float freeFabric;
#endif
uniform vec3 focusAxis;
uniform sampler2D albedo, moonDepth, ambientMap;
uniform float seconds;
const float PI=3.14159265;
float sq(float v){return v*v;}
float sat(float v){return clamp(v,0.,1.);}
float hash(vec2 p){return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));}

#ifdef CLOAK
varying vec4 fittings;
// Short-range occlusion between items of equipment and the cloth beneath.
float seam(vec3 p,vec3 a,vec3 b,float r){
  vec3 d=b-a;
  vec3 closest=a+d*sat(dot(p-a,d)/dot(d,d));
  return 1.-smoothstep(.62*r,1.82*r,length(p-closest));
}
float clothContact(){
  vec3 p=fittings.xyz;
  float kit;
  if(fittings.w>.5){
    float pack=seam(p,vec3(.15,.91,-.19),vec3(-.13,1.36,-.255),.103);
    float clasp=seam(p,vec3(-.13,.96,-.125),vec3(.17,1.33,-.20),.051);
    kit=max(pack,clasp);
  }else{
    // Fold around the crossing so both shoulders and both belt loops
    // share one continuous projection of the empty sheaths.
    vec3 crossed=vec3(abs(p.x),abs(p.y-1.15),p.z);
    kit=seam(crossed,vec3(0.,0.,-.172),vec3(.161,.215,-.149),.077);
  }
  float cinch=1.-smoothstep(.035,.11,abs(p.y-.94));
  float collar=1.-smoothstep(.054,.143,abs(p.y-1.45));
  return 1.-.61*max(kit,max(cinch,collar));
}
#endif

// Soft contact shadows for local, moving light. Integrate only along the actual
// fragment-to-light segment. A character behind the emitter casts no shadow.
float transmissionToLamp(vec3 ray){
  float visibility=1.;
  float invLength=1./max(dot(ray.xz,ray.xz),.0001);
  for(int j=0;j<8;++j){
    vec2 rel=figures[j].xz-pos.xz;
    float t=dot(rel,ray.xz)*invLength;
    float s=figures[j].y;
    if(s>0. && t>0. && t<1.){
      float y=(pos.y+t*ray.y)/s;
      float width=.177+.077*smoothstep(.65,1.23,y)-.093*smoothstep(1.32,1.7,y);
      float edge=.068+.148*t;
      float shape=1.-smoothstep(max(0.,width-edge),width+edge,length(rel-t*ray.xz)/s);
      float penumbra=smoothstep(.04,.29,y)*(1.-smoothstep(1.68,1.9,y));
      visibility*=1.-shape*penumbra*.83;
    }
  }
  return visibility;
}

// The baked map is dark inside solid columns. A handful of short-range taps
// blocks local light leaking sideways around the end of a stone pier.
float throughMaze(vec3 ray) {
  // Most lights fall on their own tile or an adjoining corridor. A segment
  // through two edge-adjacent open cells cannot cross a third (solid) cell.
  vec2 steps=abs(floor((pos.xz+ray.xz*.001)/4.5)-floor((pos.xz+ray.xz)/4.5));
  if(steps.x+steps.y<1.5)return 1.;
  float transmission=1.;
  for(int k=1;k<6;k++){
    vec2 uv=(pos.xz+ray.xz*(float(k)/6.))/85.5;
    float clearance=textureLod(ambientMap,uv,0.).r;
    transmission=min(transmission,smoothstep(.085,.24,clearance));
  }
  return transmission;
}

#if defined(PAVING) || defined(IRON) || defined(BRASS)
/* REFLECTION */
#endif

#ifdef PAVING
uniform sampler2D masonry;
uniform vec3 reflectedDyes[8];
uniform float cutHeight[8];
// Neck and two ankles per visible rig. Their spare lanes hold the
// interpolated scale and heading, avoiding per-pixel trigonometry.
uniform vec4 reflectedPose[24];

// Closest point on a bone projected perpendicular to the reflection ray.
// Return radial miss and depth in actor space. No division by the slope
// of the ray, including when the camera looks nearly straight down.
vec2 boneHit(vec3 ray,vec3 a,vec3 b){
  vec3 d=b-a;
  vec3 projected=d-ray*dot(ray,d);
  vec3 q=a+d*sat(-dot(a,projected)/max(.00001,dot(projected,projected)));
  float t=dot(q,ray);
  return vec2(length(q-t*ray),t);
}

vec3 reflectedCloth(vec3 ray,vec3 background,float limit){
  if(ray.y<=0.)return background;
  vec3 shade=background;
  float nearest=min(limit,9.);
  float horizontal=dot(ray.xz,ray.xz);
  float lateralRange=.83*sqrt(horizontal);
  for(int i=0;i<8;++i){
    if(reflectedDyes[i].r<=0.)continue;
    vec2 delta=figures[i].xz-pos.xz;
    float s=reflectedPose[i*3].w;
    // Reject the whole rig before loading the limbs. Keep the original
    // wall test on the actor centre as well as clipping individual bones.
    float along=dot(ray.xz,delta);
    if(along<=0. || along>=limit*horizontal ||
       abs(dot(delta,vec2(ray.z,-ray.x)))>s*lateralRange ||
       dot(delta,delta)>sq(nearest+s))continue;
    vec4 left=reflectedPose[i*3+1],right=reflectedPose[i*3+2];
    vec3 neck=(reflectedPose[i*3].xyz-pos)/s;
    vec3 hip=vec3(delta.x/s,neck.y*.58,delta.y/s);
    vec3 axis=vec3(right.w,0.,-left.w);
    vec2 body=boneHit(ray,hip,neck+vec3(0.,.235,0.));
    float height=body.y*ray.y-neck.y;
    float front=abs(dot(ray.xz,vec2(left.w,right.w)));
    float shoulder=smoothstep(-.58,-.2,height)*(1.-smoothstep(-.09,.11,height));
    float width=.173+.105*front*shoulder-.052*smoothstep(.02,.21,height);
    float miss=body.x-width;
    float t=body.y;
    // A raised boot separates from its contact point. At a distance
    // the two shins blend into one rough reflection without alternating
    // which leg is drawn on top.
    if(height<-.19){
      vec2 l=boneHit(ray,(left.xyz-pos)/s,hip-.107*axis);
      vec2 r=boneHit(ray,(right.xyz-pos)/s,hip+.107*axis);
      vec2 leg=l.x<r.x?l:r;
      if(leg.x-.097<miss){
        miss=leg.x-.097;
        t=leg.y;
      }
    }
    t*=s;
    if(t<=0. || t>=nearest)continue;
    float edge=.035+min(.21,.054*t);
    float cover=(1.-smoothstep(-edge,edge,miss))*(1.-smoothstep(4.,9.,t));
    // Use the same rising dissolve plane as the rig and moon shadow.
    // Rough water blurs the thin broken edge into a soft transition.
    cover*=smoothstep(-.055,.1,(t*ray.y-cutHeight[i])/s);
    if(cover<.01)continue;
    vec3 cloth=mix(vec3(.023,.013,.009),vec3(.011,.02,.043),smoothstep(.15,.72,t*ray.y/s));
    float collar=1.-smoothstep(.048,.15+.018*t,abs(height));
    cloth=mix(cloth,.22*reflectedDyes[i],collar);
    shade=mix(background,cloth,cover);
    nearest=t;
  }
  return shade;
}
// Trace the reflected ray through the same grid as the collision walls.
// The centre of each 4.5 m cell in the AO atlas is unambiguously solid or
// open. No screen-space history, second camera or extra geometry pass.
vec3 reflection(vec3 dir, float blur){
  vec2 cell=floor(pos.xz/4.5);
  vec2 stride=sign(dir.xz);
  vec2 inv=1./max(abs(dir.xz),vec2(.00001));
  vec2 side=abs((cell+step(vec2(0.),dir.xz))*4.5-pos.xz)*inv;
  vec3 air=vec3(.034,.066,.109);
  for(int j=0;j<6;j++){
    bool alongX=side.x<side.y;
    float dist=min(side.x,side.y);
    float height=dist*dir.y;
    if(height>3.8 || dist>17.)break;
    // At a grid vertex check both adjoining tiles before advancing
    // diagonally, just as the simulation does for line of sight.
    if(abs(side.x-side.y)<.0001){
      vec2 cellX=cell+vec2(stride.x,0.);
      alongX=textureLod(ambientMap,(cellX+.5)/19.,0.).r<.2;
    }
    vec2 advance=alongX?vec2(1.,0.):vec2(0.,1.);
    cell+=advance*stride;
    side+=4.5*advance*inv;
    if(textureLod(ambientMap,(cell+.5)/19.,0.).r<.2){
      vec3 q=pos+dist*dir;
      vec2 wallUv=vec2(alongX?q.z:q.x,height)/vec2(5.27,3.92);
      vec3 stone=textureLod(masonry,wallUv,blur+1.5).rgb;
      stone=stone*stone*vec3(.28,.42,.65)*(.45+.12*height);
      return reflectedCloth(dir,mix(stone,air,smoothstep(5.,17.,dist)),dist);
    }
  }
  return reflectedCloth(dir,skyReflection(dir,blur,air),17.);
}
#endif

/* ASHLAR */
/* YEW */

// Short-range relief mapping. Only displace in the tangent plane, and keep
// the nominal stone face at the collision boundary, including at glancing angles.
vec2 chiselled(vec2 uv,vec2 slope,float weight) {
  vec2 dx=dFdx(uv),dy=dFdy(uv);
  if(weight<.002)return uv;
  vec2 direction=slope*weight*.0037;
  vec2 offset=vec2(0.);
  float last=1.;
  const float stride=1./7.;
  float covered=0.;
  for(int i=0;i<7;i++){
    float height=textureGrad(albedo,uv+offset,dx,dy).g;
    float delta=1.-smoothstep(.04,.56,height)-covered;
    if(delta<=0.) {
      offset+=direction*stride*clamp(-delta/max(last-delta,.0001),0.,1.);
      break;
    }
    last=delta;
    covered+=stride;
    offset-=direction*stride;
  }
  return uv+offset;
}

float shadow(vec3 n) {
  #ifdef WALL
    // Test the solid plane before perturbing its normal. A bevel on the
    // far side cannot see the moon, even outside the local shadow map.
    if(dot(n,moon)<=0.)return 0.;
  #endif
  vec3 p=shadowPoint*.5+.5;
  float edge=max(abs(shadowPoint.x),abs(shadowPoint.y));
  if(edge>=1.)return .58;
  float cosTheta=dot(moon,n);
  vec2 cell=p.xy*1536.;
  vec2 origin=floor(cell)+.5;
  vec2 grad=vec2(0.);
  float width=1.31;
  float bias=.029;
  mat2 kernel=mat2(1.);
  #if defined(PAVING) || defined(WALL)
    // Depth slope at a single shadow texel. Offset each tap along the
    // receiver plane so a wide penumbra won't detach feet from the floor.
    if(abs(cosTheta)>.09)
      grad=vec2(dot(n,rightAxis),dot(n,upAxis))*(34./1536.)/cosTheta;
    // Search a wider disk on tall facades. With a near-only blocker search
    // the filter collapsed exactly at a distant wall's silhouette, making
    // one side of the shadow noticeably harder than the other.
    float separation=0., blockers=0.;
    #ifdef WALL
      const int probes=8;
    #else
      const int probes=4;
    #endif
    for(int i=0;i<probes;i++){
      vec2 offset=vec2(i<2?-4.:4.,(i==0||i==2)?-4.:4.);
      if(i>=4)offset=vec2(i==4?-13.:(i==5?13.:0.),i==6?-13.:(i==7?13.:0.));
      vec2 tap=origin+offset;
      vec2 sampleDepth=texture2D(moonDepth,tap/1536.).rg;
      float blocker=104.*(p.z-sampleDepth.r-sampleDepth.g/255.)+dot(grad,tap-cell);
      separation+=clamp(blocker-.018,0.,9.);
      blockers+=smoothstep(.018,.14,blocker);
    }
    #ifdef WALL
      width+=min(13.4,2.65*separation/max(1.5,blockers));
    #else
      width+=min(6.2,.36*separation);
    #endif
    // Break up parallel sample rows on wide wall penumbrae. Keep the
    // central contact kernel aligned so tiny feet and fletchings stay put.
    float angle=hash(gl_FragCoord.xy)*1.57*smoothstep(1.5,3.5,width);
    kernel=mat2(cos(angle),sin(angle),-sin(angle),cos(angle));
    bias=.015;
  #endif
  float lit=0., weights=0.;
  for(int i=-2;i<=2;++i){
    for(int j=-2;j<=2;++j){
      vec2 d=vec2(float(i),float(j));
      vec2 tap=origin+floor(kernel*d*width*.68+.5);
      vec2 stored=texture2D(moonDepth,tap/1536.).rg;
      vec2 delta=tap-cell;
      float dist=104.*(p.z-stored.r-stored.g/255.)+dot(grad,delta);
      float weight=exp2(-1.51*dot(delta,delta)/(width*width));
      lit+=weight*(1.-smoothstep(bias*.53,bias*1.37,dist));
      weights+=weight;
    }
  }
  return mix(lit/weights,.58,smoothstep(.82,1.,edge));
}

// Integrate the first metres of air between the eye and the visible surface.
// The same moon map that lights the ground cuts shafts through the openings.
// Beyond its stabilized footprint converge to the sky's average visibility.
float moonThroughAir(vec3 viewDir,float range,float jitter){
  vec3 along=vec3(dot(viewDir,rightAxis),dot(viewDir,upAxis),-dot(viewDir,moon))/vec3(34.,34.,104.);
  vec3 eye=.5*(shadowPoint+1.)+along*range;
  float stride=min(17.,range)*.2;
  vec3 stepRay=along*stride;
  vec3 p=eye-stepRay*(.5+.39*jitter);
  float light=0.;
  for(int i=0;i<5;i++){
    vec2 sampleDepth=textureLod(moonDepth,clamp(p.xy,.001,.999),0.).rg;
    float distanceToLight=104.*(sampleDepth.r+sampleDepth.g/255.-p.z);
    float edge=max(abs(p.x-.5),abs(p.y-.5));
    float visible=smoothstep(-.075,.08,distanceToLight);
    light+=mix(visible,.58,smoothstep(.4,.49,edge));
    p-=stepRay;
  }
  return light*.2;
}

vec3 relief(vec3 n, vec2 uv, float strength) {
  // Use symmetric texel differences instead of the constant gradient of a
  // 2x2 fragment quad, especially visible in grazing specular reflections.
  vec3 a=dFdx(pos), b=dFdy(pos);
  vec3 c=cross(b,n),d=cross(n,a);
  float det=dot(a,c);
  vec2 du=dFdx(uv),dv=dFdy(uv);
  vec2 stepX=vec2(.00155,0.);
  vec2 stepY=stepX.yx;
  vec2 grad=vec2(texture2D(albedo,uv+stepX).g-texture2D(albedo,uv-stepX).g,
                 texture2D(albedo,uv+stepY).g-texture2D(albedo,uv-stepY).g)/.0031;
  vec3 slope=dot(grad,du)*c+dot(grad,dv)*d;
  return normalize(max(abs(det),.00000001)*n-sign(det)*slope*strength);
}

// Cook–Torrance microfacets, GGX distribution and Schlick-GGX masking.
vec3 brdf(vec3 L,vec3 V,vec3 N,vec3 base,float rough,float metal) {
  float nl=sat(dot(N,L)),nv=max(.05,dot(N,V));
  vec3 H=normalize(L+V);
  float nh=sat(dot(N,H));
  float a2=sq(sq(rough));
  float D=a2/(PI*sq(nh*nh*(a2-1.)+1.));
  float k=sq(rough+1.)*.125;
  float vis=.25/(mix(nl,1.,k)*mix(nv,1.,k));
  vec3 f0=mix(vec3(.045),base,metal);
  #ifdef SKIN
    f0=vec3(.028);
  #endif
  vec3 F=f0+(1.-f0)*pow(1.-sat(dot(V,H)),5.);
  float micro=D*vis;
  #if defined(IVY) || defined(LEAF) || defined(FOLIAGE)
    micro*=.026;
  #endif
  #if defined(PAVING) || defined(WALL) || defined(EDGE) || defined(WOOD)
    micro=micro/(1.+micro*.56);
  #endif
  #ifdef IRON
    micro=micro/(1.+micro*.8);
  #endif
  #ifdef SKIN
    // Soften the transition at the nose and brow. Red light travels a
    // little farther into skin. Keep the specular lobe on the lit side.
    vec3 wrap=vec3(.31,.18,.12);
    vec3 diffuse=max(vec3(0.),dot(N,L)+wrap)/((1.+wrap)*(1.+wrap));
    return diffuse*(1.-F)*base/PI + nl*min(7.,micro)*F;
  #endif
  return nl*((1.-metal)*(1.-F)*base/PI + min(12.,micro)*F);
}

#ifdef SKIN
/* EYES */
#endif

void main(){
  vec3 view=cameraPosition-pos;
  float range=length(view);
  vec3 V=view/max(.00001,range);
  vec3 N=normalize(norm);
  if(dot(N,V)<0.) N=-N;
  vec2 uv=tc;
  float rough=.65,metal=0.,power=.0025;
  float ao=sat(texture2D(ambientMap,pos.xz/85.5).r);
  vec3 dye=tint;
  #ifdef SKIN
    // The cornea, eyebrows and both moving lids share this draw.
    float eye=step(1.5,tc.x)-step(3.5,tc.x);
    if(eye>.5) dye=eyePigment(dye);
    uv=skinUV(tc.x>3.5);
  #endif
  #ifdef WALL
    vec3 wallNormal=N;
    float lampEnergy=0.;
    bool front=abs(N.z)>.5;
    vec2 stonePoint=vec2(front?pos.x:pos.z,pos.y);
    float plane=floor(dot(abs(N.xz),pos.xz)/4.5+.03)+(front?0.:23.);
    uv=mat2(.921,.389,-.389,.921)*stonePoint*3.92+plane*.347;
    vec2 tangent=vec2(front?V.x:V.z,V.y)/max(.32,dot(V,N));
    float nearDetail=(1.-smoothstep(1.7,6.,range))*smoothstep(.28,.72,dot(N,V));
    uv=chiselled(uv,tangent,nearDetail);
    float stain=texture2D(albedo,stonePoint*vec2(.12,.29)+plane*.58).g;
    dye*=mix(vec3(.72,.83,.70),vec3(1.10,1.05,1.02),smoothstep(.31,.61,stain));
    dye*=mix(.62,.98,smoothstep(.0,3.65,pos.y));
    float corner=texture2D(ambientMap,(pos.xz+N.xz*.62)/85.5).r;
    ao=mix(.45,.89,smoothstep(0.,1.45,pos.y))*(.36+.75*corner);
    // The broad mip probes the open hemisphere in front of this face.
    // Opposite masonry cuts blue skylight at the foot of a narrow lane.
    float opening=textureLod(ambientMap,(pos.xz+N.xz*3.4)/85.5,6.2).r;
    float vault=mix(opening,1.,smoothstep(.25,3.8,pos.y));
    power=.00062;
  #endif
  #ifdef EDGE
    uv=abs(N.y)>.6?pos.xz:vec2(abs(N.z)>.5?pos.x:pos.z,pos.y);
    uv=uv*.405+.31;
    float foot=1.-smoothstep(.01,.29,pos.y);
    dye*=mix(vec3(.85),vec3(.72,.79,.69),foot);
    power=.012;
    ao=mix(.54,1.,smoothstep(0.,.57,pos.y));
  #endif
  #ifdef PAVING
    uv=mat2(.961,.277,-.277,.961)*pos.xz/4.6;
    // Small, long-wave variations in spacing keep the broken courses from
    // lining up periodically down an entire corridor.
    uv+=.039*sin(pos.zx*.53+pos.xz*vec2(.47,-.32));
    float vault=textureLod(ambientMap,pos.xz/85.5,6.35).r;
    power=.013;
    dye*=mix(vec3(.68,.765,.72),vec3(.94),smoothstep(.38,.91,ao));
  #endif
  #if defined(CLOTH) || defined(LEATHER) || defined(WOOD) || defined(IRON) || defined(BRASS)
    ao=.86;
  #endif
  #if defined(CLOTH) && !defined(BANNER)
    // Follow the length of both overlapping turns and their free tails.
    // Keep the warp in rest UVs so the weave moves with the flying ends.
    bool wool=tc.x>3.5 || freeFabric>.5;
    if(tc.x>3.5)uv=vec2((tc.x-4.)*2./3.,(tc.y-.064)*1.83+.08);
    else if(wool)uv=vec2(tc.x*.655,tc.y*1.66+.16);
  #endif
  vec4 texel=texture2D(albedo,uv);
  #ifdef FOLIAGE
    if(texel.a<.5)discard;
    // Deep creases at the root and a less occluded tip on each folded frond.
    texel.rgb/=max(texel.a,.72);
    if(tc.y<.5) {
      float leafValue=dot(texel.rgb,vec3(.24,.64,.12));
      texel.rgb=mix(texel.rgb,vec3(leafValue),.31)*vec3(.79,.72,.87);
    }
    ao=(.62+.38*ao)*mix(.79,1.,smoothstep(.008,.16,pos.y));
    rough=.79;
    power=.00022;
  #endif
  #ifdef IVY
    if(texel.a<.64)discard;
    texel.rgb=min(texel.rgb/max(texel.a,.82),vec3(.43,.6,.34));
    dye*=vec3(.86,1.,.93);
    ao=.76;
    rough=.96;
    power=.00036;
  #endif
  vec3 tex=texel.rgb;
  #ifdef WALL
    vec2 bevel;
    float openness;
    tex=dressedStone(stonePoint,plane,tangent,nearDetail,uv,tex,bevel,openness,rough);
    ao*=openness;
  #endif
  float h=dot(tex,vec3(.25,.6,.15));
  #if defined(EDGE) || defined(PAVING)
    float wet=texture2D(albedo,uv*.218+vec2(.39,.41)).g;
    float weathering=smoothstep(.2,.48,wet);
    tex*=.84+.36*weathering;
    rough=mix(.53,.92,weathering);
    #ifdef PAVING
      // Water collects in shallow depressions. The dry crowns of the
      // flagstones and moss-filled joints remain diffuse.
      float basin=textureLod(albedo,uv.yx*.63+.155,3.85).g;
      float level=wet*.48+basin*.52+(h-.3)*.24+.059*(ao-.85);
      // A shallow wet fringe around the pools stays dark and rough.
      // Use a low-pass height for the free surface. The unfiltered stone
      // grain can still break the reflection on exposed crowns.
      float bedrock=textureLod(albedo,uv,3.25).g;
      level+=.18*(bedrock-h)*(1.-smoothstep(7.,13.,range));
      float film=(1.-smoothstep(.255,.32,level))*smoothstep(.108,.226,h);
      float damp=1.-smoothstep(.303,.373,level);
      rough=mix(.77,.245,film);
      power*=1.-.85*film;
      tex*=mix(vec3(.98,.986,1.),vec3(.69,.745,.79),.56*film+.44*damp);
    #endif
    ao*=.56+.44*smoothstep(.07,.34,h);
  #endif
  #ifdef CLOTH
    // Preserve the weave in pale, saturated cloth instead of flattening
    // the brightest dyed channel against the albedo clamp.
    float nap=smoothstep(.12,.51,h);
    tex=vec3(.50+1.33*h);
    rough=mix(.94,.74,nap);
    power=.00072;
    #ifndef BANNER
      // Larger dye variations survive when the individual threads become
      // sub-pixel. Keep the variation fixed to the deforming cloth.
      float mottling=texture2D(albedo,uv/3.+.287).r;
      tex*=.83+.38*mottling;
      float pigment=dot(dye,vec3(.23,.67,.1));
      dye=mix(dye,vec3(pigment),.077);
      if(wool){
        float crease=smoothstep(.076,.38,h);
        tex*=.82+.31*crease;
        rough=.99-.044*crease;
        dye=mix(dye,vec3(pigment),.075);
        power=.00108;
      }
    #endif
    #if defined(VERTEXCOLOR) && defined(INSTANCESCOLOR)
      // Wraps tile three times around the neck. Two narrow courses of
      // diagonal stitching follow the rolled edges, fading at distance.
      if(tc.x>3.5){
        float selvedge=min(abs(tc.y-.176),abs(tc.y-.446));
        float pixel=fwidth(tc.y);
        float braid=1.-smoothstep(.002,.006+pixel,selvedge);
        float thread=.58+.42*sin((tc.y+tc.x)*2.*PI*53.);
        float stitched=braid*(1.-smoothstep(.005,.018,pixel));
        dye=mix(dye,vec3(.71,.43,.18),stitched*(.23+.48*thread));
      }else if(tc.x>1.5){
        // The texture rows run along the swept and split feather barbs.
        float line=(tc.y+.025*sq(tc.x-2.))*2.*PI*69.;
        tex*=1.+.23*sin(line)*(1.-smoothstep(1.,4.,fwidth(line)));
      }
    #endif
  #endif
  #ifdef CLOAK
    ao=.91;
    tex=mix(vec3(h),tex,.7)*1.36;
    rough=.95-.17*smoothstep(.1,.32,h);
    power=.0028;
  #endif
  #ifdef QUIVER
    ao=.86;
    tex*=1.19;
    power=.003;
    rough=mix(.66,.39,smoothstep(.16,.43,h));
  #endif
  #ifdef LEATHER
    float burnish=smoothstep(.14,.41,h);
    tex=vec3(.48+h*2.12)+vec3(.035,.012,-.017)*burnish;
    rough=mix(.69,.37,burnish);
    power=.00195;
    if(tc.x>1.5){
      // Rolled brass on the two lower lames. Work in metres along the
      // pressed leather so the linework follows the fluted geometry.
      float y=(tc.y-.13)/3.73-.09;
      float pixel=max(.0001,.5*fwidth(y));
      float roll=min(abs(y+.046)+.0017,abs(y+.016));
      float rim=1.-smoothstep(.0026,.0042+pixel,roll);
      float stamp=abs(fract(16.*tc.x)-.5);
      float score=abs(abs(y-.012)+.023*stamp-.0058);
      float incision=(1.-smoothstep(.0004,.0014+pixel,score))*(1.-smoothstep(.001,.004,pixel));
      tex*=1.-.19*incision;
      vec3 brass=mix(vec3(.53,.29,.11),vec3(.88,.61,.28),burnish);
      dye=mix(dye,brass,rim*.81);
      tex=mix(tex,vec3(.96),rim*.57);
      rough=mix(rough,.39-.14*burnish,rim);
      metal=.78*rim;
      power*=1.-.71*rim;
    }
  #endif
  #ifdef SKIN
    ao=mix(.86,.74,eye);
    dye=mix(dye,vec3(dot(dye,vec3(.41,.46,.13))),.19*(1.-eye));
    tex=mix(complexion(texel.rgb),vec3(1.),eye);
    rough=mix(.6,.29,eye);
    power=.00017*(1.-eye);
  #endif
  #ifdef WOOD
    vec4 timber=varnishedYew(albedo,uv);
    tex=timber.rgb;
    rough=timber.w;
    power=.00026;
  #endif
  #ifdef LEAF
    tex=vec3(.42+h*1.32);
    rough=.94;
  #endif
  #if defined(IRON) || defined(BRASS)
    // Longitudinal polishing leaves fine streaks in the conductors. Let
    // highlights break up across scuffed areas without dimming the edges.
    float polish=texture2D(albedo,uv*vec2(3.17,.12)+.21).r;
    float worn=smoothstep(.17,.43,.63*h+.37*polish);
    tex=vec3(.73+.71*h+.23*polish);
    rough=.37-.16*worn;
    power=.00026;
    metal=.89;
    // The bell, copper roof panels and armillary weather above the parapet.
    // Project streaks in world space so adjacent tiers share the same runoff.
    bool exposed=actorCut.x<.5 && pos.y>3.81;
    if(exposed){
      vec2 drain=vec2(dot(pos.xz,vec2(1.2,.93)),pos.y*.31);
      float stain=textureLod(albedo,drain,2.9).g;
      float aged=1.-smoothstep(.14,.34,stain*.74+.26*h);
      tex*=mix(vec3(1.04),vec3(.68,.72,.71),aged);
      rough=.245+aged*.28;
      metal=.88-.36*aged;
      ao=.67;
      #ifdef IRON
        if(dye.g>1.6*dye.r) {
          float joint=abs(fract(uv.x*10.+.5)-.5);
          float seam=1.-smoothstep(.009,.034+fwidth(uv.x)*8.,joint);
          tex*=1.-.29*seam;
          rough+=.06*seam;
        }
      #endif
    }
  #endif
  vec3 base=pow(clamp(dye*tex,0.,1.),vec3(2.2));
  float sun=shadow(N);
  N=relief(N,uv,power*(1.-smoothstep(5.,16.,range)));
  #ifdef WALL
    N=normalize(N-(front?vec3(bevel,0.):vec3(0.,bevel.y,bevel.x)));
    sun*=openness*jointTransmission(dot(wallNormal,moon),openness,.003);
  #endif
  float up=N.y*.5+.5;
  vec3 sky=mix(vec3(.135,.164,.224),vec3(.365,.57,.92),up);
  #if defined(WALL) || defined(PAVING)
    // In shadow, a little warm diffuse return survives even when most
    // of the sky is hidden. Keep direct moon and local lights independent.
    sky*=mix(vec3(.81,.73,.63),vec3(1.14,1.16,1.18),vault);
  #endif
  #if defined(CLOTH) || defined(CLOAK) || defined(LEATHER) || defined(QUIVER) || defined(BRASS) || defined(IRON) || defined(SKIN) || defined(WOOD)
    // Read the same low-frequency visibility as the first-person rig.
    // Near a corner the two shoulders receive different sky fill.
    if(actorCut.x>.5){
      float aperture=textureLod(ambientMap,(pos.xz+N.xz*1.32)/85.5,5.4).r;
      sky*=mix(vec3(.65,.6,.53),vec3(1.12,1.15,1.23),aperture);
      // Cool diffuse return from the wet paving falls off up the boots.
      sky+=vec3(.047,.086,.15)*(1.-up)*(1.-smoothstep(.06,1.,pos.y))*ao;
    }
  #endif
  vec3 color=sky*base*ao*(1.-.71*metal);
  #ifdef FOLIAGE
    // Warm interreflection between neighbouring leaflets is strongest
    // near the ground, where their orientation hides direct moonlight.
    color+=base*vec3(.26,.225,.143)*ao*(1.-.65*smoothstep(.18,.77,pos.y));
  #endif
  #if defined(IVY) || defined(LEAF) || defined(FOLIAGE)
    color+=vec3(.15,.42,.09)*base*sun*max(0.,dot(-N,moon));
  #endif
  color+=sun*vec3(1.55,2.01,2.73)*brdf(moon,V,N,base,rough,metal);
  vec3 R=reflect(-V,N);
  float grazing=pow(1.-sat(dot(N,V)),4.);
  vec3 env=mix(vec3(.02,.035,.06),vec3(.18,.36,.58),smoothstep(.09,.83,R.y));
  #if defined(IRON) || defined(BRASS)
    if(exposed){
      // These fittings see the horizon above the wall and muted reflected
      // stone below it. Preserve the dark recess under the bronze bell.
      float skyline=smoothstep(-.14,.14,R.y);
      vec3 cloud=mix(vec3(.23,.36,.56),vec3(.061,.1,.19),smoothstep(.04,.88,R.y));
      vec3 reflected=skyReflection(R,1.7+rough*6.,cloud);
      env=mix(vec3(.095,.046,.021),reflected*2.3,skyline);
      env+=vec3(.6,.78,1.)*exp2(-32.*(1.-dot(R,moon)))*sun;
      // Warm indirect light from the courtyard catches the curved lower
      // lip of the bell and the sides of the polished astronomical rings.
      float rim=exp2(-12.*sq(R.y+.31));
      color+=base*vec3(.38,.18,.068)*rim*(.26+metal*.74);
    }else{
      // Steel and brass carried through the maze reflect a bright, narrow
      // opening between dark walls and a muted stone floor below them.
      vec3 vault=skyReflection(R,2.3+rough*5.,vec3(.11,.25,.46));
      env=mix(vec3(.054,.072,.106),2.2*vault,smoothstep(.18,.63,R.y));
      env+=vec3(.91,1.04,1.24)*exp2(-54.*(1.-dot(R,moon)))*sun;
      env+=vec3(.24,.109,.04)*exp2(-24.*sq(R.y+.34));
    }
  #endif
  color+=env*(grazing*.7+metal*base+.026)*sq(1.-rough)*ao;
  #if defined(CLOTH) || defined(CLOAK)
    vec3 fuzz=mix(vec3(.135,.239,.399),sqrt(base)*sky,.34);
    color+=fuzz*grazing*(.25+.75*sun)*(.27+up*.73);
    // At a low lunar angle light skims fibres on the far shoulder and
    // scarf. Keep the sheen along the lit fold, off the entire contour.
    float grazingLight=sat(.43+.57*dot(N,moon));
    float back=sq(sat(dot(-V,moon)));
    color+=sun*sky*(.065+.57*sqrt(base))*grazingLight*back*sq(1.-sat(dot(N,V)));
  #endif
  #if defined(LEATHER) || defined(QUIVER)
    // Broad reflection of the opening between walls, strongest on the
    // burnished rise of a strap. Leave the darker folds matte.
    float lobe=smoothstep(.04,.81,R.y)*(1.-metal)*ao;
    color+=sky*lobe*(.032+.16*grazing)*sq(1.-rough);
  #endif
  #if defined(CLOTH) || defined(LEATHER) || defined(BRASS) || defined(WOOD) || defined(CLOAK) || defined(QUIVER) || defined(SKIN)
    // Soft cool bounce from the open sky and reflected amber from the courtyard.
    float bounce=(.49+.36*sun)*(1.-.55*metal);
    color+=bounce*base*(vec3(.36,.43,.55)*up + vec3(.18,.12,.08)*(1.-up));
    color+=.29*vec3(.69,.85,1.)*brdf(normalize(vec3(-.3,.72,-.53)),V,N,base,rough,metal);
  #endif
  #ifdef PAVING
    vec3 filmNormal=normalize(mix(vec3(0.,1.,0.),N,.56-.35*film));
    vec3 filmRay=reflect(-V,filmNormal);
    float water=film*(1.-smoothstep(11.,18.,range));
    float fresnel=.024+.976*pow(1.-sat(dot(V,filmNormal)),5.);
    if(water>.018){
      vec3 reflected=reflection(filmRay,1.9+3.5*(1.-film));
      color=mix(color,reflected,water*ao*fresnel);
    }
    color+=vec3(.12,.26,.39)*grazing*ao*(1.-rough)*(.21+.46*sun);
  #endif
  for(int i=0;i<13;++i){
    vec3 delta=emitters[i].xyz-pos;
    float d2=dot(delta,delta);
    float window=sat(1.-d2*emitters[i].w);
    if(emitters[i].w>0. && window>.001){
      #ifdef WALL
        if(dot(wallNormal,delta)<=0.)continue;
      #endif
      vec3 L=delta*inversesqrt(max(d2,.001));
      vec3 irradiance=radiance[i]*(window*window/(.44+d2));
      #ifdef WALL
        irradiance*=jointTransmission(dot(wallNormal,L),openness,.04);
        if(i<lampCount && d2<3.61){
          vec3 displacement=emitters[i].xyz-fixtureLight.xyz;
          if(dot(displacement,displacement)<.00001)lampEnergy=radiance[i].r;
          float anchor=mountingShadow(delta,wallNormal);
          irradiance*=1.-anchor;
          color*=1.-.43*anchor*sat(radiance[i].r*.1);
        }
      #endif
      if(pos.y<3.8)irradiance*=throughMaze(delta);
      #if defined(PAVING) || defined(WALL)
        if(range<14.) irradiance*=transmissionToLamp(delta);
      #endif
      #ifdef PAVING
        // An extended source narrows with distance in the water, but its
        // radiance does not fall off as quickly as the diffuse light pool.
        vec3 offset=filmRay-L;
        float miss=dot(offset.xz,offset.xz)+.24*offset.y*offset.y;
        float streak=exp2(-miss*(58.+film*min(13.*d2,210.)));
        float glint=(.25+.97*fresnel)*(.67+.43*d2)*streak;
        color+=irradiance*water*glint;
      #endif
      color+=irradiance*(brdf(L,V,N,base,rough,metal)+.019*base);
      #ifdef WALL
        // Diffuse warm bounce from the paving below each wall sconce.
        float beneath=smoothstep(.24,1.25,delta.y)*(1.-smoothstep(.1,2.3,length(delta.xz)));
        color+=irradiance*base*.102*beneath;
      #endif
    }
  }
  #ifdef WALL
    // The local pool on a mounted lamp's own stones survives beyond the
    // five mobile light slots. Add only the missing part of that source.
    if(fixtureLight.w>.5){
      vec3 delta=fixtureLight.xyz-pos;
      float d2=dot(delta,delta);
      float falloff=sat(1.-(dot(delta.xz,delta.xz)-sq(mount.w))*.91-.42*sq(delta.y));
      if(falloff>0.){
        float pulse=1.+.045*sin(seconds*11.+fixtureLight.z)+.025*cos(seconds*17.+fixtureLight.x);
        float excess=max(0.,pulse-.1*lampEnergy);
        float anchor=mountingShadow(delta,wallNormal);
        vec3 L=delta*inversesqrt(max(.001,d2));
        vec3 scatter=brdf(L,V,N,base,rough,metal)+.032*base;
        scatter*=jointTransmission(dot(wallNormal,L),openness,.04);
        color*=1.-.43*anchor*excess;
        color+=vec3(10.,3.32,.66)*scatter*excess*(1.-anchor)*sq(falloff)/(.44+d2);
      }
    }
  #endif
  #ifdef CLOAK
    color*=clothContact();
  #endif
  #ifdef SKIN
    color*=hoodAperture()*vec3(.94,1.,1.054);
  #endif
  // Filmic shoulder preserves the warm highlight rolloff and cold shadow colour.
  color*=1.23;
  color=clamp((color*(2.51*color+.03))/(color*(2.43*color+.59)+.14),0.,1.);
  color=pow(color,vec3(.454545));
  float jitter=hash(gl_FragCoord.xy)-.5;
  float low=exp2(-.91*max(pos.y,0.));
  float air=1.-exp(-.00123*range*range*(.78+.51*low));
  float shafts=.5;
  // As the visible ray outgrows the shadow frustum, its unresolved length
  // dominates. Avoid projecting the nearby sample pattern onto distant fog.
  float resolved=smoothstep(3.,8.,range)*(1.-smoothstep(10.,32.,range));
  if(resolved>.001)shafts=mix(.5,moonThroughAir(V,range,jitter),resolved*.84);
  float silver=pow(max(0.,dot(-V,moon)),9.);
  vec3 mist=haze*(.83+.32*shafts+.11*low);
  mist+=vec3(.14,.164,.19)*silver*(.31+.69*shafts);
  color=mix(color,mist,air);
  color+=jitter*.006;
  float coverage=1.;
  if(actorCut.x>.5) {
    bool localRig=actorCut.x>1.9;
    #ifdef SIGHT_COVERAGE
      // Keep the outer silhouette of a nearby pursuer. The angular feather
      // is identical for front and back faces at a given pixel, so their
      // opaque depth samples overlap rather than adding multiple ghosts.
      if(foreground>.001) {
        float cosine=dot(-V,focusAxis);
        // Favour the upright target, not the local shoulder on its left.
        // Measure the horizontal term in camera space, independent of yaw.
        vec2 right=normalize(vec2(focusAxis.z,-focusAxis.x));
        float radius2=max(0.,1.-cosine*cosine)+.91*sq(dot(V.xz,right));
        float feather=1.-smoothstep(.004,.059,radius2);
        coverage=1.-.75*foreground*feather;
      }
    #endif
    if(actorCut.x>1.001 && sightWindow.w>0.){
      // Only the local rig and eligible rear silhouettes can yield. The
      // runner's smaller opening preserves the surrounding threat cue.
      float depth=dot(-V,sightWindow.xyz);
      vec3 offset=sightWindow.xyz+V*depth;
      float d2=dot(offset,offset);
      float limit2=sightWindow.w*sq(actorCut.x-1.);
      #ifndef SIGHT_COVERAGE
        // No screen-door pattern on a single-sample framebuffer. Extend
        // only over an inset capsule on the visible target, at most 3.3
        // degrees from aim. Every original wall and forward draw remains.
        float openAmount=(actorCut.x-1.)/.6;
        float extent=sightBody.w*openAmount;
        if(!localRig && extent>.001 && depth>range+.04 &&
            d2<dot(sightWindow.xyz,sightWindow.xyz)*sq(.057*openAmount)){
          float at=-dot(V.xz,sightBody.xz)/max(.001,dot(V.xz,V.xz));
          vec3 delta=sightBody.xyz+at*V;
          delta.y-=clamp(delta.y,-.23*extent,.23*extent);
          if(at>range+.04 && dot(delta,delta)<sq(.166*extent))discard;
        }
      #endif
      if(depth>range+.04 && d2<limit2){
        #ifdef SIGHT_COVERAGE
          // The centre remains clear. Let the underlying actor show through
          // progressively at the edge, with no spatial or temporal dithering.
          if(localRig) discard;
          coverage*=smoothstep(.10,1.,d2/limit2);
        #else
          discard;
        #endif
      }
    }
    // Do not carve a second, much larger aperture into a crossing
    // opponent as the narrow sight window opens or closes. A thin flying
    // ribbon can brush the eye without its owner's body touching it.
    bool bodyCut=localRig || sightWindow.w<=0.;
    #ifdef CLOTH
      if(freeFabric>.5 && !localRig) bodyCut=false;
    #endif
    if(range<.85 && bodyCut){
      // A continuous near clip keeps an archer brushing the lens out of
      // the centre without stippling the visible edges of their clothing.
      float clearance=.26+.29*smoothstep(.65,1.,dot(-V,focusAxis));
      if(range<clearance) discard;
    }
    if(actorCut.y>-.9){
      vec2 tile=floor(vec2(pos.x+pos.z*.63,pos.y-pos.z*.75)*126.);
      float edge=pos.y-actorCut.y+.08*(hash(tile)-.5)+.035*sin(43.*pos.x+pos.z*13.);
      if(edge<0.) discard;
      color+=vec3(1.,.62,.126)*(1.-smoothstep(.0,.057,edge))*(.55+.45*hash(tile.yx));
    }
  }
  gl_FragColor=vec4(color,coverage);
}
