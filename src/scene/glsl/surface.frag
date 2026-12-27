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

// Short-range occlusion between items of equipment and the cloth beneath.
float seam(vec3 p,vec3 a,vec3 b,float r){
  vec3 d=b-a;
  vec3 closest=a+d*sat(dot(p-a,d)/dot(d,d));
  return 1.-smoothstep(.62*r,1.82*r,length(p-closest));
}
float clothContact(){
  vec4 body=figures[0];
  float best=100.;
  for(int i=0;i<8;i++){
    vec2 dx=figures[i].xz-pos.xz;
    float ds=dot(dx,dx);
    if(ds<best){ body=figures[i]; best=ds; }
  }
  if(body.y<.5)return 1.;
  vec2 dp=(pos.xz-body.xz)/body.y;
  vec2 fwd=vec2(sin(body.w),cos(body.w));
  vec3 p=vec3(dot(dp,vec2(fwd.y,-fwd.x)),pos.y/body.y,dot(dp,fwd));
  float pack=seam(p,vec3(.15,.91,-.19),vec3(-.13,1.36,-.255),.103);
  float clasp=seam(p,vec3(-.13,.96,-.125),vec3(.17,1.33,-.20),.051);
  float cinch=1.-smoothstep(.035,.11,abs(p.y-.94));
  float collar=1.-smoothstep(.054,.143,abs(p.y-1.45));
  return 1.-.61*max(max(pack,clasp),max(cinch,collar));
}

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
uniform sampler2D skyImage;
uniform vec4 skyFrame;
// Reflected longitude is relative to the actual moon in this seeded sky.
// At oblique directions fall back to the diffuse cloud bank.
vec3 skyReflection(vec3 dir,float blur,vec3 cloud) {
  float longitude=atan(dir.x*moon.z-dir.z*moon.x,dot(dir.xz,moon.xz)+.000001);
  float latitude=asin(clamp(dir.y,-1.,1.));
  vec2 skyUv=skyFrame.xy+vec2(longitude,3.*(skyFrame.w-latitude))*skyFrame.z/(2.*PI);
  vec3 skyLight=textureLod(skyImage,skyUv,blur).rgb;
  float sector=1.-smoothstep(.87,1.12,abs(longitude));
  float visible=smoothstep(.13,.29,dir.y)*sector;
  return mix(cloud,skyLight*skyLight*1.46,visible);
}
#endif

#ifdef PAVING
uniform sampler2D masonry;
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
    vec2 advance=alongX?vec2(1.,0.):vec2(0.,1.);
    cell+=advance*stride;
    side+=4.5*advance*inv;
    if(textureLod(ambientMap,(cell+.5)/19.,0.).r<.2){
      vec3 q=pos+dist*dir;
      vec2 wallUv=vec2(alongX?q.z:q.x,height)/vec2(5.27,3.92);
      vec3 stone=textureLod(masonry,wallUv,blur+1.5).rgb;
      stone=stone*stone*vec3(.28,.42,.65)*(.45+.12*height);
      return mix(stone,air,smoothstep(5.,17.,dist));
    }
  }
  return skyReflection(dir,blur,air);
}
#endif

