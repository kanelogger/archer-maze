uniform float handSun;
uniform vec4 beacons[13];
uniform vec3 handColors[13];

float sat(float v){return clamp(v,0.,1.);}
float sq(float v){return v*v;}
vec3 response(vec3 L,vec3 V,vec3 N,vec3 base,float rough,float metal){
  float nl=sat(dot(N,L)),nv=max(.05,dot(N,V));
  vec3 H=normalize(L+V);
  float nh=sat(dot(N,H)),a2=sq(sq(rough));
  float D=a2/(3.14159*sq(nh*nh*(a2-1.)+1.));
  float k=sq(rough+1.)*.125;
  float masking=.25/(mix(nl,1.,k)*mix(nv,1.,k));
  vec3 f0=mix(vec3(.045),base,metal);
  vec3 fresnel=f0+(1.-f0)*pow(1.-sat(dot(V,H)),5.);
  float spec=D*masking;
  return nl*((1.-metal)*(1.-fresnel)*base/3.14159+(spec/(1.+.25*spec))*fresnel);
}

// Only the projection of the weapon is artificial. Illumination stays in
// the same frame as the world, including occluded and coloured emitters.
vec3 lightWeapon(vec3 V,vec3 N,vec3 base,float rough,float metal){
  mat3 frame=mat3(view);
  vec3 L=frame*moon;
  float up=.5+.5*dot(N,frame[1]);
  vec3 sky=mix(vec3(.135,.164,.224),vec3(.365,.57,.92),up);
  vec3 bounce=mix(vec3(.18,.12,.08),vec3(.36,.43,.55),up);
  vec3 lit=base*(.85*sky+(.49+.36*handSun)*bounce)*(1.-.7*metal);
  lit+=handSun*vec3(1.55,2.01,2.73)*response(L,V,N,base,rough,metal);
  lit+=.29*vec3(.69,.85,1.)*response(frame*normalize(vec3(-.3,.72,-.53)),V,N,base,rough,metal);
  vec3 reflected=reflect(-V,N);
  float elevation=dot(reflected,frame[1]);
  float grazing=pow(1.-sat(dot(N,V)),4.);
  vec3 env=mix(vec3(.046,.061,.1),vec3(.28,.56,1.),smoothstep(.13,.68,elevation));
  env+=vec3(.28,.118,.05)*exp2(-24.*sq(elevation+.34));
  env+=vec3(.84,1.,1.19)*exp2(-54.*(1.-dot(reflected,L)))*handSun;
  lit+=env*(.7*grazing+metal*base+.026)*sq(1.-rough)*.86;
  for(int i=0;i<13;i++){
    if(beacons[i].w<=0.)break;
    vec3 offset=(view*vec4(beacons[i].xyz,1.)).xyz-point;
    float d2=max(.001,dot(offset,offset));
    float falloff=sq(sat(1.-d2*beacons[i].w))/(.59+d2);
    // Adapt the foreground to bright local light without clipping the
    // bounce from the moonlit sky or losing the colour of an ability orb.
    vec3 source=handColors[i]*falloff;
    source/=1.+.105*max(max(source.r,source.g),source.b);
    lit+=source*(response(offset*inversesqrt(d2),V,N,base,rough,metal)+.019*base);
  }
  return lit;
}
