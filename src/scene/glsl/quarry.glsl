// One surveyed surface for a wall and its reflection. Use the plane of
// the whole wall as the key so the stonework crosses cell boundaries.
uniform sampler2D surveyColor;
const vec3 dryStone=vec3(1.3932,1.5365,1.94616);

vec2 surveyUV(inout vec2 p,float wall,out vec2 uvScale){
  vec3 v=fract(vec3(wall,31.,wall)*vec3(.1031,.1030,.0973));
  v+=dot(v,v.yzx+33.33);
  vec3 key=fract((v.xxy+v.yzz)*v.zyx);
  uvScale=vec2(key.x>.5?1.:-1.,1.)/vec2(4.88,2.44)*(.91+.21*key.z);
  p.x+=.134*sin(.72*p.x+wall)+.19*cos(.35*p.x+key.y*2.)+.081*sin(1.84*p.y+key.x*4.);
  p.x+=.085*p.y*sign(key.y-.5);
  p.y+=.02*cos(1.65*p.x+.4*wall)+.032*sin(.77*p.x+2.26*wall);
  return p*uvScale+key.yz;
}
