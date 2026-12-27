// Optical coordinates are in millimetres in the unstretched head frame.
// Keep the pupil separate from the eyelid mesh so a glance disappears
// behind the lid rather than stretching the iris during a blink.
varying vec4 eyeBasis;
varying vec4 irisColor;

vec3 eyePigment(vec3 sclera){
  vec2 q=eyeBasis.xy-eyeBasis.zw;
  float r=length(q);
  float pixel=max(.11,.57*length(fwidth(q)));
  float outer=irisColor.a;
  float limb=1.-smoothstep(outer-pixel,outer+pixel,r);
  float pupil=1.-smoothstep(.445*outer-pixel,.445*outer+pixel,r);
  float direction=atan(q.y,q.x+.0001);
  float fibres=sin(31.*direction+.9*r)+.57*sin(61.*direction-.78*r);
  float ripple=.08*fibres*(1.-smoothstep(.13,.62,pixel));
  float edge=1.-.56*smoothstep(.73*outer,outer,r);
  vec3 iris=irisColor.rgb*(1.01+ripple-.038*q.y)*edge;
  // Cool sky reflected in the wet surface, warmer corners, and shadow
  // cast by the upper lash. The shadow stays with the opening as the
  // iris moves across it.
  float corners=smoothstep(8.,18.6,abs(eyeBasis.x));
  vec3 white=mix(sclera,vec3(.58,.643,.68),.37);
  white=mix(white,vec3(.53,.37,.34),corners*.51);
  float lid=1.-.21*smoothstep(-1.,4.1,eyeBasis.y);
  vec3 pigment=lid*mix(white, mix(iris,vec3(.068,.052,.047),pupil), limb);
  float glint=length(q-vec2(-1.91,1.95));
  float light=(1.-smoothstep(.64-pixel,.64+pixel,glint))*(1.-smoothstep(.42,1.9,pixel));
  return mix(pigment,vec3(.918,.93,.926),light*.86);
}
