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
uniform float seconds;
uniform float cutHeight[8];
#ifdef WALL
attribute vec4 fixtures;
uniform vec4 mount;
varying vec4 fixtureLight;
#endif
#ifdef CLOAK
uniform vec4 figures[8];
uniform float quivers[8];
varying vec4 fittings;
#endif
#ifdef SIGHT_COVERAGE
uniform float sightFade[8];
varying float foreground;
#endif
#ifdef SKIN
uniform float blink[8];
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
void main(){
  #include<instancesVertex>
  tc = uv;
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
  int id=int(floor((1.-tag)*16.+.5))-1;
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
  #endif
  #ifdef CLOAK
    // The hood, doublet and riding coat all carry their wearer's slot.
    // Project the fittings in that frame, even when two bodies cross.
    int slot=clamp(id,0,7);
    vec4 body=figures[slot];
    vec2 dp=pos.xz-body.xz;
    vec2 front=vec2(sin(body.w),cos(body.w));
    vec3 relative=vec3(dot(dp,vec2(front.y,-front.x)),pos.y,dot(dp,front));
    fittings=body.y>.5 && id>=0 && id<8 ? vec4(relative/body.y,quivers[slot]) : vec4(0.);
  #endif
  #ifdef FOLIAGE
    // Atlas quadrants use instance slots 2-5, outside the actor range.
    float sheet=tag-2.;
    tc=.5*(clamp(uv,.007,.993)+vec2(mod(sheet,2.),1.-floor(sheet*.5)));
    if(sheet>2.5) {
      float gust=sin(seconds*1.63+pos.x*.79+pos.z*1.17)+.38*sin(4.2*seconds+pos.z*2.3);
      pos.xz+=vec2(.022,.014)*gust*uv.y*uv.y;
    }
  #endif
  #ifdef BANNER
    float freeHem=(1.-uv.y)*(1.-uv.y);
    float gust=seconds*2.4+uv.y*5.8+finalWorld[3].x*.28+finalWorld[3].z*.37;
    pos+=freeHem*(finalWorld[2].xyz*(.034+.024*sin(gust+uv.x*3.))+
        finalWorld[0].xyz*(.042*sin(gust)+.009*sin(2.*gust)));
  #endif
  #ifdef IVY
    float wave = sin(seconds * 1.66 + pos.z * 2. + pos.x)*.016*(1.-tc.y);
    pos.xz += vec2(wave, wave*.7);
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
  #endif
}
