// The alpha channel of lightField is a world-locked survey of the paving.
// Keep this threshold curve in sync with wetnessAt() in core/StoneSurface.
float waterDepth(float bed) {
  return smoothstep(.55,.87,bed+.32*weather.x)*smoothstep(0.,.4,weather.x);
}

uniform int markCount;
uniform vec4 marks[16], markState[16];

// Two oscillations disperse behind an expanding front. The returned value
// is surface slope, so ripples refract the sky and lamps, never add light.
float waveSlope(float d,float r,float size) {
  float x=(d-r)/size;
  return x*exp2(-2.8*x*x)-.56*(x+1.57)*exp2(-3.9*sq(x+1.57));
}

// A jittered grid gives each drop room for its whole lifespan. Reseed
// only after the last wave has dissipated. All positions are in metres.
vec2 rainRings(vec2 p,float detail,float rain) {
  float tick=seconds*1.86+hash(floor(p)*.137);
  vec2 tile=floor(p)+floor(tick)*vec2(7.31,2.48);
  vec2 center=.26+.48*vec2(hash(tile),hash(tile+17.9));
  vec2 delta=fract(p)-center;
  float d=length(delta), age=fract(tick);
  float activeRain=smoothstep(0.,.17,rain-.87*hash(tile.yx+3.14));
  float width=.016+detail*.068;
  float slope=waveSlope(d,.237*sqrt(age),width)*smoothstep(0.,.075,age)*(1.-age);
  return delta*(activeRain*slope/max(d,.002));
}

// Water prints contact at the heel and the ball of the foot. Break up the
// sole at the welt and centre arch. Do not paint a solid dark boot icon.
float heelPrint(vec2 q,float side,float grit,float pixel) {
  q.x*=side;
  float front=1.-smoothstep(.9-pixel,1.05+pixel,length((q-vec2(.004,.061))/vec2(.068,.102)));
  float heel=1.-smoothstep(.82-pixel,1.05+pixel,length((q+vec2(.002,.086))/vec2(.054,.068)));
  float waist=(1.-smoothstep(.026,.048,abs(q.y+.025)))*(1.-smoothstep(.028,.042,abs(q.x-.016)));
  float welt=max(front,max(heel,.51*waist));
  float groove=sin(q.y*232.+58.*abs(q.x)+2.6*grit);
  return welt*(.74+.26*groove*(1.-pixel))*(.41+.59*grit);
}

// XY are the change in the free surface's slope. Z is water transferred
// onto a stone. W is the momentary trough beneath a planted foot.
vec4 disturbances(float pool,float range,float grit) {
  vec4 contact=vec4(0.);
  float near=1.-smoothstep(7.5,12.,range);
  if(near<=0.)return contact;
  float detail=1.-smoothstep(3.,10.,range);
  if(pool>.13 && weather.y>.008 && detail>0.){
    vec2 p=pos.xz*2.13;
    vec2 rings=rainRings(p,range*.014,weather.y);
    #if QUALITY >= 1
      if(weather.y>.31)rings+=rainRings(p.yx*1.41+7.,range*.025,weather.y-.31).yx;
    #endif
    contact.xy+=.169*detail*rings;
  }
  #if QUALITY >= 2
    const int markLimit=16;
  #elif QUALITY >= 1
    const int markLimit=8;
  #else
    const int markLimit=4;
  #endif
  for(int i=0;i<markLimit;++i){
    if(i>=markCount)break;
    vec2 delta=pos.xz-marks[i].xy;
    float d2=dot(delta,delta);
    if(d2>1.94)continue;
    vec4 m=markState[i];
    float age=m.x;
    if(age<1.35 && pool>.12 && m.y>.1) {
      float d=sqrt(d2);
      float radius=1.14*sqrt(age+.004)-.047;
      float wave=waveSlope(d,radius,.038+.024*age);
      wave*=smoothstep(0.,.04,age)*(1.-smoothstep(.17,1.35,age));
      contact.xy+=delta*(.25*m.y*wave/max(.005,d));
      contact.w+=m.y*(1.-smoothstep(.034,.18,d))*(1.-smoothstep(.05,.46,age));
    }
    if(d2<.088 && m.w!=0.){
      vec2 forward=marks[i].zw;
      vec2 q=vec2(dot(delta,vec2(forward.y,-forward.x)),dot(delta,forward));
      float pressure=heelPrint(q,m.w,grit,.035+.29*(1.-detail));
      contact.z=max(contact.z,m.z*pressure*(1.-smoothstep(.8,7.,age)));
    }
  }
  return contact*near;
}
