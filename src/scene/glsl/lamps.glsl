// Signed penumbra for a tapered limb seen along a finite light ray.
// A blocker at the paving gives a sharp boot contact. The penumbra
// spreads in proportion to the angular radius of the lantern beyond.
#if QUALITY >= 2 && (defined(PAVING) || defined(WALL) || defined(DOOR))
#define ARTICULATED
uniform vec4 lightBones[45];
uniform float lightBase[8];
float limbShadow(vec4 a,vec4 b,vec3 L,float len,float focus) {
  vec3 v=a.xyz-pos, axis=b.xyz-a.xyz;
  float t=dot(v,L), axial=dot(axis,L);
  vec3 tangent=axis-axial*L;
  vec3 delta=v-t*L;
  float along=sat(-dot(delta,tangent)/max(.00001,dot(tangent,tangent)));
  float d=t+axial*along;
  float gap=max(-d,d-len);
  vec3 lateral=delta+along*tangent;
  float radius=mix(a.w,b.w,along);
  float separation=sqrt(dot(lateral,lateral)+sq(max(gap,0.)));
  float edge=.014+max(d,0.)*focus;
  return (radius-separation)/edge;
}
float poseShadow(int start,vec3 ray) {
  vec4 belt=lightBones[start+2];
  float len=sqrt(dot(ray,ray)+.00001);
  vec3 L=ray/len;
  vec3 offset=belt.xyz-pos;
  vec3 outer=offset-L*clamp(dot(offset,L),0.,len);
  if(dot(outer,outer)>sq(9.5*belt.w))return 1.;
  // The glass lantern subtends a wider cone than a point glint.
  float focus=.151/len;
  vec4 chest=lightBones[start+1];
  float pen=limbShadow(chest,belt,L,len,focus);
  pen=max(pen,limbShadow(chest,lightBones[start],L,len,focus));
  for(int side=0;side<2;side++) {
    int i=start+side;
    vec4 upper=lightBones[i+9],elbow=lightBones[i+11];
    vec4 knee=lightBones[i+5];
    pen=max(pen,limbShadow(lightBones[i+3],knee,L,len,focus));
    pen=max(pen,limbShadow(knee,lightBones[i+7],L,len,focus));
    pen=max(pen,limbShadow(chest,upper,L,len,focus));
    pen=max(pen,limbShadow(upper,elbow,L,len,focus));
    pen=max(pen,limbShadow(elbow,lightBones[i+13],L,len,focus));
  }
  return 1.-.903*smoothstep(-1.,1.,pen);
}
#endif
