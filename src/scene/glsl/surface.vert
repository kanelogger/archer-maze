precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
#ifdef VERTEXCOLOR
attribute vec4 color;
#endif
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 moon, rightAxis, upAxis, shadowOrigin;
#if defined(IRON) || defined(BRASS)
varying vec4 forge;
#endif
uniform float seconds;
#ifdef PLANAR
uniform float poolPass;
uniform int poolActors;
#endif
#ifdef WOOD
varying vec4 timber;
#endif
uniform vec3 wind; // x,z in m/s, y is gust strength
#ifdef BANNER
uniform sampler2D warpGrid;
varying vec2 clothUV;
vec3 warp(vec2 p,float slot) {
  vec2 pt=(vec2(.5,.5+slot*8.)+clamp(p,0.,1.)*vec2(4.,7.))/vec2(10.,96.);
  vec3 hi=textureLod(warpGrid,pt,0.).rgb;
  vec3 lo=textureLod(warpGrid,pt+vec2(.5,0.),0.).rgb;
  return (hi+lo/256.)*(255./256.)-.5;
}
#endif
#ifdef BRASS
varying float struckBronze;
#endif
uniform float cutHeight[8];
#ifdef WALL
attribute vec4 fixtures, dressing;
varying vec3 panel;
uniform vec4 mount;
varying vec4 fixtureLight;
#endif
#ifdef CLOAK
uniform vec4 figures[8];
uniform float elevation[8];
uniform float quivers[8];
varying vec4 fittings;
#endif
#ifdef SIGHT_COVERAGE
uniform float sightFade[8];
varying float foreground;
#endif
#ifdef SKIN
uniform float blink[8], dazzle[8];
varying float irisResponse;
uniform vec4 glance[8];
varying vec4 eyeBasis;
varying vec4 irisColor;
varying vec3 portrait;

// Brow arch, cant, thickness and the higher side of the face. The face
// and brow will be sculpted together so the brow always sits on the skin.
const vec4 browCuts[8]=vec4[](
  vec4(.08,.1,0.,-.37), vec4(-.59,.64,.38,.61),
  vec4(.37,-.67,.92,-.71), vec4(.78,-.83,-.51,.63),
  vec4(-.91,-.21,.83,.33), vec4(.81,.59,-.72,-.56),
  vec4(-.22,.94,.61,-.87), vec4(.19,-.66,-.46,.97)
);
// Iris pigment and outer radius in millimetres.
const vec4 irises[8]=vec4[](
  vec4(.42,.29,.18,6.15),vec4(.456,.286,.165,6.32),
  vec4(.22,.32,.36,6.18),vec4(.36,.42,.24,5.95),
  vec4(.34,.19,.12,6.55),vec4(.34,.31,.39,6.15),
  vec4(.58,.36,.18,5.97),vec4(.37,.35,.19,6.35)
);
#endif
#ifndef DEPTH
uniform float sightScale[8];
#endif
varying vec2 actorCut;
varying vec3 pos, norm, tint, shadowPoint;
varying vec2 tc;
#ifdef EDGE
const vec4 blocks[16]=vec4[](
  vec4(154.,157.,106.,102.),vec4(254.,166.,86.,102.),vec4(404.,120.,91.,43.),
  vec4(426.,207.,89.,68.),vec4(570.,203.,81.,67.),vec4(693.,155.,78.,91.),
  vec4(930.,204.,154.,63.),vec4(134.,317.,103.,66.),vec4(314.,309.,102.,58.),
  vec4(444.,321.,46.,60.),vec4(571.,309.,116.,75.),vec4(715.,325.,90.,68.),
  vec4(956.,394.,118.,38.),vec4(246.,439.,97.,68.),vec4(476.,432.,119.,58.),
  vec4(735.,432.,125.,61.)
);

