uniform float handSun;
uniform vec2 exposureGain;
uniform vec4 beacons[13];
uniform vec3 handColors[13];
uniform sampler2D ambientMap;
uniform sampler2D lightField;
uniform vec4 weather;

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
  // Attach the marks to the rest-space strap or blade, not the camera.
  // Tiny beads go matte at subpixel scale; only a broad wet lobe remains.
  float facingUp=dot(N,frame[1]);
  float exposure=sat((.45*weather.x+.55*weather.y)*(.81+.51*facingUp));
  vec2 site=grain*vec2(25.,31.);
  float footprint=max(length(dFdx(site)),length(dFdy(site)));
  vec3 key=fract(floor(site).xyx*vec3(.1031,.1030,.0973));
  key+=dot(key,key.yzx+33.33);
  vec3 random=fract((key.xxy+key.yzz)*key.zyx);
  vec2 q=fract(site)-(.24+.52*random.xy);
  q.y*=.78;
  float radius=.054+.102*random.z;
  float core=1.-smoothstep(.35*radius,.011+radius,length(q));
  float drops=core*smoothstep(.04,.24,exposure-.58*random.z)*(1.-smoothstep(.13,.39,footprint));
  // Bare steel beads water. Woven sleeves absorb most of the film.
  drops*=1.-.89*smoothstep(.68,.86,rough);
  vec3 a=dFdx(point),b=dFdy(point);
  vec3 x=cross(b,N),y=cross(N,a);
  float basisDet=dot(a,x);
  vec3 delta=dFdx(drops)*x+dFdy(drops)*y;
  N=normalize(N-delta*sign(basisDet)*.00019/max(abs(basisDet),1.e-8));
  float leather=(1.-metal)*(1.-smoothstep(.67,.91,rough));
  rough=mix(rough,max(.16,rough*.71),exposure*(.57+.43*leather));
  rough=mix(rough,.145,drops*.93);
  base*=1.-.17*exposure*(1.-metal);
  // Sparse handling residue beneath the guard. Fade individual ridges
  // into an uneven patch before they can turn into a moiré pattern.
  vec2 printCoord=(grain-vec2(.296,.187))*vec2(7.7,16.1);
  printCoord.x+=.126*sin(printCoord.y*2.7);
  float ridge=length(printCoord)+.089*sin(printCoord.x*2.36+printCoord.y);
  float frequency=ridge*61.;
  float fingerprint=(1.-smoothstep(.36,.97,ridge))*(.53+.47*cos(frequency)*(1.-smoothstep(.86,3.,fwidth(frequency))));
  rough+=metal*.11*fingerprint;

  // Inverse rigid view transform. Probe the actual lane to either side
  // of the hand, so the wall shades the sleeve nearest to it first.
  vec3 world=(point-view[3].xyz)*frame;
  vec3 normalWorld=N*frame;
  float aperture=textureLod(ambientMap,(world.xz+normalWorld.xz*1.32)/85.5,5.4).r;
  float up=.5+.5*dot(N,frame[1]);
  vec3 sky=mix(vec3(.135,.164,.224),vec3(.365,.57,.92),up);
  vec3 field=textureLod(lightField,world.xz/85.5,0.).rgb;
  sky*=mix(.72,1.09,field.r)*(.73+.27*weather.z)*skySpectrum();
  sky*=.79+.81*sideSky(normalWorld,world.xz,world.y);
  sky+=vec3(.37,.48,.63)*weather.w*(.15+.85*field.r)*(.49+.51*up);
  sky+=vec3(.074,.118,.18)*field.g*weather.z*(1.-.55*up);
  sky+=vec3(.25,.105,.034)*field.b*(1.24-.35*up);
  sky*=mix(vec3(.65,.6,.53),vec3(1.12,1.15,1.23),aperture);
  vec3 bounce=mix(vec3(.18,.12,.08),vec3(.36,.43,.55),up);
  vec3 lit=base*(.85*sky+(.49+.36*handSun)*bounce)*(1.-.7*metal);
  lit+=moonAt(world)*weather.z*handSun*moonSpectrum()*vec3(1.55,2.01,2.73)*response(L,V,N,base,rough,metal);
  lit+=.29*vec3(.69,.85,1.)*response(frame*normalize(vec3(-.3,.72,-.53)),V,N,base,rough,metal);
  if(weather.w>.003)lit+=weather.w*aperture*vec3(.56,.75,1.03)*response(frame*stormAxis.xyz,V,N,base,rough,metal);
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
    env+=vec3(.84,1.,1.19)*exp2(-54.*(1.-dot(reflected,L)))*handSun*weather.z;
    env+=vec3(.38,.45,.54)*weather.w*window;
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
    if(beacons[i].w<.02)source*=vec3(1.,.82,.64)*(.49+.51*smoothstep(.12,2.37,d2));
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
  lit+=drops*sky*(.012+.17*sq(max(0.,elevation)));
  return lit*(1.+.13*lunarShadow.z)*exposureGain.x;
}
