// Cobblestone Floor 001. The surface scan spans 2.4 m with a fitted relief of
// 46.8 mm. Keep the slope when increasing the dressed stone size. The
// collision floor and free water surface both remain at world y = 0.
uniform sampler2D settRelief;

vec2 stoneReach(vec2 uv,vec2 gx,vec2 gy,vec3 V,float range,float wet) {
  #if QUALITY < 1
    return uv;
  #else
    float weight=(1.-smoothstep(4.8,11.,range))*smoothstep(.11,.36,V.y)*(1.-.82*wet*wet);
    if(weight<.014)return uv;
    vec2 duv=streets*V.xz*(weight*.0468/2.4)/max(.24,V.y);
    #if QUALITY >= 3
      const int samples=11;
    #elif QUALITY >= 2
      const int samples=7;
    #else
      const int samples=4;
    #endif
    const float stepHeight=.85/float(samples);
    float previous=.9;
    vec2 q=uv+.24*duv;
    for(int i=1;i<=samples;i++){
      q-=duv*stepHeight;
      float depth=textureGrad(settRelief,q,gx,gy).a*1.25-.25;
      float miss=.94-depth-stepHeight*float(i);
      if(miss<=0.){
        q+=duv*(stepHeight*sat(-miss/max(.0001,previous-miss)));
        break;
      }
      previous=miss;
    }
    return q;
  #endif
}

// Both the microfacet slope and the coarse slope below standing water
// use the same tangent frame. Filter high frequencies before reflection.
vec3 settNormal(vec2 encoded) {
  vec2 xy=(2.*encoded-1.)*streets;
  return normalize(vec3(xy.x,sqrt(max(.09,1.-dot(xy,xy))),xy.y));
}
