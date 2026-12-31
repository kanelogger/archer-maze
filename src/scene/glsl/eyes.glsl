// Optical coordinates are in millimetres in the unstretched head frame.
// Keep the pupil separate from the eyelid mesh so a glance disappears
// behind the lid rather than stretching the iris during a blink.
varying vec4 eyeBasis;
varying vec4 irisColor;
varying float irisResponse;
varying vec3 portrait;

// The moon depth atlas covers whole corridors. Resolve the hood overhang,
// eye sockets and the top edge of the veil here in head-local millimetres.
float hoodAperture(){
  vec2 f=vec2(abs(portrait.x),portrait.y);
  float temple=smoothstep(43.,92.,f.x);
  float brim=smoothstep(7.,61.,f.y+17.*temple);
  // Echo the rolled nose bridge of the actual veil. The soft penumbra
  // leaves room for the individual rise and pull of each knot.
  float cheek=portrait.x/113.;
  float seam=-22.+20.*exp(-sq(3.6*cheek))+6.*cheek+3.3*sin(6.1*cheek+.65);
  float veil=1.-smoothstep(-4.,9.,f.y-seam);
  float orbit=exp2(-sq((f.x-35.)/24.)-sq((f.y-10.)/13.));
  float lining=1.-.979*smoothstep(68.,101.,f.x+.097*f.y+.0024*f.y*f.y);
  return lining*(.86-.52*brim-.16*orbit)*(1.-.48*temple)*(1.-.38*veil);
}

// Bind the photographed skin in the undeformed head frame. The moving
// cornea must never pick up a second, stationary iris from the albedo.
// Use the skin below the lashes for the closing lids and the far temples.
vec2 skinUV(bool lid){
  vec2 f=portrait.xy;
  float side=sign(f.x);
  float x=abs(f.x);
  float ux=min(x,54.)+.53*max(0.,x-54.);
  float v=.391+(f.y-6.6)*.0144;
  // Continue the grain past the brows and temples. A clamped sample
  // would smear the last row or column all the way into the hood.
  if(ux>64.4)ux=64.4-(ux-64.4)*.46;
  if(v>.965)v=.965-.71*(v-.965);
  if(v<.045)v=.045+.48*(.045-v);
  vec2 edge=vec2((x-35.)/23.,(f.y-6.6)/8.);
  float lidZone=1.-smoothstep(.93,1.4,length(edge));
  if(lid){
    // Follow the flattened outer row back to the same patch of skin as
    // the socket. The moving rows always sample clear of the baked eye.
    float row=(tc.y-.545)/(.77*.107)+.5;
    lidZone=mix(1.,lidZone,smoothstep(.45,.94,row));
  }
  v=mix(v,.128+.006*f.y,lidZone);
  // The outer chart is blended in pigment space, never across the photographed brow.
  return clamp(vec2(.504+side*ux*.00732,v),.017,.983);
}

vec3 complexion(vec3 sampleColor){
  vec2 f=vec2(abs(portrait.x),portrait.y);
  // Keep the grain at the hairline, then damp the photographed eyebrows
  // where the animated brow's own strands pass over the skin.
  float h=dot(sampleColor,vec3(.27,.62,.11));
  // Approximate shallow diffusion with successively broader mip levels.
  // The epidermal variation stays visible in the short wavelengths.
  vec2 coord=skinUV(tc.x>3.5);
  float minLod=.5*log2(max(1.,dot(fwidth(coord)*vec2(1024.,512.),fwidth(coord)*vec2(1024.,512.))));
  vec3 narrow=textureLod(albedo,coord,max(minLod,1.10)).rgb;
  vec3 broad=textureLod(albedo,coord,max(minLod,3.04)).rgb;
  sampleColor=mix(sampleColor,narrow,vec3(.46,.32,.22));
  sampleColor=mix(sampleColor,broad,vec3(.23,.086,.05));
  vec2 tile=abs(fract((portrait.xy*vec2(.0149,.039)+vec2(.5,.41))*.5)*2.-1.);
  vec3 edgeSkin=texture2D(albedo,vec2(.276,.845)+tile*vec2(.415,.122)).rgb;
  float outside=max(smoothstep(52.,65.,f.x),smoothstep(29.,43.,f.y));
  sampleColor=mix(sampleColor,edgeSkin,outside);
  float brow=exp2(-sq((f.y-17.)/7.)-sq((f.x-39.)/28.));
  vec3 detail=clamp(sampleColor/vec3(.747,.506,.393),.42,1.31);
  detail=mix(detail,vec3(1.),.43*brow);
  float bridge=exp2(-sq(f.x/8.)-sq((f.y-7.)/13.));
  float crease=exp2(-sq((f.x-36.)/21.)-sq((f.y-13.)/4.));
  // A shallow orbital trough follows the lower lid. Break the symmetry
  // of the cheek tint using the actual photographed pigmentation.
  float span=(f.x-35.)/19.;
  float trough=exp2(-sq((f.y+2.3-3.8*span*span)/2.2)-sq(span));
  float cheek=exp2(-sq((f.x-46.)/21.)-sq((f.y+7.)/8.));
  detail*=1.+.12*bridge-.19*crease-.16*trough;
  detail+=vec3(.079,-.021,-.024)*cheek*(.46+h);
  float u=sat((f.x-12.)/59.);
  float row=sat((tc.y-.545)/(.77*.16)+.5);
  vec2 browUV=vec2(.506+sign(portrait.x)*(.065+.384*u),.452+.15*row+.071*sin(2.78*u));
  vec3 strand=texture2D(albedo,browUV).rgb;
  float density=smoothstep(.14,.42,strand.g);
  float comb=f.x*3.73-f.y*(.92+2.32*u)+11.*strand.g;
  float hair=.75+.25*h+.47*density+.244*sin(comb)*(1.-smoothstep(.83,4.,fwidth(comb)));
  float pore=texture2D(albedo,vec2(.32,.805)+.048*sin(.111*portrait.xy+.244*portrait.yx)).g;
  float stress=exp2(-sq((f.x-10.-.11*f.y)/2.2)-sq((f.y-16.)/8.6));
  detail*=1.-.114*stress+.047*(pore-.46);
  return mix(detail,vec3(hair),portrait.z);
}

