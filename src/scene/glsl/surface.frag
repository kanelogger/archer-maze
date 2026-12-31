precision highp float;
#ifndef QUALITY
#define QUALITY 2
#endif
varying vec3 pos, norm, tint, shadowPoint;
varying vec2 tc;
varying vec2 actorCut;
uniform vec3 cameraPosition, moon, haze;
#ifdef PLANAR
uniform float poolPass;
#endif

// The mirror changes the view matrix. Babylon still binds the physical
// camera to custom materials, so light and corneal highlights need its
// virtual position on the other side of the water.
vec3 shadingEye() {
  #ifdef PLANAR
    return cameraPosition*vec3(1.,1.-2.*poolPass,1.);
  #else
    return cameraPosition;
  #endif
}
uniform vec3 rightAxis, upAxis;
uniform vec4 emitters[13];
uniform vec3 radiance[13];
uniform vec4 figures[8];
uniform float elevation[8];
uniform vec4 sightWindow;
#ifdef SIGHT_COVERAGE
varying float foreground;
#else
uniform vec4 sightBody;
#endif
#ifdef CLOTH
uniform float freeFabric;
#ifdef BANNER
uniform sampler2D tornLinen;
varying vec2 clothUV;
#endif
#endif
uniform vec3 focusAxis;
uniform sampler2D albedo, moonDepth, ambientMap;
uniform sampler2D lightField;
#ifdef EDGE
uniform sampler2D chiselFace, chiselBump;
#endif
#ifdef CLOAK
uniform sampler2D loom;
#endif
uniform vec4 crest;
uniform vec2 exposureGain;
uniform vec4 weather; // water level, current rain, moon transmittance, lightning
#ifdef BRASS
varying float struckBronze;
#endif
#ifdef WOOD
varying vec4 timber;
uniform sampler2D treeBark, oakColor, oakShape;
#endif
#ifdef DOOR
uniform sampler2D doorDetail;
#endif
#if defined(IRON) || defined(BRASS)
varying vec4 forge;
#endif
uniform float seconds;
uniform float shadowMapSize;
/* VEIL */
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

/* LAMPS */
// Soft contact shadows for local, moving light. Integrate only along the actual
// fragment-to-light segment. A character behind the emitter casts no shadow.
float transmissionToLamp(vec3 ray){
  float visibility=1.;
  float invLength=1./max(dot(ray.xz,ray.xz),.0001);
  #ifdef ARTICULATED
    // Fixed palette indices keep the high-detail skeleton out of the
    // slow dynamically indexed uniform path on tile-based GPUs.
    if(lightBones[2].w>.0)visibility*=poseShadow(0,ray);
    if(lightBones[17].w>.0)visibility*=poseShadow(15,ray);
    if(lightBones[32].w>.0)visibility*=poseShadow(30,ray);
  #endif
  for(int j=0;j<8;++j){
    #ifdef ARTICULATED
      if(lightBase[j]>=0.)continue;
    #endif
    vec2 rel=figures[j].xz-pos.xz;
    float t=dot(rel,ray.xz)*invLength;
    float s=figures[j].y;
    if(s>0. && t>0. && t<1.){
      float y=(pos.y+t*ray.y-elevation[j])/s;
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
  #if QUALITY >= 2
    const int mazeTaps=6;
  #elif QUALITY >= 1
    const int mazeTaps=4;
  #else
    const int mazeTaps=3;
  #endif
  for(int k=1;k<mazeTaps;k++){
    vec2 uv=(pos.xz+ray.xz*(float(k)/float(mazeTaps)))/85.5;
    float clearance=textureLod(ambientMap,uv,0.).r;
    transmission=min(transmission,smoothstep(.085,.24,clearance));
  }
  return transmission;
}

#if defined(PAVING) || defined(IRON) || defined(BRASS) || defined(DOOR)
/* REFLECTION */
#endif

#if defined(WALL) || defined(PAVING)
/* QUARRY */
#endif

#ifdef PAVING
uniform int lampCount;
/* WATER */
/* SETTS */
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
    vec3 hip=vec3(delta.x/s,neck.y*.58+.42*elevation[i]/s,delta.y/s);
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
    vec3 cloth=mix(vec3(.023,.013,.009),vec3(.011,.02,.043),smoothstep(.15,.72,(t*ray.y-elevation[i])/s));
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
  #if QUALITY >= 2
    const int reflectionSteps=6;
  #elif QUALITY >= 1
    const int reflectionSteps=4;
  #else
    const int reflectionSteps=2;
  #endif
  for(int j=0;j<reflectionSteps;j++){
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
      float plane=floor((alongX?q.x:q.z)/4.5+.03)+(alongX?23.:0.);
      vec2 face=vec2(alongX?q.z:q.x,height),uvScale;
      vec2 wallUv=surveyUV(face,plane,uvScale);
      vec3 stone=textureLod(surveyColor,wallUv,blur+1.5).rgb*dryStone;
      vec3 returnLight=textureLod(lightField,(q.xz-.44*dir.xz)/85.5,0.).rgb;
      vec3 wallLight=vec3(.28,.42,.65)*(.45+.12*height)*(.68+.32*weather.z);
      wallLight+=vec3(1.33,.49,.116)*returnLight.b;
      wallLight+=vec3(.32,.4,.52)*weather.w*returnLight.r;
      stone=stone*stone*wallLight;
      return reflectedCloth(dir,mix(stone,air,smoothstep(5.,17.,dist)),dist);
    }
  }
  float veil=(1.-moonAt(pos))*exp2(-29.*(1.-dot(dir,moon)));
  vec3 reflected=skyReflection(dir,blur,air)*(.54+.46*weather.z)*(1.-.76*veil);
  reflected+=vec3(.29,.43,.59)*weather.w*smoothstep(.03,.44,dir.y);
  return reflectedCloth(dir,reflected,17.);
}
#ifdef PLANAR
/* POOL */
#endif
#endif

/* ASHLAR */
/* YEW */

vec2 shadowTap(vec2 origin,vec2 cell,vec2 grad,mat2 kernel,float width,float bias,float pz,vec2 d){
  vec2 tap=origin+floor(kernel*d*width*.68+.5);
  vec2 stored=texture2D(moonDepth,tap/shadowMapSize).rg;
  vec2 delta=tap-cell;
  float dist=104.*(pz-stored.r-stored.g/255.)+dot(grad,delta);
  float weight=exp2(-1.51*dot(delta,delta)/(width*width));
  return vec2(weight*(1.-smoothstep(bias*.53,bias*1.37,dist)),weight);
}