/* ASHLAR */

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
    // The eye and the two lids share the face draw. Only skin uses the
    // fine-grain part of the existing atlas. Keep the cornea smooth.
    float eye=step(1.5,tc.x)-step(3.5,tc.x);
    if(eye>.5) dye=eyePigment(dye);
    uv=fract(tc)*1.12;
  #endif
  #ifdef WALL
    vec3 wallNormal=N;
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
    power=.00062;
  #endif
  #ifdef EDGE
    uv=abs(N.y)>.6?pos.xz:vec2(abs(N.z)>.5?pos.x:pos.z,pos.y);
    uv=uv*.405+.31;
    dye*=.85;
    power=.012;
    ao=mix(.65,1.,smoothstep(0.,.68,pos.y));
  #endif
  #ifdef PAVING
    uv=mat2(.961,.277,-.277,.961)*pos.xz/4.6;
    power=.013;
    dye*=.94;
  #endif
  #if defined(CLOTH) || defined(LEATHER) || defined(WOOD) || defined(IRON) || defined(BRASS)
    ao=.86;
  #endif
  vec4 texel=texture2D(albedo,uv);
  #ifdef FOLIAGE
    if(texel.a<.5)discard;
    // Deep creases at the root and a less occluded tip on each folded frond.
    texel.rgb/=max(texel.a,.72);
    ao=(.62+.38*ao)*mix(.79,1.,smoothstep(.008,.16,pos.y));
    rough=.79;
    power=.00022;
  #endif
  #ifdef IVY
    if(texel.a<.64)discard;
    texel.rgb=min(texel.rgb/max(texel.a,.82),vec3(.43,.6,.34));
    dye*=vec3(.83,1.13,.84);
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
      float basin=texture2D(albedo,uv*.63+.155).g;
      float level=wet*.66+basin*.34+(h-.27)*.23;
      float film=(1.-smoothstep(.218,.314,level))*smoothstep(.082,.205,h);
      rough=mix(.71,.28,film);
      power*=1.-.78*film;
      tex*=1.-.24*film;
    #endif
    ao*=.56+.44*smoothstep(.07,.34,h);
  #endif
  #ifdef CLOTH
    // Preserve the weave in pale, saturated cloth instead of flattening
    // the brightest dyed channel against the albedo clamp.
    tex=vec3(.54+1.31*h);
    rough=mix(.93,.76,smoothstep(.15,.51,h));
    power=.0009;
    #if defined(VERTEXCOLOR) && defined(INSTANCESCOLOR)
      // Contrast stitching and a weathered woven braid along the hem.
      float selvedge=min(abs(tc.x-1.),abs(tc.y-.037));
      float braid=1.-smoothstep(.002,.009+fwidth(selvedge),selvedge);
      float thread=step(.24,fract((tc.y+tc.x)*44.));
      dye=mix(dye,vec3(.76,.49,.21),braid*(.4+.5*thread));
    #endif
  #endif
  #ifdef CLOAK
    ao=.96;
    tex=mix(vec3(h),tex,.74)*1.29;
    rough=.86;
    power=.002;
  #endif
  #ifdef QUIVER
    ao=.86;
    tex*=1.13;
    power=.003;
    rough=.53;
  #endif
  #ifdef LEATHER
    tex=vec3(.56+h*1.94);
    rough=mix(.61,.4,smoothstep(.09,.47,h));
    power=.0016;
  #endif
  #ifdef SKIN
    ao=mix(.86,.74,eye);
    tex=vec3(mix(.86+.68*h,1.,eye));
    rough=mix(.56,.34,eye);
    power=.00039*(1.-eye);
  #endif
  #ifdef WOOD
    tex=vec3(.38+h*1.9);
    rough=.68;
  #endif
  #ifdef LEAF
    tex=vec3(.42+h*1.32);
    rough=.94;
  #endif
  #if defined(IRON) || defined(BRASS)
    tex=vec3(.62+1.27*h);
    rough=.22+h*.34;
    power=.0007;
    metal=.77;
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
    sun*=openness;
  #endif
  float up=N.y*.5+.5;
  vec3 sky=mix(vec3(.135,.164,.224),vec3(.365,.57,.92),up);
  vec3 color=sky*base*ao;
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
    }
  #endif
  color+=env*(grazing*.7+metal*base+.026)*sq(1.-rough)*ao;
  #if defined(CLOTH) || defined(CLOAK)
    color+=vec3(.14,.24,.41)*grazing*(.44+.65*sun)*(.38+up*.62);
  #endif
  #if defined(CLOTH) || defined(LEATHER) || defined(BRASS) || defined(WOOD) || defined(CLOAK) || defined(QUIVER) || defined(SKIN)
    // Soft cool bounce from the open sky and reflected amber from the courtyard.
    float bounce=1.;
    #ifdef BRASS
      if(exposed)bounce=.48;
    #endif
    color+=bounce*base*(vec3(.36,.43,.55)*up + vec3(.18,.12,.08)*(1.-up));
    color+=.53*vec3(.69,.85,1.)*brdf(normalize(vec3(-.3,.72,-.53)),V,N,base,rough,metal);
  #endif
  #ifdef PAVING
    vec3 filmNormal=normalize(mix(vec3(0.,1.,0.),N,.35));
    vec3 filmRay=reflect(-V,filmNormal);
    float water=film*(1.-smoothstep(11.,18.,range));
    float fresnel=.024+.976*pow(1.-sat(dot(V,filmNormal)),5.);
    if(water>.018){
      vec3 reflected=reflection(filmRay,2.4+3.*(1.-film));
      float cover=transmissionToLamp(filmRay*min(10.,2./max(.1,filmRay.y)));
      color=mix(color,reflected*cover,water*ao*fresnel);
    }
    color+=vec3(.12,.26,.39)*grazing*ao*(1.-rough)*(.21+.46*sun);
  #endif
  for(int i=0;i<13;++i){
    vec3 delta=emitters[i].xyz-pos;
    float d2=dot(delta,delta);
    float window=sat(1.-d2*emitters[i].w);
    if(emitters[i].w>0. && window>.001){
      vec3 L=delta*inversesqrt(max(d2,.001));
      vec3 irradiance=radiance[i]*(window*window/(.44+d2));
      #ifdef WALL
        if(i<lampCount && d2<1.4){
          float anchor=mountingShadow(delta,wallNormal);
          irradiance*=1.-anchor;
          color*=1.-.43*anchor;
        }
      #endif
      if(pos.y<3.8)irradiance*=throughMaze(delta);
      #if defined(PAVING) || defined(WALL)
        if(range<14.) irradiance*=transmissionToLamp(delta);
      #endif
      #ifdef PAVING
        // Broaden the reflection of the lantern's vertical glass along Y.
        vec3 offset=filmRay-L;
        float miss=dot(offset.xz,offset.xz)+.36*offset.y*offset.y;
        color+=irradiance*water*(.42+fresnel)*exp2(-miss*82.);
      #endif
      color+=irradiance*(brdf(L,V,N,base,rough,metal)+.019*base);
      #ifdef WALL
        // Diffuse warm bounce from the paving below each wall sconce.
        float beneath=smoothstep(.24,1.25,delta.y)*(1.-smoothstep(.1,2.3,length(delta.xz)));
        color+=irradiance*base*.102*beneath;
      #endif
    }
  }
  #ifdef CLOAK
    color*=clothContact();
  #endif
  // Filmic shoulder preserves the warm highlight rolloff and cold shadow colour.
  color*=1.23;
  color=clamp((color*(2.51*color+.03))/(color*(2.43*color+.59)+.14),0.,1.);
  color=pow(color,vec3(.454545));
  float air=1.-exp(-.00123*range*range);
  vec3 mist=haze+.09*pow(max(0.,dot(-V,moon)),9.);
  color=mix(color,mist,air);
  color+=(hash(gl_FragCoord.xy)-.5)*.006;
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