vec3 eyePigment(vec3 sclera){
  vec2 q=eyeBasis.xy-eyeBasis.zw;
  float r=length(q);
  float pixel=max(.11,.57*length(fwidth(q)));
  float outer=irisColor.a;
  float limb=1.-smoothstep(outer-pixel,outer+pixel,r);
  vec3 viewDir=normalize(shadingEye()-pos);
  vec3 normalDir=normalize(norm);
  vec3 mirrored=reflect(-viewDir,normalDir);
  float openSky=textureLod(ambientMap,(pos.xz+mirrored.xz*2.8)/85.5,5.4).r;
  // The pupil responds to the lane's illumination, not the view angle
  // of each fragment on the curved cornea.
  float exposure=textureLod(ambientMap,(pos.xz+moon.xz*2.8)/85.5,5.4).r;
  float pupilSize=outer*(.604-.105*exposure+.055*lunarShadow.z-.248*irisResponse);
  float pupil=1.-smoothstep(pupilSize-pixel,pupilSize+pixel,r);
  float direction=atan(q.y,q.x+.0001);
  float phase=irisColor.a*13.+sign(portrait.x)*1.7;
  float fibres=sin(31.*direction+.9*r+phase)+.57*sin(61.*direction-.78*r-phase);
  float ripple=.08*fibres*(1.-smoothstep(.13,.62,pixel));
  float edge=1.-.66*smoothstep(.70*outer,outer,r);
  float ruff=.705*outer+.18*sin(9.*direction+phase)+.094*sin(17.*direction);
  float ring=exp2(-sq((r-ruff)/(.48+pixel)));
  float crypt=exp2(-sq((r-.88*outer)/.31))*.12;
  vec3 iris=irisColor.rgb*(.885+ripple-.045*q.y-crypt)*edge;
  iris+=vec3(.068,.036,.012)*ring*(1.-smoothstep(.36,1.9,pixel));
  // Cool sky reflected in the wet surface, warmer corners, and shadow
  // cast by the upper lash. The shadow stays with the opening as the
  // iris moves across it.
  float side=sign(portrait.x);
  float across=side*eyeBasis.x/16.25;
  float corners=smoothstep(.42,1.,abs(across));
  vec3 white=mix(sclera,vec3(.342,.34,.357),.74);
  white=mix(white,vec3(.39,.251,.215),corners*(.58-.29*across));
  float duct=1.-smoothstep(-.98,-.705,across);
  float vein=abs(sin(eyeBasis.y*2.74+eyeBasis.x*.47+.97*sin(eyeBasis.x*1.69)+phase));
  white*=1.-vec3(.027,.11,.13)*corners*(1.-smoothstep(.06,.4,vein))*(1.-smoothstep(.17,.43,pixel));
  // Use the same curved margins as the corneal mesh. Its UV remains
  // fixed during a blink so the bright waterline disappears under the lid.
  float rise=(tc.y-.545)/(.77*.065)+.5;
  float lid=1.-.57*smoothstep(.42,.94,rise)-.26*corners-.16*(1.-smoothstep(.05,.23,rise));
  white=mix(white,vec3(.57,.294,.255),duct);
  vec3 pigment=lid*mix(white, mix(iris,vec3(.049,.04,.037),pupil), limb);
  float irisRim=exp2(-sq((r-.811*outer)/1.37));
  pigment+=irisRim*max(0.,-q.y)*vec3(.0047,.0034,.0018);
  float crease=exp2(-sq((rise-.73)/.238))*(1.-corners);
  pigment*=1.-.22*crease;
  // The highlight slides across the cornea with the viewpoint. Remove
  // the skull's outward cant before projecting the narrow sky opening.
  vec3 tangent=vec3(normalDir.z,0.,-normalDir.x);
  vec2 pan=vec2(dot(viewDir,tangent)+side*.33,viewDir.y);
  // Reflect one coherent opening across both eyes. Its foreshortening
  // and the upper lid crop differ on the near and far cornea.
  float facing=sat(dot(normalDir,viewDir));
  float lateral=dot(moon,tangent);
  vec2 skyCentre=vec2(1.9*lateral,1.21+1.44*moon.y);
  vec2 strip=q+.37*eyeBasis.zw-skyCentre-2.7*pan;
  strip.y+=strip.x*(.15*lateral+.085*side);
  float glint=length(strip*vec2(.91-.24*facing,1.21));
  float detail=1.-smoothstep(.64,2.65,pixel);
  float sparkle=1.-smoothstep(.82-pixel,.82+pixel,glint);
  float meniscus=exp2(-sq((rise-.125)/(.035+.041*pixel)))*(1.-corners);
  float reflected=smoothstep(-.14,.68,mirrored.y)*exp2(-.11*sq(r));
  float lash=1.-smoothstep(.67,.91,rise);
  float water=exp2(-sq((rise-.3)/.113))*exp2(-sq((across+.83)/.089));
  float light=detail*(.42+.58*openSky+.26*weather.w)*(.42+.58*facing)*
              (.72*sparkle*lash+.31*meniscus+.23*reflected+.44*water);
  vec3 glintLight=mix(vec3(.89,.94,1.),vec3(1.,.58,.34),.62*lunarShadow.z);
  return mix(pigment,glintLight,min(.79,light));
}
