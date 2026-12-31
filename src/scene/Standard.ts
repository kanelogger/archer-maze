import { ARROW_RADIUS, STEP } from '../config/balance'
import { gongDepth, type Gong } from '../core/Courtyard'
import { clamp, distanceSq } from '../core/math'
import { stepIndex } from '../core/Footing'
import { contactDelay } from '../core/slashTiming'
import type { Actor, GameEvent, Vec3 } from '../core/types'

// The old hem and the embroidered threads use exactly the same rest UVs.
// Five warp strips and eight horizontal rows carry the broader movement.
// The fine pleats are retained in the original mesh, including the torn V.
export const cols=5,rows=8
const width=.89,height=1.84,top=3.34,depth=.078
const count=cols*rows*3, fixed=count-cols*3
const rest=new Float32Array(count)
const edges:number[]=[]
for(let j=0;j<rows;j++){
  for(let i=0;i<cols;i++){
    const k=(j*cols+i)*3
    rest[k]=(i/(cols-1)-.5)*width
    rest[k+1]=top-(1-j/(rows-1))*height
    rest[k+2]=depth
    // Keep the rail at the top still. Allow bias stretch along the
    // diagonals so that shear doesn't lock out the longitudinal folds.
    if(i)edges.push(k-3,k,width/(cols-1),.89)
    if(j)edges.push(k-cols*3,k,height/(rows-1),.98)
    if(i&&j){
      const diagonal=Math.hypot(width/(cols-1),height/(rows-1))
      edges.push(k-(cols+1)*3,k,diagonal,.29,k-cols*3,k-3,diagonal,.29)
    }
  }
}

export interface Slit {
  readonly u:number
  readonly v:number
  readonly tilt:number
  readonly span:number
  readonly radius:number
  readonly born:number
  readonly sign:number
}

export function linen(u:number,v:number):[number,number,number] {
  const hem=.19*Math.abs(u*2-1)+.026*Math.sin(47*u)+.012*Math.sin(99*u)
  return [u-.5,v-.5+(1-v)*hem,.012*Math.cos(u*23+v*1.5)+.018*Math.sin(11*u)]
}

export class Standard {
  readonly p=rest.slice()
  readonly prev=rest.slice()
  private readonly nx:number
  private readonly nz:number
  readonly at:Vec3
  private readonly phase:number
  tears:readonly Slit[]=[]
  private active=0

  constructor(private readonly plate:Gong) {
    this.nx=Math.sin(plate.yaw)
    this.nz=Math.cos(plate.yaw)
    this.at={x:plate.x-(gongDepth-depth)*this.nx,y:2.42,z:plate.z-(gongDepth-depth)*this.nz}
    this.phase=this.at.x*.389+this.at.z*.219
  }

  // These roughly equal areas are solved at 60 Hz alongside the boots and
  // flying shafts. No dependence on visibility, frame rate or camera pose.
  integrate(time:number,windX:number,windZ:number,rain:number) {
    const p=this.p,prev=this.prev
    const across=windX*this.nz-windZ*this.nx
    const pressure=windX*this.nx+windZ*this.nz
    const drag=.965-.033*rain
    const angle=2.56*time+this.phase
    const lift=.32+.33*pressure
    for(let j=0;j<rows-1;j++){
      const gust=Math.sin(angle+j*.73)
      const sway=(across*.42+gust*.64)*(1-.36*rain)
      for(let i=0;i<cols;i++) {
        const k=(j*cols+i)*3
        const x=p[k],y=p[k+1],z=p[k+2]
        const wave=Math.sin(angle*1.62+.61*j+1.42*i-.34*across)
        p[k]+=drag*(x-prev[k])+STEP*STEP*(sway+(rest[k]-x)*3.1)
        p[k+1]+=drag*(y-prev[k+1])-STEP*STEP*9.81
        p[k+2]+=drag*(z-prev[k+2])+STEP*STEP*((lift+.71*wave+.42*gust)*(1-.4*rain)+(depth-z)*5.3)
        prev[k]=x
        prev[k+1]=y
        prev[k+2]=z
      }
    }
    this.solve()
    this.solve()
    if(this.active>0){
      this.solve()
      this.active--
    }
    for(let i=0;i<fixed;i+=3) {
      // Stop the folds against the wall and reserve the depth of the
      // pleating. Slightly damp the rebound when heavy with rain.
      if(p[i+2]<.04) {
        prev[i+2]=.04-(prev[i+2]-.04)*(.27-.16*rain)
        p[i+2]=.04
      }
    }
  }