float shadow(vec3 n) {
  #ifdef PLANAR
    if(poolPass>.5){
      vec3 q=shadowPoint*.5+.5;
      vec2 blocker=textureLod(moonDepth,clamp(q.xy,.001,.999),0.).rg;
      float lit=1.-smoothstep(.016,.091,104.*(q.z-blocker.x-blocker.y/255.));
      return mix(lit,.58,smoothstep(.4,.5,max(abs(q.x-.5),abs(q.y-.5))));
    }
  #endif
  #ifdef WALL
    // Test the solid plane before perturbing its normal. A bevel on the
    // far side cannot see the moon, even outside the local shadow map.
    if(dot(n,moon)<=0.)return 0.;
  #endif
  vec3 p=shadowPoint*.5+.5;
  float edge=max(abs(shadowPoint.x),abs(shadowPoint.y));
  if(edge>=1.)return .58;
  float cosTheta=dot(moon,n);
  vec2 cell=p.xy*shadowMapSize;
  vec2 origin=floor(cell)+.5;
  vec2 grad=vec2(0.);
  float width=1.31;
  float bias=.029;
  mat2 kernel=mat2(1.);
  #if defined(PAVING) || defined(WALL)
    // Depth slope at a single shadow texel. Offset each tap along the
    // receiver plane so a wide penumbra won't detach feet from the floor.
    if(abs(cosTheta)>.09)
      grad=vec2(dot(n,rightAxis),dot(n,upAxis))*(34./shadowMapSize)/cosTheta;
    // Search a wider disk on tall facades. With a near-only blocker search
    // the filter collapsed exactly at a distant wall's silhouette, making
    // one side of the shadow noticeably harder than the other.
    float separation=0., blockers=0.;
    #ifdef WALL
      #if QUALITY >= 2
        const int probes=8;
      #else
        const int probes=4;
      #endif
    #else
      #if QUALITY >= 1
        const int probes=4;
      #else
        const int probes=2;
      #endif
    #endif
    for(int i=0;i<probes;i++){
      vec2 offset=vec2(i<2?-4.:4.,(i==0||i==2)?-4.:4.);
      if(i>=4)offset=vec2(i==4?-13.:(i==5?13.:0.),i==6?-13.:(i==7?13.:0.));
      #if QUALITY >= 3
        offset*=shadowMapSize/1536.;
      #endif
      vec2 tap=origin+offset;
      vec2 sampleDepth=texture2D(moonDepth,tap/shadowMapSize).rg;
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
  vec2 s;
  #if QUALITY >= 3
    // Preserve the world-space penumbra of distant obstructions and let
    // near contacts benefit from the higher-resolution blocker map.
    width=1.4+(width-1.31)*(shadowMapSize/1536.);
    bias*=.773;
  #endif
  #if QUALITY >= 2
    for(int i=-2;i<=2;++i){
      for(int j=-2;j<=2;++j){
        s=shadowTap(origin,cell,grad,kernel,width,bias,p.z,vec2(float(i),float(j)));
        lit+=s.x; weights+=s.y;
      }
    }
  #elif QUALITY >= 1
    for(int i=-1;i<=1;++i){
      for(int j=-1;j<=1;++j){
        s=shadowTap(origin,cell,grad,kernel,width,bias,p.z,vec2(float(i),float(j)));
        lit+=s.x; weights+=s.y;
      }
    }
  #else
    for(int i=-1;i<=1;i+=2){
      for(int j=-1;j<=1;j+=2){
        s=shadowTap(origin,cell,grad,kernel,width,bias,p.z,vec2(float(i),float(j)));
        lit+=s.x; weights+=s.y;
      }
    }
  #endif
  return mix(lit/weights,.58,smoothstep(.82,1.,edge));
}

// Integrate the first metres of air between the eye and the visible surface.
// The same moon map that lights the ground cuts shafts through the openings.
// Beyond its stabilized footprint converge to the sky's average visibility.
float moonThroughAir(vec3 viewDir,float range,float jitter){
  vec3 along=vec3(dot(viewDir,rightAxis),dot(viewDir,upAxis),-dot(viewDir,moon))/vec3(34.,34.,104.);
  vec3 eye=.5*(shadowPoint+1.)+along*range;
  #if QUALITY >= 2
    const int airTaps=5;
  #elif QUALITY >= 1
    const int airTaps=3;
  #else
    const int airTaps=2;
  #endif
  float stride=min(17.,range)/float(airTaps);
  vec3 stepRay=along*stride;
  vec3 p=eye-stepRay*(.5+.39*jitter);
  float light=0.;
  for(int i=0;i<airTaps;i++){
    vec2 sampleDepth=textureLod(moonDepth,clamp(p.xy,.001,.999),0.).rg;
    float distanceToLight=104.*(sampleDepth.r+sampleDepth.g/255.-p.z);
    float edge=max(abs(p.x-.5),abs(p.y-.5));
    float visible=smoothstep(-.075,.08,distanceToLight);
    light+=mix(visible,.58,smoothstep(.4,.49,edge));
    p-=stepRay;
  }
  return light/float(airTaps);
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
  #if QUALITY >= 1
    vec2 grad=vec2(texture2D(albedo,uv+stepX).g-texture2D(albedo,uv-stepX).g,
                   texture2D(albedo,uv+stepY).g-texture2D(albedo,uv-stepY).g)/.0031;
  #else
    float center=texture2D(albedo,uv).g;
    vec2 grad=vec2(texture2D(albedo,uv+stepX).g-center,
                   texture2D(albedo,uv+stepY).g-center)/.00155;
  #endif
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
  #if defined(IRON) || defined(BRASS)
    micro=micro/(1.+micro*.8);
  #endif
  #ifdef SKIN
    // Soften the transition at the nose and brow. Red light travels a
    // little farther into skin. Keep the specular lobe on the lit side.
    vec3 wrap=vec3(.31,.18,.12);
    vec3 diffuse=max(vec3(0.),dot(N,L)+wrap)/((1.+wrap)*(1.+wrap));
    return diffuse*(1.-F)*base/PI + nl*min(7.,micro)*F;
  #endif
  #if defined(CLOTH) || defined(CLOAK)
    // Rough yarns mask one another. Keep the broad diffuse lobe and
    // the soft, grazing return of short fibres as separate terms.
    float r2=sq(rough);
    float retro=max(0.,dot(L,V)-nl*nv)/max(.16,max(nl,nv));
    float dyeReturn=1.-.31*r2/(r2+.33)+.41*r2*retro/(r2+.09);
    float inv=1./max(.37,rough);
    float lint=(2.+inv)*pow(max(.002,1.-nh*nh),.5*inv)/(2.*PI);
    float masking=.25/max(.12,nl+nv-nl*nv);
    vec3 sheen=.21*sqrt(base)*lint*masking;
    return nl*((1.-F)*base*dyeReturn/PI+.28*min(2.,micro)*F+sheen);
  #endif
  return nl*((1.-metal)*(1.-F)*base/PI + min(12.,micro)*F);
}

#ifdef SKIN
/* EYES */
#endif

#if defined(DOOR) || defined(WOOD) || defined(BRASS) || defined(IRON) || defined(EDGE)
vec3 normalChart(vec3 n,vec2 uv,vec2 micro){
  vec3 dp1=dFdx(pos),dp2=dFdy(pos);
  vec2 duv1=dFdx(uv),duv2=dFdy(uv);
  float signUV=sign(duv1.x*duv2.y-duv1.y*duv2.x);
  vec3 U=(dp1*duv2.y-dp2*duv1.y)*signUV;
  vec3 W=(dp2*duv1.x-dp1*duv2.x)*signUV;
  U-=n*dot(U,n);
  W-=n*dot(W,n);
  U*=inversesqrt(max(1.e-22,dot(U,U)));
  W*=inversesqrt(max(1.e-22,dot(W,W)));
  return normalize(n*sqrt(max(.06,1.-dot(micro,micro)))+U*micro.x+W*micro.y);
}
#endif
// Static materials never carry actor slots. Keep discard out of wall and
// paving shaders, even when rendering the mirror.
#if !defined(WALL) && !defined(PAVING) && !defined(EDGE) && !defined(LEAF) && !defined(BANNER) && !defined(IVY) && !defined(FOLIAGE) && !defined(DOOR)
#define RIG_MATERIAL
vec3 dissolveLight() {
  if(actorCut.y<=-.9)return vec3(0.);
  vec2 tile=floor(vec2(pos.x+pos.z*.63,pos.y-pos.z*.75)*126.);
  float edge=pos.y-actorCut.y+.08*(hash(tile)-.5)+.035*sin(43.*pos.x+pos.z*13.);
  if(edge<0.)discard;
  return vec3(1.,.62,.126)*(1.-smoothstep(.0,.057,edge))*(.55+.45*hash(tile.yx));
}
#endif

void main(){
  #ifdef BANNER
    float tear=texture2D(tornLinen,clothUV).r;
    if(tear>.526)discard;
  #endif
  vec3 view=shadingEye()-pos;
  float range=length(view);
  vec3 V=view/max(.00001,range);
  vec3 N=normalize(norm);
  if(dot(N,V)<0.) N=-N;
  // Read just in front of a vertical surface, away from the zero-flux
  // texels in solid cells. The static field never encodes dynamic actors.
  vec2 probe=pos.xz;
  #if defined(WALL) || defined(EDGE) || defined(IVY) || defined(DOOR)
    probe+=N.xz*.43;
  #endif
  vec4 field=texture2D(lightField,probe/85.5);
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
    // A jump exposes the upper bed of every parapet. Give it its own
    // two-dimensional chart instead of stretching one horizontal scanline.
    bool coping=abs(N.y)>.5;
    vec2 stonePoint=coping?pos.xz:vec2(front?pos.x:pos.z,pos.y);
    float plane=floor(dot(abs(N.xz),pos.xz)/4.5+.03)+(front?0.:23.);
    uv=mat2(.921,.389,-.389,.921)*stonePoint*3.92+plane*.347;
    vec2 tangent=(coping?V.xz:vec2(front?V.x:V.z,V.y))/max(.185,dot(V,N));
    float nearDetail=(1.-smoothstep(4.,11.,range))*smoothstep(.083,.43,dot(N,V));
    float stain=texture2D(albedo,stonePoint*vec2(.12,.29)+plane*.58).g;
    dye*=mix(vec3(.72,.83,.70),vec3(1.10,1.05,1.02),smoothstep(.31,.61,stain));
    dye*=mix(.62,.98,smoothstep(.0,3.65,pos.y));
    float corner=texture2D(ambientMap,(pos.xz+N.xz*.62)/85.5).r;
    ao=mix(.45,.89,smoothstep(0.,1.45,pos.y))*(.36+.75*corner);
    // The broad mip probes the open hemisphere in front of this face.
    // Opposite masonry cuts blue skylight at the foot of a narrow lane.
    float opening=textureLod(ambientMap,(pos.xz+N.xz*3.4)/85.5,6.2).r;
    float vault=mix(opening,1.,smoothstep(.25,3.8,pos.y));
    if(coping){
      ao=.87;
      dye*=vec3(.84,.89,.79);
    }
    power=.00027;
  #endif
  #ifdef EDGE
    // Keep the same mineral grain on both faces, folding the cut only
    // on a facet where its two-dimensional area would nearly vanish.
    vec3 rockPoint=pos;
    if(abs(dot(N,vec3(1.,-1.,1.)))<.33){
      if(abs(N.x)>.55)rockPoint.x=-rockPoint.x;
      else if(abs(N.z)>.55)rockPoint.z=-rockPoint.z;
      else rockPoint.y=-rockPoint.y;
    }
    uv=vec2(.8660254*(rockPoint.x-rockPoint.z),rockPoint.y+.5*(rockPoint.x+rockPoint.z))*.87+.34;
    float foot=1.-smoothstep(.01,.29,pos.y);
    dye*=mix(vec3(.613,.646,.694),vec3(.53,.67,.563),foot);
    power=.0024;
    ao=mix(.54,1.,smoothstep(0.,.57,pos.y));
  #endif
  #ifdef PAVING
    float pool=waterDepth(field.a);
    uv=streetChart(pos.xz);
    vec2 gx=dFdx(uv),gy=dFdy(uv);
    uv=stoneReach(uv,gx,gy,V,range,pool);
    vec4 cobble=textureGrad(settRelief,uv,gx,gy);
    float height=sat(cobble.a*1.25-.25);
    float vault=textureLod(ambientMap,pos.xz/85.5,6.35).r;
    dye*=mix(vec3(.45,.51,.52),vec3(.646,.67,.736),smoothstep(.32,.91,ao));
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
  #ifdef PAVING
    vec4 texel=textureGrad(albedo,uv,gx,gy);
  #else
    vec4 texel=texture2D(albedo,uv);
  #endif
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
    // The upper half of the atlas holds both autumn species. Cool,
    // shaded leaves retain less of the vivid colour seen in transmission.
    bool canopy=pos.y>3.7 && tc.y>.5;
    if(canopy){
      vec3 neutral=vec3(dot(texel.rgb,vec3(.28,.61,.11)));
      texel.rgb=mix(texel.rgb,neutral,.17)*vec3(1.057,1.076,1.09);
      dye=mix(dye,vec3(dot(dye,vec3(.31,.58,.11))),.13);
      rough=.73-.21*weather.x;
      ao=.66+.17*sat(.5+.5*N.y);
    }
  #endif
  #ifdef IVY
    // The atlas has a pale matte between stems. Reject the background
    // and remove its contribution at cut edges
    // before shading, so bright gaps do not turn solid green.
    float closeVine=1.-smoothstep(.61,2.2,range);
    float matte=smoothstep(.57,.79,min(texel.r,texel.g))*(1.-smoothstep(.02,.14,abs(texel.g-texel.r)));
    if(texel.a-.66*matte<.61+.123*closeVine)discard;
    vec3 pulp=max(vec3(.037),texel.rgb-(1.-texel.a)*vec3(.72,.76,.66))/max(texel.a,.74);
    float lamina=dot(pulp,vec3(.26,.62,.12));
    texel.rgb=mix(vec3(lamina),pulp,.62)*vec3(1.,.86,1.06)+vec3(.039,.044,.053);
    dye*=vec3(.94,.96,1.08);
    ao=.67+.22*smoothstep(.052,.38,lamina);
    rough=.71-.24*weather.x-.08*smoothstep(.14,.56,lamina);
    power=.00045+.00041*closeVine;
  #endif
  vec3 tex=texel.rgb;
  #ifdef WALL
    vec2 bevel;
    float openness;
    tex=photographed(stonePoint,plane,tangent,nearDetail,tex,bevel,openness,rough);
    ao*=openness;
    wallAccretion(tex,rough,ao);
  #endif
  float h=dot(tex,vec3(.25,.6,.15));
  #if defined(EDGE) || defined(PAVING)
    float wet=texture2D(albedo,uv*.218+vec2(.39,.41)).g;
    float weathering=smoothstep(.2,.48,wet);
    tex*=.84+.36*weathering;
    rough=mix(.58,.93,weathering);
    #ifdef PAVING
      // The stone and the water have distinct normals. The weather raises
      // the free surface continuously across joints, leaving the highest
      // chips and the most porous mortar islands for the last few drops.
      float froth;
      vec4 contact=disturbances(pool,range,smoothstep(.12,.56,h),froth);
      float valley=1.-smoothstep(.16,.61,height);
      float crown=.73*(height-.5)+.29*(wet-.43);
      float depth=pool-crown-.43*contact.w-.03;
      float film=smoothstep(.04,.66,depth)*smoothstep(.015,.19,pool+.13*weather.y+.09*valley);
      float damp=sat(.37*weather.x+.59*pool+.45*contact.z+.21*weather.y+.14*valley);
      float printWet=sat(1.3*contact.z)*(1.-film);
      float road=smoothstep(.47,.97,ao);
      float wear=road*smoothstep(.34,.69,height);
      float abrasive=clamp(cobble.b*.8+.22-.24*wear-.15*damp,.36,.94);
      rough=mix(mix(abrasive,.28,printWet),.154+.131*cobble.b,film);
      tex*=mix(vec3(1.),vec3(.65,.68,.72),damp)*(1.-.39*printWet);
      // The gutter stays dark and grows moss, the worn crowns take light.
      float margin=(1.-road)*smoothstep(.21,.62,wet)*(.35+.65*valley);
      tex*=mix(vec3(1.),vec3(.63,.78,.47),margin);
      ao*=mix(.28+.72*texel.a*texel.a,1.,.3*film)*(1.-.32*valley);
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
    #ifdef BANNER
      // Faded dye below the stitches. Thread ends exposed at a new
      // slit are brighter than the dyed warp, especially when soaked.
      float fleck=texture2D(albedo,tc*vec2(.83,2.3)+.479).r;
      float worn=smoothstep(.14,.55,fleck)*(.21+.44*(1.-tc.y));
      float edge=smoothstep(.04,.47,tear);
      dye=mix(dye,vec3(.89,.736,.49),edge*.87+.118*worn);
      tex*=.91+.37*fleck;
      rough=mix(rough,.74,edge);
      ao*=.85+.15*smoothstep(0.,.078,1.-tc.y);
    #else
      // Larger dye variations survive when the individual threads become
      // sub-pixel. Keep the variation fixed to the deforming cloth.
      float mottling=texture2D(albedo,uv/3.+.287).r;
      tex*=.83+.38*mottling;
      float pigment=dot(dye,vec3(.23,.67,.1));
      dye=mix(dye,vec3(pigment),.077);
      if(wool){
        float crease=smoothstep(.076,.38,h);
        tex*=.77+.39*crease;
        rough=.985-.027*crease;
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
    // Thread density follows the rest coordinates of the garment.
    // Finer plain weave disappears into the base dye at a distance.
    float yarn=texture2D(loom,uv*vec2(3.31,4.9)+vec2(.19,.027)).g;
    float local=1.-smoothstep(2.,7.,range);
    float fold=smoothstep(.089,.259,h);
    tex*=1.055+local*(.75*(yarn-.238)+.073*(fold-.5));
    rough=clamp(.95-.071*fold+.17*(.26-yarn),.73,.99);
    power=.00155;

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
    rough=mix(.73,.46,burnish);
    float rub=texture2D(albedo,uv*2.91+vec2(.79,.31)).r;
    float scar=smoothstep(.338,.515,rub)*smoothstep(.122,.413,h);
    float nick=smoothstep(.34,.48,texture2D(albedo,uv*vec2(5.1,.85)+.043).r);
    tex*=.948+.13*scar+.078*nick;
    rough=clamp(rough-.071*scar+.086*nick,.31,.89);
    float mud=smoothstep(.36,.8,field.a+.22*weather.x);
    float line=.096+.092*mud+.08*(rub-.28)+.16*(h-.21);
    float sole=1.-smoothstep(.023,.198,pos.y);
    float tide=1.-smoothstep(.001,.028,abs(line-pos.y));
    float deposit=smoothstep(.13,.36,h)*tide*(1.-.46*mud);
    tex*=1.-.28*sole*weather.x;
    dye=mix(dye,vec3(.51,.387,.24),.29*deposit);
    rough=mix(rough,.32,sole*mud);
    power=.00164;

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
    if(tc.x>5.5)tex=vec3(.86);
    float sheen=exp2(-sq(portrait.x/14.))+.37*exp2(-sq((abs(portrait.x)-35.)/20.));
    rough=mix(.64-.18*sheen+.061*(h-.5),.222,eye);
    power=.000145*(1.-eye);
    if(tc.x>5.5){rough=.71;power=0.;}
  #endif
  #ifdef WOOD
    vec3 timberNormal=N;
    if(timber.w<.5){
      vec4 yew=varnishedYew(albedo,uv);
      tex=yew.rgb;
      rough=yew.w;
      power=.00026;
    }else{
      vec2 cut=timber.xy;
      cut.x+=.011*sin(4.1*cut.y+timber.z*9.71);
      if(timber.w>1.5){
        vec3 bark=texture2D(treeBark,cut).rgb;
        float ridge=dot(bark,vec3(.29,.61,.1));
        tex=bark*vec3(1.22,1.39,1.61)*(.69+.71*ridge);
        rough=.91-.18*weather.x;
        vec3 a=dFdx(pos),b=dFdy(pos);
        vec3 x=cross(b,N),y=cross(N,a);
        float det=dot(a,x);
        vec3 slope=dFdx(ridge)*x+dFdy(ridge)*y;
        timberNormal=normalize(N-sign(det)*slope*.008/max(abs(det),1.e-9));
      }else{
        vec4 board=texture2D(oakColor,cut);
        vec4 shape=texture2D(oakShape,cut);
        tex=board.rgb*vec3(2.6,2.71,2.86);
        float split=1.-smoothstep(.32,.72,shape.a);
        tex*=.72+.28*board.a;
        float water=weather.x*(1.-smoothstep(.05,1.5,pos.y))+.26*weather.y;
        dye=mix(dye,vec3(dot(dye,vec3(.3,.6,.1))),.14+.22*water);
        tex*=1.-.26*split-.17*water;
        rough=clamp(.16+.72*shape.b-.144*water+.13*split,.31,.86);
        // Fixed timber posterns carry a latch and three transverse straps.
        // Rust washed down from a rivet remains after the rain passes.
        if(timber.w>1.06 && abs(N.y)<.52){
          vec2 middle=pos.xz-4.5*(floor(pos.xz/4.5)+.5);
          float u=dot(middle,vec2(N.z,-N.x));
          float iron=abs(abs(u)-.694);
          if(timber.w>1.19){
            tex*=.62+.38*smoothstep(.027,.053,iron);
          }else{
            float y=pos.y;
            float beam=abs(y-1.19+.068*u);
            float straps=min(abs(y-.55),min(abs(y-1.66),abs(y-2.11)));
            float end=smoothstep(.079,.15,abs(u)+.008*sin(u*28.));
            if(y>1.89)end=smoothstep(.271,.36,abs(u));
            float shade=(1.-smoothstep(.032,.071,straps))*end;
            float brace=1.-smoothstep(.061,.116,beam);
            tex*=1.-.30*shade-.34*brace;
            float source=y<.55?.55:(y<1.66?1.66:2.11);
            float rivet=min(abs(abs(u)-.81),min(abs(abs(u)-.555),abs(abs(u)-.3)));
            float streak=1.-smoothstep(.009,.035,rivet+.011*(board.g-.3));
            float rust=streak*smoothstep(.02,.077,source-y)*(1.-smoothstep(.086,.39,source-y));
            tex*=mix(vec3(1.),vec3(.83,.53,.29),rust*(.45+.52*weather.x));
            tex*=.67+.33*smoothstep(.0,.036,min(uv.x,1.-uv.x));
          }
        }
        timberNormal=normalChart(N,cut,shape.rg*2.-1.);
      }
      ao=.73+.22*smoothstep(0.,.61,pos.y);
    }
  #endif
  #ifdef DOOR
    // Reconstruct the glTF tangent frame, including mirrored islands.
    // V is already oriented for invertY at export. Sampling an OpenGL
    // normal in this frame requires no second green-channel inversion.
    vec4 tooling=texture2D(doorDetail,uv);
    vec3 carved=normalChart(N,uv,tooling.rg*2.-1.);
    metal=sat(tooling.a*2.-1.);
    rough=clamp(tooling.b*(1.-.17*weather.y),.18,.96);
    tex*=vec3(1.06,1.16,1.215)*(1.-.067*weather.x*(1.-metal));
    ao=.79+.21*smoothstep(.025,.76,pos.y);
    #ifdef CARVINGS
      float depth=sat((texel.a-.2)*1.25);
      ao*=.23+.77*depth;
      float damp=sat(.35*weather.x+.74*weather.y)*sat(.58+.38*N.y);
      tex*=1.-.18*damp;
      rough=mix(rough,.28,.52*damp);
    #endif
    bool exposed=false;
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
    #ifdef IRON
      if(tc.x>7.9) {
        // The arrowhead is cut on two different grinders. The burnished
        // edge follows its bevel, with softer scratches along the rib.
        vec2 face=tc-vec2(8.5,0.);
        float shear=abs(face.x)-.531*face.y;
        float cut=texture2D(albedo,vec2(shear*4.63,face.y*.37)+.57).g;
        float oxide=texture2D(albedo,face*.57+.35).g;
        float bright=smoothstep(.49,.81,dye.r);
        metal=.91-.11*oxide;
        rough=clamp(.386+.21*oxide-.157*bright-.154*cut,.142,.58);
        tex=vec3(.732+.39*h+.17*cut);
        power=.000042;
      }
    #endif
    #ifdef BRASS
      if(struckBronze>.5){
        // The UVs follow the gong's concentric profile. Reconstruct a
        // continuous face coordinate for hammer marks and oxidation.
        float azimuth=tc.x*2.*PI;
        vec2 bowl=vec2(sin(azimuth),cos(azimuth))*tc.y;
        vec3 stain=texture2D(albedo,bowl*.67+.42).rgb;
        vec3 beaten=texture2D(albedo,bowl*2.61+.36).rgb;
        float age=smoothstep(.1,.23,.33-stain.g+.17*(beaten.r-.31));
        float groove=1.-smoothstep(.009,.033,min(abs(tc.y-.356),abs(tc.y-.795)));
        float rim=smoothstep(.916,.997,tc.y);
        float boss=1.-smoothstep(.106,.264,tc.y);
        float buff=max(boss,rim);
        float pit=smoothstep(.12,.48,beaten.r);
        tex=vec3(.79+.31*pit+.15*buff-.29*groove);
        dye=mix(dye,vec3(.19,.29,.243),age*(.29+.46*groove)*(1.-.8*buff));
        rough=clamp(.37+.19*age+.08*groove-.115*buff-.09*pit,.158,.74);
        metal=.87-.21*age;
        power=.00047;
        uv=bowl*2.61+.36;
      }
    #endif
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
  #if defined(CLOTH) || defined(CLOAK) || defined(LEATHER) || defined(QUIVER)
    float soak=sat((.63*weather.x+.37*weather.y)*(.56+.29*N.y+.26*h));
    tex*=1.-.13*soak;
    rough=mix(rough,max(.28,.68*rough),soak*(1.-metal));
  #endif
  #ifdef EDGE
    vec4 sampleColor=texture2D(chiselFace,tc);
    vec4 sampleRock=texture2D(chiselBump,tc);
    float high=smoothstep(.51,.86,sampleColor.a);
    vec3 dressed=normalChart(N,tc,(sampleRock.rg*2.-1.)*.46);
    float vein=textureLod(albedo,uv*.315,4.1).r;
    float washed=smoothstep(.28,.595,vein);
    tex*=mix(vec3(.81,.84,.74),vec3(1.11,1.06,1.04),washed);
    tex*=vec3(.47)+vec3(2.06,2.12,2.44)*sampleColor.rgb;
    tex*=.76+.239*high;
    rough=clamp(.37+.64*sampleRock.b-.18*high,.38,.93);
    ao*=.61+.39*sampleColor.a;
    float dampCap=(.32*weather.x+.68*weather.y)*sat(.68+.41*N.y);
    rough=mix(rough,.415,dampCap);
    tex*=1.-.115*dampCap;
  #endif
  #if defined(IRON) || defined(BRASS)
    if(forge.z>0.){
      #ifdef IRON
        vec2 shoulder=(.5-abs(forge.xy))*forge.zw;
        vec2 chamfer=sign(forge.xy)*(1.-smoothstep(.0008,.0068,shoulder));
        float wear=length(chamfer);
        vec2 map=vec2(dot(pos.xz,vec2(2.7,2.1)),pos.y*5.1);
        vec3 rust=texture2D(albedo,map).rgb;
        float corrosion=smoothstep(.15,.33,.75*rust.g+.25*texture2D(albedo,map*.26).g)*(1.-sat(wear));
        tex*=1.09+.74*rust.r+.37*wear;
        dye=mix(dye,vec3(.56,.291,.135),corrosion*.54);
        rough=clamp(.43+.39*corrosion-.18*wear,.21,.79);
        metal=.83-.43*corrosion;
        uv=map;
        power=.00041;
      #else
        float edge=smoothstep(.35,.49,length(forge.xy));
        rough=.29+.16*(1.-edge);
        metal=.79+.12*edge;
      #endif
    }
  #endif
  vec3 base=pow(clamp(dye*tex,0.,1.),vec3(2.2));
  float sun=shadow(N);
  float direct=moonAt(pos);
  sun*=weather.z*direct;
  #ifdef PAVING
    vec3 bedNormal=settNormal(cobble.rg);
    N=normalize(mix(N,bedNormal,.88-.38*smoothstep(5.,14.,range)));
  #elif defined(EDGE)
    N=dressed;
  #elif defined(DOOR)
    N=carved;
  #elif defined(WOOD)
    N=timber.w>.5?timberNormal:relief(N,uv,power*(1.-smoothstep(5.,16.,range)));
  #else
    N=relief(N,uv,power*(1.-smoothstep(5.,16.,range)));
  #endif
  #if defined(IRON) || defined(BRASS)
    if(forge.z>0.){
      #ifdef BRASS
        float edge=smoothstep(.25,.49,length(forge.xy));
        N=normalChart(N,forge.xy,forge.xy*(.36+1.09*edge));
        if (actorCut.x<.5 && pos.y>2.4){
          // Weathered bosses in the keystone. Limit the reflected sky
          // to their projected aperture, preserving a burnished rim.
          rough=max(rough,.54-.14*edge);
          metal*=.84;
        }
      #else
        vec2 shoulder=(.5-abs(forge.xy))*forge.zw;
        vec2 chamfer=sign(forge.xy)*(1.-smoothstep(.0008,.0068,shoulder));
        N=normalChart(N,forge.xy,.56*chamfer);
      #endif
    }
  #endif
  #ifdef PAVING
    // A disturbed water film steers the light falling on the bed as well
    // as the reflected image. No painted white rings or additive decals.
    vec3 ripple=vec3(contact.x,0.,contact.y);
    float standing=0.;
    #ifdef PLANAR
      // The free surface is progressively independent of the rock below.
      standing=poolFrame.w*smoothstep(.44,.99,film)*smoothstep(.21,.81,pool);
    #endif
    // A thin film hugs the individual stone. As the water deepens a
    // flatter moving surface takes over. Use a prefiltered slope for this
    // interface so subpixel grit cannot scatter a lamp into isolated dots.
    vec3 broad=settNormal(textureLod(settRelief,uv,3.55).rg);
    vec3 slope=mix(N,broad,.44+.51*film);
    // Keep the intermediate film lobe finite across deep seams.
    float weight=1./sqrt(1.+71.*dot(slope.xz,slope.xz));
    slope=normalize(vec3(slope.x*weight,slope.y,slope.z*weight));
    float stillness=.962*smoothstep(.16,.81,depth);
    vec3 filmNormal=normalize(mix(slope,vec3(0.,1.,0.),stillness)+ripple*.63);
    N=normalize(N+ripple*film*.47);
  #endif
  #ifdef WALL
    N=normalize(N-(coping?vec3(bevel.x,0.,bevel.y):(front?vec3(bevel,0.):vec3(0.,bevel.y,bevel.x))));
    float neighbour=fittingShadow(moon*45.,wallNormal);
    sun*=openness*jointTransmission(dot(wallNormal,moon),openness,.003)*(1.-neighbour);
  #endif
  float up=N.y*.5+.5;
  vec3 sky=mix(vec3(.135,.164,.224),vec3(.365,.57,.92),up);
  float overWall=smoothstep(.82,4.5,pos.y);
  float clearSky=mix(field.r,1.,overWall);
  sky*=mix(.72,1.09,clearSky)*(.73+.27*weather.z)*skySpectrum();
  float sideLight=sideSky(N,probe,pos.y);
  #if defined(WALL) || defined(EDGE) || defined(DOOR)
    sky*=.68+.68*sideLight;
  #elif !defined(PAVING)
    sky*=.78+.83*sideLight;
  #endif
  sky+=vec3(.24,.31,.46)*weather.w*(.15+.85*clearSky)*(.49+.51*up);
  float discharge=weather.w*(.19+.81*clearSky)*sat(dot(N,stormAxis.xyz));
  sky+=vec3(.45,.57,.78)*discharge;
  // Daylight and lantern light diffuse around corners independently.
  // The first return is strongest low down on stone and wool. It remains
  // visible on the sheltered side of a runner crossing a pool of light.
  sky+=vec3(.074,.118,.18)*field.g*weather.z*(1.-.55*up);
  sky+=vec3(.25,.105,.034)*field.b*(1.-.85*overWall)*(1.24-.35*up);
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
    if(canopy){
      float rim=smoothstep(.06,.87,dot(-N,moon));
      float toward=sq(sat(dot(-V,moon)));
      vec3 sap=sqrt(base)*vec3(.54,.407,.25);
      color+=sap*rim*sun*(.116+.71*toward);
      color+=sap*weather.w*.21*sat(dot(-N,stormAxis.xyz));
    }
    // Warm interreflection between neighbouring leaflets is strongest
    // near the ground, where their orientation hides direct moonlight.
    color+=base*vec3(.26,.225,.143)*ao*(1.-.65*smoothstep(.18,.77,pos.y));
  #endif
  #if defined(IVY) || defined(LEAF) || defined(FOLIAGE)
    #ifdef FOLIAGE
      if(!canopy)
    #endif
    color+=vec3(.15,.42,.09)*base*sun*max(0.,dot(-N,moon));
  #endif
  color+=sun*moonSpectrum()*vec3(1.55,2.01,2.73)*brdf(moon,V,N,base,rough,metal);
  if(discharge>.003)color+=weather.w*clearSky*vec3(.56,.75,1.03)*brdf(stormAxis.xyz,V,N,base,rough,metal);
  vec3 R=reflect(-V,N);
  float grazing=pow(1.-sat(dot(N,V)),4.);
  vec3 env=mix(vec3(.02,.035,.06),vec3(.18,.36,.58),smoothstep(.09,.83,R.y));
  #if defined(IRON) || defined(BRASS) || defined(DOOR)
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
  #ifdef DOOR
    float oxide=smoothstep(.085,.76,metal);
    float roll=smoothstep(-.61,.79,R.y);
    vec3 seamLight=mix(vec3(.022,.017,.011),vec3(.105,.17,.28),roll);
    color+=.52*oxide*seamLight*ao*sq(1.-.61*rough);
    color+=base*(1.-metal)*vec3(.085,.119,.19)*(.39+.61*up)*ao;
  #endif
  #if defined(IRON) || defined(BRASS)
    if(forge.z>0.)color+=mix(vec3(.004,.003,.002),vec3(.029,.052,.084),smoothstep(-.27,.86,R.y))*ao*(1.-rough);
  #endif
  #if defined(PAVING) && defined(PLANAR)
    // Replace the broad environment lobe where the mirror takes over.
    env*=1.-.93*standing;
  #endif
  color+=env*(grazing*.7+metal*base+.026)*sq(1.-rough)*ao;
  #if defined(CLOTH) || defined(CLOAK)
    vec3 fuzz=mix(vec3(.135,.239,.399),sqrt(base)*sky,.34);
    color+=.32*fuzz*grazing*(.25+.75*sun)*(.27+up*.73);
    // At a low lunar angle light skims fibres on the far shoulder and
    // scarf. Keep the sheen along the lit fold, off the entire contour.
    float grazingLight=sat(.43+.57*dot(N,moon));
    float back=sq(sat(dot(-V,moon)));
    color+=sun*sky*(.026+.33*sqrt(base))*grazingLight*back*sq(1.-sat(dot(N,V)));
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
    if(actorCut.x>.5){
      // Sky radiance returning from the wet ground and neighbouring stone
      // reaches the unlit side of dark wool and the strap under the quiver.
      vec3 diffuseWall=mix(vec3(.052,.058,.071),vec3(.086,.12,.172),sideLight);
      color+=sqrt(base)*diffuseWall*ao*(.38+.62*up)*(.75+.25*weather.z)*(1.-.8*metal);
    }
    color+=.29*vec3(.69,.85,1.)*brdf(normalize(vec3(-.3,.72,-.53)),V,N,base,rough,metal);
  #endif
  #ifdef PAVING
    vec3 filmRay=reflect(-V,filmNormal);
    float water=film*(1.-smoothstep(11.,18.,range));
    float cosI=sat(dot(V,filmNormal));
    float fresnel=.0204+.9796*pow(1.-cosI,5.);
    #ifdef PLANAR
      fresnel=mix(fresnel,waterFresnel(cosI),poolFrame.w);
    #endif
    if(water>.018){
      #ifdef PLANAR
        vec3 reflected=reflectedScene(filmRay,V,range,film,rough);
        color=mix(color,reflected,water*mix(.5+.5*ao,.74+.26*ao,poolFrame.w)*fresnel);
      #else
        vec3 reflected=reflection(filmRay,1.9+3.5*(1.-film));
        color=mix(color,reflected,water*(.5+.5*ao)*fresnel);
      #endif
    }
    color+=vec3(.12,.26,.39)*grazing*ao*(1.-rough)*(.21+.46*sun)*(1.-.88*standing);
    color=mix(color,sky*vec3(.36,.42,.45)*(.28+.67*ao),froth);
  #endif
  for(int i=0;i<13;++i){
    vec3 delta=emitters[i].xyz-pos;
    float d2=dot(delta,delta);
    float window=sat(1.-d2*emitters[i].w);
    float rangeMask=window*window;
    #ifdef PAVING
      // The virtual image of a lantern does not disappear just because
      // the diffuse light no longer reaches this patch of paving.
      bool mirror=i<lampCount && water>.016 && d2<110.;
      if(window<=.001 && !mirror)continue;
    #else
      if(window<=.001)continue;
    #endif
    if(emitters[i].w>0.){
      #ifdef WALL
        if(dot(wallNormal,delta)<=0.)continue;
      #endif
      vec3 L=delta*inversesqrt(max(d2,.001));
      vec3 irradiance=radiance[i]*(rangeMask/(.44+d2));
      // Keep the near casing readable while the broad wick still casts
      // across a corridor. Smaller transient emitters retain their energy.
      if(emitters[i].w<.02)irradiance*=vec3(1.,.82,.64)*(.49+.51*smoothstep(.12,2.37,d2));
      // The wick is broad at arm's length. Retain the coloured falloff
      // without flattening dyed fibres and brass against the filmic shoulder.
      if(actorCut.x>.5 && emitters[i].w<.02){
        float concentration=max(0.,irradiance.r-.91);
        irradiance/=1.+.105*concentration;
      }
      #ifdef SKIN
        // A lateral source cannot reach the cheek from outside the cowl.
        float socket=smoothstep(-.12,.82,dot(N,L))*(1.-.79*smoothstep(.14,.7,L.y));
        irradiance*=vec3(.22,.29,.38)+vec3(.48,.46,.41)*socket;
      #endif
      #ifdef WALL
        irradiance*=jointTransmission(dot(wallNormal,L),openness,.04);
        if(panel.y>.5&&d2<18.)irradiance*=1.-fittingShadow(delta,wallNormal);
        if(i<lampCount && d2<3.61){
          vec3 displacement=emitters[i].xyz-fixtureLight.xyz;
          if(dot(displacement,displacement)<.00001)lampEnergy=radiance[i].r;
          float anchor=mountingShadow(delta,wallNormal);
          irradiance*=1.-anchor;
          color*=1.-.43*anchor*sat(radiance[i].r/27.);
        }
      #endif
      float visible=pos.y<3.8?throughMaze(delta):1.;
      #if defined(PAVING) || defined(WALL) || defined(DOOR)
        if(visible>.001 && range<14.)visible*=transmissionToLamp(delta);
      #endif
      irradiance*=visible;
      #ifdef PAVING
        // An extended source narrows with distance in the water, but its
        // radiance does not fall off as quickly as the diffuse light pool.
        vec3 offset=filmRay-L;
        float miss=dot(offset.xz,offset.xz)+.23*offset.y*offset.y;
        if(mirror && visible>.001){
          // Lighting uses a probe in front of the iron cage. A specular ray
          // must see the wick at its physical position behind that probe.
          vec2 cell=fract(emitters[i].xz/4.5)-.5;
          vec2 facing=abs(cell.x)>abs(cell.y)?vec2(sign(cell.x),0.):vec2(0.,sign(cell.y));
          vec3 wick=delta+vec3(.301*facing.x,-.03,.301*facing.y);
          vec3 target=normalize(wick);
          vec2 across=normalize(vec2(target.z,-target.x)+vec2(.000001));
          float lateral=dot(filmRay.xz,across);
          float vertical=filmRay.y-target.y;
          float coherence=sq(film);
          float fade=(1.-smoothstep(48.,110.,d2))*smoothstep(.47,.86,dot(filmRay,target));
          float spread=sq(lateral)+.11*sq(vertical);
          float clarity=.21+.79*coherence;
          // The vertical extent of the wick sweeps more wet facets than the
          // narrow horizontal glass. Even a film over a high stone has a broad
          // directional reflection, unlike the sharp return inside a crevice.
          float glow=exp2(-spread*(152.+672.*clarity));
          float core=exp2(-(sq(lateral)+.118*sq(vertical))*(930.+4970.*clarity));
          float glint=(1.58*core+.39*glow+.057*exp2(-miss*44.))*(.56+.27*film)/(1.+21.*max(0.,fresnel-.04));
          color+=radiance[i]*visible*fade*water*fresnel*glint*(1.-.16*standing);
        }else{
          float streak=exp2(-miss*(58.+film*min(13.*d2,210.)));
          color+=irradiance*water*(.25+.97*fresnel)*(.67+.43*d2)*streak;
        }
      #endif
      #if defined(PAVING) && defined(PLANAR)
        irradiance*=1.-standing*fresnel;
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
        float excess=max(0.,pulse-lampEnergy/27.);
        float anchor=mountingShadow(delta,wallNormal);
        vec3 L=delta*inversesqrt(max(.001,d2));
        vec3 scatter=brdf(L,V,N,base,rough,metal)+.032*base;
        scatter*=jointTransmission(dot(wallNormal,L),openness,.04);
        color*=1.-.43*anchor*excess;
        float soft=(.49+.51*smoothstep(.12,2.37,d2))*(1.-fittingShadow(delta,wallNormal));
        color+=vec3(27.,8.692,1.5424)*soft*scatter*excess*(1.-anchor)*sq(falloff)/(.44+d2);
      }
    }
  #endif
  // Diffuse spill only in the struck square. Its ground track and the
  // relit undersides of the runner follow the actual expanding ellipsoid.
  if(crest.w>.5){
    vec3 delta=vec3(pos.x-crest.x,pos.y,pos.z-crest.y);
    float d2=dot(delta.xz,delta.xz);
    if(d2<46.){
      vec3 hue=crest.w<1.5?vec3(1.,.39,.07):(crest.w<2.5?vec3(.09,1.,.63):vec3(.57,.32,1.));
      float span=length(delta*vec3(1.,6.1/2.46,1.));
      float front=exp2(-2.21*sq(span-6.1*crest.z));
      float impact=exp2(-1.27*d2-4.3*crest.z);
      float fade=1.-smoothstep(.91,1.11,crest.z);
      vec3 illumination=hue*(front*fade+impact);
      #ifdef PAVING
        color+=illumination*(.047+.84*base)*(.57+.43*ao);
        color+=hue*film*.19*exp2(-42.*sq(span-6.1*crest.z))*fade;
      #else
        // Light arrives from the nearest portion of the shell. As it
        // passes through the body it moves from the near to the far side.
        vec3 source=delta*vec3(1.,2.2,1.)*(6.1*crest.z-span)+vec3(0.,-.34,0.);
        float cosine=sat(.18+.82*dot(N,source*inversesqrt(.001+dot(source,source))));
        color+=illumination*(.012+1.15*base)*(.17+.83*cosine)*(.36+.64*ao);
      #endif
    }
  }
  #ifdef CLOAK
    color*=clothContact();
  #endif
  #ifdef SKIN
    float aperture=hoodAperture();
    color*=aperture*(.47+.51*aperture)*vec3(.90,.97,1.05);
    color=mix(color,vec3(dot(color,vec3(.25,.61,.14))),.11+.11*eye);
  #endif
  // Integrate the density of damp air through an exponential layer from
  // the camera to the fragment. Keep the scattering in linear light.
  float jitter=hash(gl_FragCoord.xy)-.5;
  float low=exp2(-.91*max(pos.y,0.));
  float eyeY=max(cameraPosition.y,0.);
  #ifdef PLANAR
    if(poolPass>.5){
      // Only integrate from the object to the water. The main pass
      // already scatters light on its way from the stone to the lens.
      range*=max(pos.y,0.)/max(.001,eyeY+pos.y);
      eyeY=0.;
    }
  #endif
  float eyeLayer=exp2(-.91*eyeY);
  float rise=.63076*(max(pos.y,0.)-eyeY);
  float density=abs(rise)<.01?.5*(low+eyeLayer):(eyeLayer-low)/rise;
  float optical=.91*range*(.011+.016*density+.006*weather.y);
  float air=1.-exp(-optical*(.24+.042*min(range,35.)));
  float shafts=.5;
  float resolved=smoothstep(3.,8.,range)*(1.-smoothstep(10.,32.,range));
  #ifdef PLANAR
    if(poolPass>.5)resolved=0.;
  #endif
  if(resolved>.001)shafts=mix(.5,moonThroughAir(V,range,jitter),resolved*.84);
  float silver=pow(max(0.,dot(-V,moon)),9.)*weather.z;
  vec3 mist=haze*skySpectrum()*(.75+.49*shafts+.14*low);
  mist+=vec3(.035,.058,.095)*moonSpectrum()*silver*(.31+.69*shafts);
  mist+=vec3(.049,.078,.13)*weather.w*(.14+.86*pow(sat(dot(-V,stormAxis.xyz)),5.));
  color=mix(color*1.23,mist,air);
  #ifdef PLANAR
    if(poolPass>.5){
      // Save untonemapped light. Reticle cutouts are view aids and must
      // not carve holes in the reflection. Actual dissolves still apply.
      color/=1.23;
      #ifdef RIG_MATERIAL
        if(actorCut.x>.5)color+=dissolveLight();
      #endif
      float height=max(pos.y,0.);
      gl_FragColor=vec4(sqrt(max(vec3(0.),color)*.25),.09+.91*height/(1.8+height));
      return;
    }
  #endif
  color*=(1.+.13*lunarShadow.z)*exposureGain.x;
  color=clamp((color*(2.51*color+.03))/(color*(2.43*color+.59)+.14),0.,1.);
  color=pow(color,vec3(.454545));
  color+=jitter*.00392;
  float coverage=1.;
  #ifdef RIG_MATERIAL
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
    color+=dissolveLight();
  }
  #endif
  gl_FragColor=vec4(color,coverage);
}
