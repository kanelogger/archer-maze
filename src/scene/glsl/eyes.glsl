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
  // Echo the rolled nose bridge of the actual veil. The soft penumbra
  // leaves room for the individual rise and pull of each knot.
  float cheek=portrait.x/113.;
  float seam=-22.+20.*exp(-sq(3.6*cheek))+6.*cheek+3.3*sin(6.1*cheek+.65);
  float veil=1.-smoothstep(-4.,9.,f.y-seam);
  float orbit=exp2(-sq((f.x-35.)/24.)-sq((f.y-10.)/13.));
  return (.86-.52*brim-.16*orbit)*(1.-.48*temple)*(1.-.38*veil);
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
  if(lid){
    // Follow the flattened outer row back to the same patch of skin as
    // the socket. The moving rows always sample clear of the baked eye.
    float row=(tc.y-.545)/(.77*.107)+.5;
    lidZone=mix(1.,lidZone,smoothstep(.45,.94,row));
  }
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
  // A shallow orbital trough follows the lower lid. Break the symmetry
  // of the cheek tint using the actual photographed pigmentation.
  float span=(f.x-35.)/19.;
  float trough=exp2(-sq((f.y+2.3-3.8*span*span)/2.2)-sq(span));
  float cheek=exp2(-sq((f.x-46.)/21.)-sq((f.y+7.)/8.));
  detail*=1.+.12*bridge-.19*crease-.16*trough;
  detail+=vec3(.079,-.021,-.024)*cheek*(.46+h);
  float comb=f.x*3.5-f.y*1.5+7.*h;
  float hair=.92+.31*h+.19*sin(comb)*(1.-smoothstep(1.,4.,fwidth(comb)));
  return mix(detail,vec3(hair),portrait.z);
}

vec3 eyePigment(vec3 sclera){
  vec2 q=eyeBasis.xy-eyeBasis.zw;
  float r=length(q);
  float pixel=max(.11,.57*length(fwidth(q)));
  float outer=irisColor.a;
  float limb=1.-smoothstep(outer-pixel,outer+pixel,r);
  vec3 viewDir=normalize(cameraPosition-pos);
  vec3 normalDir=normalize(norm);
  vec3 mirrored=reflect(-viewDir,normalDir);
  float openSky=textureLod(ambientMap,(pos.xz+mirrored.xz*2.8)/85.5,5.4).r;
  // The pupil responds to the lane's illumination, not the view angle
  // of each fragment on the curved cornea.
  float exposure=textureLod(ambientMap,(pos.xz+moon.xz*2.8)/85.5,5.4).r;
  float pupilSize=outer*(.615-.085*exposure);
  float pupil=1.-smoothstep(pupilSize-pixel,pupilSize+pixel,r);
  float direction=atan(q.y,q.x+.0001);
  float phase=irisColor.a*13.+sign(portrait.x)*1.7;
  float fibres=sin(31.*direction+.9*r+phase)+.57*sin(61.*direction-.78*r-phase);
  float ripple=.08*fibres*(1.-smoothstep(.13,.62,pixel));
  float edge=1.-.56*smoothstep(.73*outer,outer,r);
  float ruff=.705*outer+.18*sin(9.*direction+phase)+.094*sin(17.*direction);
  float ring=exp2(-sq((r-ruff)/(.48+pixel)));
  vec3 iris=irisColor.rgb*(1.01+ripple-.038*q.y)*edge;
  iris+=vec3(.068,.036,.012)*ring*(1.-smoothstep(.36,1.9,pixel));
  // Cool sky reflected in the wet surface, warmer corners, and shadow
  // cast by the upper lash. The shadow stays with the opening as the
  // iris moves across it.
  float side=sign(portrait.x);
  float across=side*eyeBasis.x/18.6;
  float corners=smoothstep(.42,1.,abs(across));
  vec3 white=mix(sclera,vec3(.49,.51,.536),.59);
  white=mix(white,vec3(.46,.29,.26),corners*(.55-.27*across));
  // Use the same curved margins as the corneal mesh. Its UV remains
  // fixed during a blink so the bright waterline disappears under the lid.
  float rise=(tc.y-.545)/(.77*.065)+.5;
  float lid=1.-.49*smoothstep(.46,.94,rise)-.14*corners;
  vec3 pigment=lid*mix(white, mix(iris,vec3(.049,.04,.037),pupil), limb);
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
  float light=detail*(.5+.5*openSky)*(.42+.58*facing)*
              (.86*sparkle*lash+.16*meniscus+.11*reflected);
  return mix(pigment,vec3(.89,.94,1.),min(.79,light));
}