  private solve() {
    const p=this.p
    for(let i=edges.length-4;i>=0;i-=4){
      const a=edges[i],b=edges[i+1]
      if(a>=fixed)continue
      const dx=p[b]-p[a],dy=p[b+1]-p[a+1],dz=p[b+2]-p[a+2]
      const distance=Math.sqrt(dx*dx+dy*dy+dz*dz+.0000001)
      const k=(1-edges[i+2]/distance)*edges[i+3]*(b>=fixed?1:.5)
      p[a]+=dx*k
      p[a+1]+=dy*k
      p[a+2]+=dz*k
      if(b>=fixed)continue
      p[b]-=dx*k
      p[b+1]-=dy*k
      p[b+2]-=dz*k
    }
  }

  private push(x:number,y:number,swipe:number,normal:number,radius:number) {
    const {p,prev}=this
    for(let i=0;i<fixed;i+=3) {
      const dx=x-p[i],dy=y-p[i+1]
      const q=Math.max(0,1-(dx*dx+dy*dy)/(radius*radius))
      const force=STEP*q*q
      prev[i]-=swipe*force
      prev[i+1]-=Math.abs(normal)*force*.29
      prev[i+2]-=normal*force
    }
    this.active=22
  }

  windFrom(a:Actor) {
    if(!a.hp || stepIndex(a)<0 || distanceSq(this.at,a)>1.41**2)return
    const x=a.x-this.at.x,z=a.z-this.at.z
    const dist=this.nx*x+this.nz*z
    if(dist<=0 || dist>1.3)return
    const across=this.nz*a.vx-this.nx*a.vz
    const speed=Math.min(1,Math.hypot(a.vx,a.vz)/23)
    this.push(x*this.nz-z*this.nx,a.y+a.height*.78,
      across*.021,.69*speed*(1-dist/1.3),1.24)
  }

  toll(e:GameEvent) {
    if(distanceSq(e,this.plate)<.58**2)this.push(0,1.56,0,3.43,.91)
  }

  // Invert the drape in a few steps so a split follows the struck yarn,
  // even if the hem has already swung across the wall.
  sample(u:number,v:number,k:number) {
    const x=clamp(u,0,.999999)*(cols-1),y=clamp(v,0,.999999)*(rows-1)
    const a=Math.floor(x),b=Math.floor(y),dx=x-a,dy=y-b
    const i=(a+b*cols)*3+k,j=i+cols*3
    const p=this.p
    return ((p[i]-rest[i])*(1-dx)+(p[i+3]-rest[i+3])*dx)*(1-dy)+
      ((p[j]-rest[j])*(1-dx)+(p[j+3]-rest[j+3])*dx)*dy
  }

  private locate(x:number,y:number,along:number,rise:number) {
    let u=.5+x/width,v=1-(top-y)/height
    for(let n=0;n<5;n++){
      const anchor=linen(clamp(u,0,1),0)
      const h=height*(.5-anchor[1])
      const d=ARROW_RADIUS-depth-linen(clamp(u,0,1),v)[2]-this.sample(u,v,2)
      u=.5+(x+d*along-this.sample(u,v,0))/width
      v=1-(top-y-d*rise+this.sample(u,v,1))/h
    }
    if(u<0||u>1||v<0||v>1)return
    return {u,v}
  }

