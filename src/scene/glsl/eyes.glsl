// Optical coordinates are in millimetres in the unstretched head frame.
// Keep the pupil separate from the eyelid mesh so a glance disappears
// behind the lid rather than stretching the iris during a blink.
varying vec4 eyeBasis;
varying vec4 irisColor;
varying vec3 portrait;

// The moon depth atlas covers whole corridors. Resolve the hood overhang,
// eye sockets and the top edge of the veil here in head-local millimetres.
float hoodAperture(){
  vec2 f=vec2(abs(portrait.x),portrait.y);
  float temple=smoothstep(43.,92.,f.x);
  float brim=smoothstep(7.,61.,f.y+17.*temple);
  float bridge=exp2(-sq(f.x/16.));
  float veil=1.-smoothstep(-21.,-5.,f.y-15.*bridge);
  float orbit=exp2(-sq((f.x-35.)/22.)-sq((f.y-11.)/11.));
  return (.86-.52*brim-.19*orbit)*(1.-.48*temple)*(1.-.38*veil);
}

// Bind the photographed skin in the undeformed head frame. The moving
// cornea must never pick up a second, stationary iris from the albedo.
// Use the skin below the lashes for the closing lids and the far temples.
vec2 skinUV(bool lid){
  vec2 f=portrait.xy;
  float side=sign(f.x);
  float x=abs(f.x);
  float ux=min(x,54.)+.48*min(23.,max(0.,x-54.));
  float v=.391+(f.y-6.6)*.0144;
  vec2 edge=vec2((x-35.)/23.,(f.y-6.6)/8.);
  float lidZone=1.-smoothstep(.93,1.4,length(edge));
  if(lid) lidZone=1.;
  v=mix(v,.128+.006*f.y,lidZone);
  return clamp(vec2(.504+side*ux*.00732,v),.017,.983);
}

vec3 complexion(vec3 sampleColor){
  vec2 f=vec2(abs(portrait.x),portrait.y);
  // Keep the grain at the hairline, then damp the photographed eyebrows
  // where the animated brow's own strands pass over the skin.
  float h=dot(sampleColor,vec3(.27,.62,.11));
  float brow=exp2(-sq((f.y-17.)/7.)-sq((f.x-39.)/28.));
  vec3 detail=clamp(sampleColor/vec3(.747,.506,.393),.42,1.31);
  detail=mix(detail,vec3(1.),.43*brow);
  float bridge=exp2(-sq(f.x/8.)-sq((f.y-7.)/13.));
  float crease=exp2(-sq((f.x-36.)/21.)-sq((f.y-13.)/4.));
  float hair=.92+.31*h+.19*sin(f.x*3.5-f.y*1.5+7.*h);
  return mix(detail*(1.+.12*bridge-.19*crease),vec3(hair),portrait.z);
}

vec3 eyePigment(vec3 sclera){
  vec2 q=eyeBasis.xy-eyeBasis.zw;
  float r=length(q);
  float pixel=max(.11,.57*length(fwidth(q)));
  float outer=irisColor.a;
  float limb=1.-smoothstep(outer-pixel,outer+pixel,r);
  float pupil=1.-smoothstep(.535*outer-pixel,.535*outer+pixel,r);
  float direction=atan(q.y,q.x+.0001);
  float fibres=sin(31.*direction+.9*r)+.57*sin(61.*direction-.78*r);
  float ripple=.08*fibres*(1.-smoothstep(.13,.62,pixel));
  float edge=1.-.56*smoothstep(.73*outer,outer,r);
  vec3 iris=irisColor.rgb*(1.01+ripple-.038*q.y)*edge;
  // Cool sky reflected in the wet surface, warmer corners, and shadow
  // cast by the upper lash. The shadow stays with the opening as the
  // iris moves across it.
  float corners=smoothstep(8.,18.6,abs(eyeBasis.x));
  vec3 white=mix(sclera,vec3(.54,.563,.57),.52);
  white=mix(white,vec3(.46,.29,.26),corners*.63);
  float lid=1.-.32*smoothstep(-1.,4.1,eyeBasis.y);
  vec3 pigment=lid*mix(white, mix(iris,vec3(.049,.04,.037),pupil), limb);
  // The bright strip of open sky reflects in the corneal dome. It moves
  // more slowly than the pupil as the gaze tracks another archer.
  vec2 strip=q+.28*eyeBasis.zw-vec2(-1.91,1.95);
  float glint=length(strip*vec2(.78,1.13));
  float light=(1.-smoothstep(.79-pixel,.79+pixel,glint))*(1.-smoothstep(.52,2.5,pixel));
  return mix(pigment,vec3(.9,.95,1.),light);
}
