// Follow the long axis of each bent lamination. Integer frequencies close
// the grain around the shaft. Filter the finest rings as they turn away.
vec4 varnishedYew(sampler2D grain,vec2 uv){
  float knot=texture2D(grain,uv*vec2(1.,.19)).r;
  float axis=uv.x+.061*(knot-.32)+.008*sin(uv.y*4.6);
  float streak=texture2D(grain,vec2(3.*axis,.13*uv.y)).g;
  float angle=6.2831853*axis;
  float band=angle*9.+1.15*sin(angle*3.);
  float pixel=fwidth(band);
  float porous=sin(band)*(1.-smoothstep(.78,2.4,pixel));
  porous+=.49*sin(band*3.)*(1.-smoothstep(.33,.9,pixel));
  float latewood=smoothstep(.16,.44,streak+.13*porous);
  float value=.46+.77*knot+.24*latewood;
  vec3 fibres=mix(vec3(.81,.84,.94),vec3(.89,1.02,1.22),latewood);
  return vec4(value*fibres,.54-.19*latewood);
}