  // Retain actual cuts. Reusing a hole still shakes the surrounding cloth,
  // but has no fresh threads to break. Share immutable lists with the rewind.
  private split(x:number,y:number,cut:Slit) {
    this.push(x,y,cut.sign*cut.span*4.7,-.66-cut.radius*25,.48)
    for(const old of this.tears){
      if((old.u-cut.u)**2+4*(old.v-cut.v)**2<.013**2 && old.span>=cut.span*.93)return
    }
    if(this.tears.length>=40)return
    this.tears=[...this.tears,cut]
    return {x:this.at.x+x*this.nz,y,z:this.at.z-x*this.nx}
  }

  pierce(e:GameEvent,time:number) {
    if(e.type!=='impact'||!e.incoming||e.y===undefined||e.y<1.28||e.y>3.5||e.plaza!==undefined)return
    const x=e.x-this.at.x,z=e.z-this.at.z
    if(Math.abs(x*this.nx+z*this.nz+depth-ARROW_RADIUS)>.007)return
    const v=e.incoming,normal=-(v.x*this.nx+v.z*this.nz)
    if(normal<4.4)return
    const along=(v.x*this.nz-v.z*this.nx)/normal
    const lateral=x*this.nz-z*this.nx
    if(Math.abs(lateral)>.85+.27*Math.abs(along))return
    const site=this.locate(lateral,e.y,along,v.y/normal)
    if(!site)return
    const f=clamp(normal/46,.12,1)
    const sign=((e.flight?.id??0)+e.actor)%2===0?1:-1
    return this.split(lateral,e.y,{...site,tilt:sign*.29+.94*Math.atan(along),
      span:.036+.059*f,radius:.009+.017*f,born:time-(1-(e.arrival??1))*STEP,sign})
  }

  slice(e:GameEvent,a:Actor,time:number) {
    if(e.type!=='slash'||e.yaw===undefined||distanceSq(e,this.at)>1.33**2)return
    const x=e.x-this.at.x,z=e.z-this.at.z
    const d=x*this.nx+z*this.nz
    if(d<.12||d>1.21)return
    const yaw=e.yaw-this.plate.yaw
    if(Math.cos(yaw)>-.43)return
    // The physical steel is shorter than the combat cone. Require a
    // near, front-facing sweep at the height of the moving wrist.
    const side=e.side??1
    const hit=clamp(x*this.nz-z*this.nx-.59*d*Math.tan(yaw),-.69,.69)
    const level=a.y+1.22*a.scale+side*.26*hit
    if(level<1.42||level>top)return
    const site=this.locate(hit,level,0,0)
    if(!site)return
    const age=contactDelay(e,e.yaw,side,this.at)
    return this.split(hit,level,{...site,tilt:side*1.18,
      span:.154+.084*(1-d),radius:.014,born:time+age,sign:side})
  }

  pack(data:Uint8Array,slot:number,alpha:number) {
    // High and low bytes are interpolated independently. This gives us
    // smooth submillimetre movement without requiring float filtering.
    for(let i=0;i<count;i+=3){
      const n=4*((slot*rows+Math.floor(i/(cols*3)))*cols*2+i/3%cols)
      for(let k=0;k<3;k++){
        const j=i+k
        const d=this.prev[j]+(this.p[j]-this.prev[j])*alpha-rest[j]
        const encoded=clamp(Math.round(32768+d*65536),0,65535)
        data[n+k]=encoded>>8
        data[n+cols*4+k]=encoded&255
      }
    }
  }

  capture() {
    return {p:this.p.slice(),prev:this.prev.slice(),active:this.active,tears:this.tears}
  }
  reset(saved?:ReturnType<Standard['capture']>) {
    this.p.set(saved?.p??rest)
    this.prev.set(saved?.prev??rest)
    this.tears=saved?.tears??[]
    this.active=saved?.active??0
  }
}
