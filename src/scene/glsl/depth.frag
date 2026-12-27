precision highp float;
varying vec2 tc;
varying vec2 actorCut;
varying vec3 pos;
uniform sampler2D albedo;
void main(){
  if(actorCut.x>.5 && pos.y<actorCut.y)discard;
  #if defined(IVY) || defined(FOLIAGE)
    if(texture2D(albedo,tc).a < .5) discard;
  #endif
  float depth=gl_FragCoord.z*255.;
  gl_FragColor=vec4(floor(depth)/255.,fract(depth),0.,1.);
}