#endif
void main(){
  #include<instancesVertex>
  tc = uv;
  #ifdef EDGE
    // Register a patch from the interior of a surveyed stone on each
    // individual return. A mortar seam must never cut a solid quoin.
    vec3 seed=fract(finalWorld[3].xyz*vec3(.1031,.1030,.0973));
    seed+=dot(seed,seed.yzx+33.33);
    float cropId=fract((seed.x+seed.y)*seed.z);
    vec4 tile=blocks[int(floor(cropId*16.))]/vec4(1100.,550.,1100.,550.);
    // Cut a whole block from one oblique stone plane. All three axes have
    // unit length in that plane. Share the cut at face changes, except
    // on a chamfer almost parallel to the cut's projection direction.
    vec3 size=vec3(length(finalWorld[0].xyz),length(finalWorld[1].xyz),length(finalWorld[2].xyz));
    vec3 p=position*size;
    float turn=cropId>.5?1.:-1.;
    p.z*=turn;
    vec3 local=normalize(normal/max(size,vec3(.0001)));
    // A 45 degree quoin can otherwise collapse to a single scanline.
    if(abs(dot(local,vec3(-1.,1.,turn)))<.33){
      if(abs(local.x)>.55)p.x=-p.x;
      else if(abs(local.z)>.55)p.z=-p.z;
      else p.y=-p.y;
    }
    vec2 cut=vec2(.8660254*(p.x+p.z),p.y+.5*(p.x-p.z));
    vec2 extent=vec2(.8660254*(size.x+size.z),size.y+.5*(size.x+size.z));
    // The scan is twice as wide as it is tall. Rotate tall cuts to use
    // more of the surveyed stone, preserving metric grain on a thin rib.
    if((extent.y>extent.x)!=(tile.w>tile.z*2.)){
      extent=extent.yx;
      cut=vec2(cut.y,-cut.x);
    }
    vec2 fit=tile.zw*vec2(2.,1.)/max(extent,vec2(.0001));
    tc=vec2(tile.x,1.-tile.y)+cut*vec2(.5,1.)*(.926*min(fit.x,fit.y));
  #endif
  float tag=1.;
  tint = vec3(1.);
  #ifdef VERTEXCOLOR
    tint *= color.rgb;
    tag=color.a;
  #endif
  #ifdef INSTANCESCOLOR
    tint *= instanceColor.rgb;
    tag=instanceColor.a;
  #endif
  #ifdef BRASS
    struckBronze=float(tag==2.);
  #endif
  #ifdef WOOD
    // Wood in a bow already supplies its own longitudinal UVs. Branches
    // use a cylindrical chart and each sawn board gets an independent cut.
    timber=vec4(0.);
    if(tag>=1.){
      vec3 size=vec3(length(finalWorld[0].xyz),length(finalWorld[1].xyz),length(finalWorld[2].xyz));
      vec3 seed=fract(finalWorld[3].xyz*vec3(.1031,.103,.0973));
      seed+=dot(seed,seed.yzx+33.33);
      vec2 phase=fract((seed.xx+seed.yz)*seed.zy);
      vec3 local=position*size;
      bool horizontal=size.x>size.y && size.x>size.z;
      vec2 face=horizontal?local.yx:vec2(abs(normal.x)>.5?local.z:local.x,local.y);
      vec2 orientation=2.*step(vec2(.5),phase)-1.;
      vec2 cut=face*vec2(1.76,.76+.21*phase.x)*orientation+phase;
      cut.x+=.067*cut.y*(phase.y-.5);
      if(tag>1.5)cut=uv*vec2(max(.24,size.x*4.81),size.y*1.67)+phase;
      timber=vec4(cut,phase.x,tag);
      if(tag==1. && size.y>1.69 && size.z<.07 && size.x<.19)timber.w=1.125;
      if(tag==1. && size.x>1.7 && abs(finalWorld[3].y-1.19)<.01)timber.w=1.25;
    }
  #endif
  #if defined(BRASS) || defined(IRON)
    forge=vec4(0.);
    if(tag==1.){
      vec2 span=vec2(length(finalWorld[0].xyz),length(finalWorld[1].xyz));
      #ifdef BRASS
        if(abs(normal.y)>.98 && span.y<span.x && span.x<.15)
          forge=vec4(position.xz,span.x,1.);
      #else
        if(uv.x<7.9 && abs(normal.z)>.98 && (span.x>.12 || (span.x>.038 && span.y>.14)))forge=vec4(position.xy,span);
      #endif
    }
  #endif
  int id=int(floor((1.-tag)*16.+.5))-1;
  #ifdef PLANAR
    // Use the same visibility set as the rough-stone reflection. A
    // puddle cannot reveal an opponent hiding around the corner.
    if(poolPass>.5 && id>=0 && id<8 && (poolActors & (1<<clamp(id,0,7)))==0) {
      gl_Position=vec4(2.,2.,2.,1.);
      return;
    }
  #endif
  #ifdef SIGHT_COVERAGE
    foreground=id>=0 && id<8 ? sightFade[clamp(id,0,7)] : 0.;
  #endif
  actorCut=vec2(0.,-1.);
  if(id>=0 && id<8){
    actorCut=vec2(1.,cutHeight[id]);
    #ifndef DEPTH
      // Solid actors carry 1. Only permitted occluders add a window scale.
      actorCut.x+=sightScale[id];
    #endif
  }
  vec3 localPosition=position;
  vec3 localNormal=normal;
  #if defined(SKIN) && defined(VERTEXCOLOR)
    int actor=clamp(id,0,7);
    float closed=blink[actor];
    vec4 gaze=glance[actor], cut=browCuts[actor];
    float side=sign(position.x), x=abs(position.x);
    eyeBasis=vec4((position.xy-vec2(side*.035,.0066))*1000.,gaze.xy);
    irisColor=irises[actor];
    irisResponse=dazzle[actor];
    if(uv.x>1.5){
      if(uv.x>3.5){
        localPosition.y+=color.a*closed;
        localPosition.z+=min(.001,abs(color.a)*.3)*closed;
      }else{
        localPosition.z-=.002*closed;
      }
      // Apply identical vertical shear to lids and cornea, including at
      // full closure. The lowered side narrows slightly on aim.
      float span=1.-.115*gaze.z+.06*side*cut.w-.08*cut.z;
      float slope=.042*cut.y+.024*cut.w*side;
      float cant=(x-.035)*slope;
      localPosition.y=.0066+(localPosition.y-.0066)*span+cant+.00091*side*cut.w+.00034*gaze.y;
      localNormal.y/=span;
      localNormal.x-=slope*side*localNormal.y;
    }else{
      float t=clamp((x-.012)/.059,0.,1.);
      float ridge=sin(t*3.14159);
      float area=(1.-smoothstep(.036,.061,position.y))*smoothstep(.011,.019,position.y);
      float lift=.0047*cut.x*ridge+.0034*cut.y*(2.*t-1.)+.00132*side*cut.w;
      lift+=.0024*side*gaze.w-.00173*gaze.z*(1.-t)+.00073*closed;
      localPosition.y+=area*lift;
      localPosition.z+=area*(.0029*cut.z+.00124*gaze.z)*(.52+.48*ridge);
      float arc=3.14159*cos(t*3.14159);
      localNormal.x-=area*side*((.0047*cut.x*arc+.0068*cut.y+.00173*gaze.z)*normal.y
        +(.0029*cut.z+.00124*gaze.z)*.48*arc*normal.z)/.059;
      if(color.a<.5){
        // Cross-brow UV follows hair growth from root to upper margin.
        float row=(uv.y-.545)/(.77*.16);
        localPosition.y+=row*.00275*cut.z*(1.-t*t);
        tint*=1.-.18*cut.z+.12*cut.y;
      }
    }
    portrait=vec3(1000.*position.xy,uv.x<1.5 && color.a<.5 ? 1. : 0.);
  #endif
  pos=(finalWorld*vec4(localPosition,1.)).xyz;
  #ifdef WALL
    // Walls are axis-aligned. Decode this side's lamp at the vertex,
    // leaving every pixel on the same face with one constant light.
    float code=normal.z>.5?fixtures.x:(normal.x>.5?fixtures.y:(normal.z<-.5?fixtures.z:fixtures.w));
    float offset=floor(code/4096.)*.001-2.25;
    vec2 axis=normal.xz;
    vec2 lamp=finalWorld[3].xz+axis*(2.25+mount.w)+vec2(axis.y,-axis.x)*offset;
    fixtureLight=vec4(lamp.x,mod(code,4096.)*.001,lamp.y,float(code>.5 && abs(normal.y)<.5));
    float kit=normal.z>.5?dressing.x:(normal.x>.5?dressing.y:(normal.z<-.5?dressing.z:dressing.w));
    if(abs(normal.y)>.5)kit=0.;
    panel=vec3(dot(pos.xz-finalWorld[3].xz,vec2(axis.y,-axis.x)),floor(kit/8192.),mod(kit,8192.)*.001-2.25);
  #endif
  #ifdef CLOAK
    // The hood, doublet and riding coat all carry their wearer's slot.
    // Project the fittings in that frame, even when two bodies cross.
    int slot=clamp(id,0,7);
    vec4 body=figures[slot];
    vec2 dp=pos.xz-body.xz;
    vec2 front=vec2(sin(body.w),cos(body.w));
    vec3 relative=vec3(dot(dp,vec2(front.y,-front.x)),pos.y-elevation[slot],dot(dp,front));
    fittings=body.y>.5 && id>=0 && id<8 ? vec4(relative/body.y,quivers[slot]) : vec4(0.);
  #endif
  #ifdef FOLIAGE
    // Atlas quadrants use instance slots 2-5, outside the actor range.
    float sheet=tag-2.;
    tc=.5*(clamp(uv,.007,.993)+vec2(mod(sheet,2.),1.-floor(sheet*.5)));
    if(sheet>2.5) {
      float bend=sin(seconds*2.19-pos.x*.79-pos.z*.37)+.32*sin(4.2*seconds+pos.z*2.3);
      vec2 sweep=wind.xz*(.011+.009*bend)*uv.y*uv.y;
      pos.xz+=sweep;
      pos.y-=dot(sweep,sweep)*2.7;
    } else if(sheet>1.5 && finalWorld[3].y>1.7 && length(finalWorld[0].xyz)>.52) {
      // A trailing ivy stem bends as a unit. Its root remains fixed.
      float reach=clamp(.5-position.y,0.,1.);
      float gust=sin(seconds*2.17+pos.z*1.34-pos.x*1.17);
      vec2 sweep=wind.xz*(.006+.004*gust)*reach*reach;
      vec2 outward=normalize(finalWorld[2].xz);
      pos.xz+=sweep-outward*max(0.,dot(outward,sweep)-.003);
      float sprout=sin(11.2*position.x+24.3*position.y+finalWorld[3].x);
      tint*=vec3(1.137,1.16,1.238)+sprout*vec3(.17,.089,.062);
    } else if(pos.y>3.7 && sheet<1.5) {
      float gust=seconds*1.84-dot(pos.xz,vec2(.93,.37));
      float flutter=sin(5.67*seconds+pos.z*8.3-pos.x*5.2);
      pos.xz+=wind.xz*(.006+.004*sin(gust)+.004*flutter*uv.y);
      pos.y+=.019*flutter*uv.y+.031*sin(gust+.4*pos.y);
    }
  #endif
  #ifdef BANNER
    float slot=floor(tag+.5)-2.;
    vec2 cell=vec2(mod(slot,4.),floor(slot*.25));
    clothUV=(cell+clamp(uv,vec2(.004,.002),vec2(.996,.998)))/vec2(4.,3.);
    vec3 offset=warp(uv,slot);
    vec3 along=warp(uv+vec2(.125,0.),slot)-warp(uv-vec2(.125,0.),slot);
    vec3 vertical=warp(uv+vec2(0.,.07143),slot)-warp(uv-vec2(0.,.07143),slot);
    float freeHem=(1.-uv.y)*(1.-uv.y);
    float gust=seconds*3.2+uv.y*7.8-finalWorld[3].x*.28-finalWorld[3].z*.37;
    float wave=gust+uv.x*5.3-.28*dot(wind.xz,finalWorld[0].xz);
    float flutter=freeHem*(.004+.005*wind.y);
    offset.z+=flutter*sin(wave);
    pos+=finalWorld[0].xyz*(offset.x/.89)+vec3(0.,offset.y,0.)+finalWorld[2].xyz*offset.z;
    localNormal.xy-=localNormal.z*(vec2(along.z*4.,vertical.z*7.)+flutter*cos(wave)*vec2(5.3,7.8));
  #endif
  #ifdef IVY
    float wave=sin(seconds*1.99-pos.z*1.4-pos.x);
    float freeEnd=(1.-tc.y)*(1.-tc.y);
    vec2 bend=wind.xz*(.006+.005*wave)*freeEnd;
    // Follow the wall tangent. A tendril cannot blow through the stone.
    vec2 outward=finalWorld[2].xz;
    pos.xz+=bend-outward*min(0.,dot(outward,bend));
  #endif
  mat3 basis = mat3(finalWorld);
  vec3 scale2 = vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
  norm = normalize(basis*(localNormal/max(scale2,vec3(.0000001))));
  vec3 v = pos-shadowOrigin;
  shadowPoint = vec3(dot(rightAxis,v),dot(upAxis,v),-dot(moon,v))/vec3(17.,17.,52.);
  #ifdef DEPTH
    gl_Position=vec4(shadowPoint,1.);
  #else
    gl_Position=viewProjection*vec4(pos,1.);
    #ifdef PLANAR
      // Clip at the paving without discarding fragments in the ordinary
      // opaque shader. Height / W increases along each reflected eye ray.
      if(poolPass>.5)gl_Position.z=pos.y-gl_Position.w;
    #endif
  #endif
}
