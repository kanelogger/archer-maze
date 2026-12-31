// Face-local contact and lamp occlusion. The light source is a finite
// cylinder and projects the silhouette away from its mounting. The same
// arch and lip dimensions are used by the static geometry.
varying vec3 panel; // metres along wall, mounting code, drain centre / shield roll
float boxGap(vec2 q,vec2 extent) {
  vec2 d=abs(q)-extent;
  return min(max(d.x,d.y),0.)+length(max(d,0.));
}
float fittingGap(vec2 q) {
  if(panel.y<1.5){
    float cloth=boxGap(q-vec2(0.,2.45),vec2(.44,.88));
    float gong=length(q-vec2(0.,1.13))-.444;
    float pier=boxGap(vec2(abs(q.x)-.803,q.y-1.88),vec2(.126,1.61));
    return min(gong,min(pier,cloth));
  }
  if(panel.y<2.5){
    vec2 arch=vec2(abs(q.x)+.24,max(0.,q.y-1.97));
    return max(.18-q.y,length(arch)-1.375);
  }
  if(panel.y<4.5){
    float grate=max(.12-q.y,length(vec2(q.x-panel.z,max(0.,q.y-.367)))-.45);
    if(panel.y<3.5)return grate;
    vec2 mane=(q-vec2(panel.z,1.226))*vec2(1.07,.88);
    return min(grate,length(mane)-.218);
  }
  q.y-=1.58;
  q+=panel.z*vec2(q.y,-q.x);
  return max(length(vec2(q.x,max(0.,q.y-.372)))-.249,abs(q.x)-.31*(q.y+.681));
}

float fittingShadow(vec3 ray,vec3 face) {
  float height=dot(ray,face);
  if(panel.y<.5 || height<.074)return 0.;
  vec2 direction=vec2(dot(ray.xz,vec2(face.z,-face.x)),ray.y);
  float depth=panel.y<1.5?.096:.128;
  float t=min(.48,depth/height);
  vec2 q=vec2(panel.x,pos.y);
  float gap=fittingGap(q+direction*t);
  float spread=.018+.138*t;
  return .78*(1.-smoothstep(-spread,spread,gap));
}

void wallAccretion(inout vec3 stone,inout float roughness,inout float ao) {
  if(panel.y<.5)return;
  vec2 q=vec2(panel.x,pos.y);
  float distanceToKit=max(0.,fittingGap(q));
  float shadow=.47*exp2(-distanceToKit*23.)+.26*exp2(-distanceToKit*6.);
  ao*=1.-shadow;
  float outlet=step(2.5,panel.y)*(1.-step(4.5,panel.y));
  vec2 marks=q-vec2(outlet*panel.z,0.);
  float stain=textureLod(albedo,marks*vec2(1.35,.132),3.1).g;
  float age=textureLod(albedo,marks*vec2(.263,.171),4.6).g;
  float height=outlet>.5?1.45:(panel.y<1.5?3.33:2.16);
  float span=outlet>.5?.41:(panel.y<1.5?.79:(panel.y<2.5?1.:.22));
  float drips=1.-smoothstep(.03,.23,abs(abs(marks.x)-span)+.1*(age-.49));
  drips*=smoothstep(.26,.61,stain)*(1.-smoothstep(height-.32,height,marks.y));
  float damp=outlet*(1.-smoothstep(.32,.96,abs(marks.x)+.26*(age-.54)))*
             (1.-smoothstep(.22,1.3,marks.y));
  stone*=mix(vec3(1.),vec3(.68,.51,.45),drips*.67);
  stone*=mix(vec3(1.),vec3(.49,.72,.48),damp*smoothstep(.25,.64,stain));
  roughness=mix(roughness,.34,damp*.69);
}
