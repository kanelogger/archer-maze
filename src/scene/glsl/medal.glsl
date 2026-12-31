// A gilded stamp is suspended behind the spherical surface. Trace into
// the glass, intersect the face of the stamp, then engrave its relief.
// A limiting gimbal keeps the silhouette legible across the arena.
vec2 inlayPoint(vec3 normal,vec3 ray,vec3 front,vec3 right,float d,vec2 frontal) {
  float phase=tag*2.13+dot(origin.xz,vec2(.91,.46));
  float angle=phase+.61*seconds;
  vec3 axle=vec3(.39*cos(angle),.19*sin(.87*angle),.39*sin(angle));
  float near=1.-smoothstep(6.,13.,d);
  vec3 axis=normalize(front+axle*near);
  vec3 horizontal=normalize(right-axis*dot(axis,right));
  vec3 vertical=cross(horizontal,axis);
  float depth=.13+.027*cos(phase+seconds*1.2);
  float enter=(depth-dot(normal,axis))/min(-.043,dot(ray,axis));
  vec3 p=normal+ray*clamp(enter,0.,1.73)-axis*depth;
  // A ray near the rim misses the face. Do not wrap the stamp around
  // the silhouette where it would be reflected through the back.
  vec2 q=vec2(dot(p,horizontal),dot(p,vertical))/(.697+.303*depth);
  return mix(frontal,q,near*smoothstep(.01,.44,-dot(ray,axis)));
}

// Two different depths of scattered leaf. The glints stay attached to
// the object and separate in parallax as the eye travels around it.
vec3 goldLeaf(vec3 p,vec3 R,float cover,float rate) {
  vec2 uv=vec2(p.x+.46*p.z,p.y-.37*p.z)*rate;
  vec2 cell=floor(uv);
  vec3 seed=fract(vec3(cell.xyx)*vec3(.1075,.1161,.0973));
  seed+=dot(seed,seed.yxz+21.73);
  seed=fract((seed.xxy+seed.yzz)*seed.zyx);
  vec2 dp=fract(uv)-.18-.64*seed.xy;
  vec2 axis=vec2(cos(6.28*seed.x),sin(6.28*seed.x));
  vec2 q=vec2(dot(dp,axis),dot(dp,vec2(-axis.y,axis.x)));
  float f=length(vec2(q.x,q.y*1.57));
  float width=clamp(.61*length(fwidth(uv)),.008,.23);
  float gold=.056+.082*seed.z;
  float mask=(1.-smoothstep(gold-width,gold+width,f))*gold/max(gold,width);
  float sparkle=sat(dot(R,normalize(seed-.47+vec3(.001))));
  mask*=smoothstep(.52,.82,seed.z)*cover;
  return mask*(.39+3.6*pow(sparkle,12.))*vec3(.94,.56,.216);
}
