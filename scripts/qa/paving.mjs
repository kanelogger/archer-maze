// Offline texture compiler for the 2K Poly Haven JPG set (CC0).
// node scripts/qa/paving.mjs <input dir> <output dir> [size]
// Requires sharp for decoding and WebP encoding, never needed by the game.
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
const sharp=(await import(process.env.SHARP_MODULE || 'sharp')).default
const [src,out,size='1536']=process.argv.slice(2)
const width=Number(size),height=width
const load=name=>sharp(join(src,name+'.jpg')).resize(width,height).removeAlpha().toColourspace('srgb').raw().toBuffer()
const [diffuse,relief,normal,arm]=await Promise.all(['Diffuse','Displacement','nor_gl','arm'].map(load))
const n=width*height, skin=Buffer.alloc(n*4), shape=Buffer.alloc(n*4)
const mean=(data,offset)=>{
  let sum=0
  for(let i=offset;i<data.length;i+=3)sum+=data[i]
  return sum/n
}
const nx=mean(normal,0), ny=mean(normal,1)
const ao=mean(arm,0)>32
// Fit physical height (m) to the measured tangent slopes at a 2.4 m pitch.
// Y reverses because V increases upwards while data rows run downwards.
let xx=0,xz=0,yy=0,yz=0
for(let i=width;i<n-width;i++){
  if(i%width===0||i%width===width-1)continue
  const j=i*3, z=normal[j+2]-127.5
  if(z<85)continue
  const dx=(relief[j+3]-relief[j-3])*width/(255*4.8)
  const dy=(relief[j-3*width]-relief[j+3*width])*width/(255*4.8)
  xx+=dx*dx; yy+=dy*dy
  xz-=dx*(normal[j]-nx)/z; yz-=dy*(normal[j+1]-ny)/z
}
console.log(src,{nx,ny,ao,heightX:xz/xx,heightY:yz/yy})
const byte=x=>Math.max(0,Math.min(255,Math.round(x)))
for(let i=0;i<n;i++){
  const j=3*i,k=4*i
  skin[k]=diffuse[j]
  skin[k+1]=diffuse[j+1]
  skin[k+2]=diffuse[j+2]
  skin[k+3]=ao?arm[j]:255
  // Zero mean tangent components keep specular from drifting to one side.
  shape[k]=byte(127.5+normal[j]-nx)
  shape[k+1]=byte(127.5+normal[j+1]-ny)
  shape[k+2]=arm[j+1]
  shape[k+3]=byte(51+relief[j]*.8)
}
const encode=(data,name,options)=>sharp(data,{raw:{width,height,channels:4}})
  .webp({effort:6,...options}).toFile(join(out,name+'.webp'))
mkdirSync(out,{recursive:true})
await Promise.all([
  encode(skin,'setts',{quality:81,alphaQuality:68,smartSubsample:true}),
  encode(shape,'setts-relief',{nearLossless:true,quality:48}),
])
