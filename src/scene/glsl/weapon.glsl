uniform float handSun;
uniform vec4 beacons[13];
uniform vec3 handColors[13];
uniform sampler2D ambientMap;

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
  // Inverse rigid view transform. Probe the actual lane to either side
  // of the hand, so the wall shades the sleeve nearest to it first.
  vec3 world=(point-view[3].xyz)*frame;
  vec3 normalWorld=N*frame;
  float aperture=textureLod(ambientMap,(world.xz+normalWorld.xz*1.32)/85.5,5.4).r;
  float up=.5+.5*dot(N,frame[1]);
  vec3 sky=mix(vec3(.135,.164,.224),vec3(.365,.57,.92),up);
  sky*=mix(vec3(.65,.6,.53),vec3(1.12,1.15,1.23),aperture);
  vec3 bounce=mix(vec3(.18,.12,.08),vec3(.36,.43,.55),up);
  vec3 lit=base*(.85*sky+(.49+.36*handSun)*bounce)*(1.-.7*metal);
  lit+=handSun*vec3(1.55,2.01,2.73)*response(L,V,N,base,rough,metal);
  lit+=.29*vec3(.69,.85,1.)*response(frame*normalize(vec3(-.3,.72,-.53)),V,N,base,rough,metal);
  vec3 reflected=reflect(-V,N);
  float elevation=dot(reflected,frame[1]);
  float grazing=pow(1.-sat(dot(N,V)),4.);
  vec3 env=mix(vec3(.046,.061,.1),vec3(.28,.56,1.),smoothstep(.13,.68,elevation))*aperture;
  if(metal>.1){
    // Trace the reflected lobe to parapet height. Blurred occupancy at
    // half way keeps a second corridor from shining through the first.
    vec3 ray=reflected*frame;
    vec2 span=ray.xz*clamp((3.8-world.y)/max(.15,elevation),.1,8.);
    float blur=3.2+rough*3.;
    float clearPath=min(textureLod(ambientMap,(world.xz+span)/85.5,blur).r,
                        textureLod(ambientMap,(world.xz+.5*span)/85.5,blur).r);
    float window=smoothstep(.16,.52,elevation)*smoothstep(.13,.86,clearPath);
    vec3 cloud=skyReflection(ray,2.6+rough*5.,vec3(.12,.23,.46));
    env=mix(vec3(.052,.066,.093)*(.67+.64*aperture),cloud*2.16,window);
    env+=vec3(.16,.092,.051)*exp2(-24.*sq(elevation+.34));
    env+=vec3(.84,1.,1.19)*exp2(-54.*(1.-dot(reflected,L)))*handSun;
  }
  lit+=env*(.7*grazing+metal*base+.026)*sq(1.-rough)*.86;
  // A broad dielectric reflection survives on the dark glove and yew.
  // It follows the knuckles and stays out of the binding and finger seams
  // because their baked contact occlusion is applied after this pass.
  float hideLobe=smoothstep(-.48,.74,elevation)*(1.-metal)*(1.-smoothstep(.67,.88,rough));
  lit+=sky*hideLobe*(.012+.029*sq(1.-rough));
  // Multiple scattering lifts the dark grain on the palm and wrist.
  // Retain the pigment and the changing sky exposure inside a lane.
  float hide=smoothstep(.24,.44,rough)*(1.-smoothstep(.77,.88,rough))*(1.-metal);
  float shadowTone=1.-smoothstep(.027,.16,dot(base,vec3(.25,.6,.15)));
  vec3 grainLight=mix(vec3(.043,.041,.039),vec3(.075,.087,.11),up*aperture);
  lit+=sqrt(base)*grainLight*hide*shadowTone;
  // Soft, grazing fibre scatter on wool and the open grain of leather.
  // Use the material roughness to keep the polished inlay clear.
  float nap=smoothstep(.46,.88,rough)*(1.-metal);
  lit+=sky*(.055+sqrt(base)*.36)*grazing*nap*(.31+.69*up);
  for(int i=0;i<13;i++){
    if(beacons[i].w<=0.)break;
    vec3 offset=(view*vec4(beacons[i].xyz,1.)).xyz-point;
    float d2=max(.001,dot(offset,offset));
    float falloff=sq(sat(1.-d2*beacons[i].w))/(.59+d2);
    // Adapt the foreground to bright local light without clipping the
    // bounce from the moonlit sky or losing the colour of an ability orb.
    vec3 source=handColors[i]*falloff;
    source/=1.+.105*max(max(source.r,source.g),source.b);
    vec3 incident=offset*inversesqrt(d2);
    float alignment=1.-sat(dot(incident,reflected));
    float highlight=exp2(-alignment*(56.+96.*(1.-rough)));
    lit+=source*(response(incident,V,N,base,rough,metal)+.019*base+metal*base*.28*highlight);
    // The lantern glass spans a wider angle as the arm approaches.
    // Its blurred reflection runs across both the polished cuff and blade.
    // The virtual image below the paving shares the same visibility gate.
    float gloss=1.-rough;
    float halo=exp2(-alignment*(3.+12.*gloss)*d2/(d2+.53));
    vec3 floorRay=normalize(offset-2.*beacons[i].y*frame[1]);
    float pool=exp2(-6.*(1.-sat(dot(floorRay,reflected))));
    vec3 coat=.041*hide+metal*base*.29;
    lit+=source*coat*gloss*(halo*sat(dot(incident,N))+.32*pool*sat(dot(floorRay,N)));
  }
  return lit;
}
