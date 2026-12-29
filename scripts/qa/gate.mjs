// One-off art build. Supply the directory containing the 1K release of
// Poly Haven's Large Castle Door (Tina, CC0), and sharp for texture packing.
// The game itself needs neither this script, the authoring files nor sharp.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const sharp = (await import(process.env.SHARP_MODULE || 'sharp')).default
const dir = process.argv[2] ?? 'output/lab/assets'
const gltf=JSON.parse(readFileSync(join(dir,'large_castle_door_1k.gltf'),'utf8'))
const bin=readFileSync(join(dir,'large_castle_door.bin'))
function data(index) {
  const a=gltf.accessors[index]
  const view=gltf.bufferViews[a.bufferView]
  if(view.byteStride || a.sparse)throw Error('Unexpected interleaving')
  const Type=a.componentType===5123?Uint16Array:Float32Array
  return new Type(bin.buffer,bin.byteOffset+(view.byteOffset||0)+(a.byteOffset||0),view.byteLength/Type.BYTES_PER_ELEMENT)
}
const points=[],triangles=[]
// Close both leaves on the jambs. Convert from right- to left-handed space,
// retaining bracket and hinge depth, and remove inward-facing triangles.
for (const node of gltf.nodes) {
  const mesh=gltf.meshes[node.mesh].primitives[0]
  const pos=data(mesh.attributes.POSITION),n=data(mesh.attributes.NORMAL),uv=data(mesh.attributes.TEXCOORD_0)
  const indices=data(mesh.indices)
  const offset=node.translation??[0,0,0]
  const map=new Map()
  function vertex(k) {
    if (map.has(k)) return map.get(k)
    const p=3*k
    const values=[-(pos[p]+offset[0]+.044224), pos[p+1]+offset[1], pos[p+2]+offset[2],
      -n[p],n[p+1],n[p+2],uv[2*k],1-uv[2*k+1]]
    const row=values.map((v,i)=>Math.round(v*([24000,10000,24000][i]||31000)))
    if(row.some(v=>v < -32768 || v>32767))throw Error('Position or UV out of range')
    const id=points.length/8
    map.set(k,id)
    points.push(...row)
    return id
  }
  for(let i=0;i<indices.length;i+=3) {
    const a=indices[i],b=indices[i+1],c=indices[i+2]
    const z=(pos[b*3]-pos[a*3])*(pos[c*3+1]-pos[a*3+1])-(pos[b*3+1]-pos[a*3+1])*(pos[c*3]-pos[a*3])
    if(z<-.00001 && Math.max(n[a*3+2],n[b*3+2],n[c*3+2])<-.5)continue
    triangles.push(vertex(a),vertex(b),vertex(c))
  }
}
const head=Buffer.alloc(8)
head.writeUInt32LE(points.length/8)
head.writeUInt32LE(triangles.length,4)
const get=name=>sharp(join(dir,'large_castle_door_'+name+'_1k.jpg')).removeAlpha().raw().toBuffer()
const [base,arm,normal]=await Promise.all(['diff','arm','nor_gl'].map(get))
// Rasterize the same indexed triangles once for impact sampling, parallel
// to the doors. A byte stores 2 mm of relief per increment plus the
// metal bit. The runtime never reads back pixels from a browser or GPU.
const width=160,height=240
const contact=Buffer.alloc(width*height)
const zBuffer=new Float32Array(width*height).fill(-1)
const vertex=i=>({
  x:(points[i*8]/24000+1.04)*width/2.08,y:points[i*8+1]*height/30000,
  z:points[i*8+2]/24000,u:points[i*8+6]/31000,v:1-points[i*8+7]/31000,
})
for(let i=0;i<triangles.length;i+=3) {
  const p=vertex(triangles[i]),q=vertex(triangles[i+1]),r=vertex(triangles[i+2])
  const det=(q.y-r.y)*(p.x-r.x)+(r.x-q.x)*(p.y-r.y)
  if(Math.abs(det)<1e-8)continue
  const minX=Math.max(0,Math.floor(Math.min(p.x,q.x,r.x)))
  const maxX=Math.min(width,Math.ceil(Math.max(p.x,q.x,r.x)))
  const minY=Math.max(0,Math.floor(Math.min(p.y,q.y,r.y)))
  const maxY=Math.min(height,Math.ceil(Math.max(p.y,q.y,r.y)))
  for(let y=minY;y<maxY;y++)for(let x=minX;x<maxX;x++){
    const a=((q.y-r.y)*(x+.5-r.x)+(r.x-q.x)*(y+.5-r.y))/det
    const b=((r.y-p.y)*(x+.5-r.x)+(p.x-r.x)*(y+.5-r.y))/det
    const c=1-a-b
    if(Math.min(a,b,c)<-.000001) continue
    const z=p.z*a+q.z*b+r.z*c,k=x+y*width
    if(z<zBuffer[k])continue
    zBuffer[k]=z
    const u=Math.round((a*p.u+b*q.u+c*r.u)*1023)
    const v=Math.round((a*p.v+b*q.v+c*r.v)*1023)
    const metal=arm[3*(u+v*1024)+2]>111
    contact[k]=Math.max(1,Math.min(127,Math.round(z*500+70)))+(metal?128:0)
  }
}
writeFileSync('src/scene/meshes/door.bin',Buffer.concat([head,Buffer.from(Int16Array.from(points).buffer),
  Buffer.from(Uint16Array.from(triangles).buffer),contact]))
const detail=Buffer.alloc(1024*1024*4)
for(let i=0;i<1024**2;i++) {
  const j=i*3
  const ao=.53+.47*arm[j]/255
  for(let k=0;k<3;k++) base[j+k]=Math.round(base[j+k]*ao)
  detail[4*i]=normal[j]
  detail[4*i+1]=normal[j+1]
  detail[4*i+2]=arm[j+1]
  detail[4*i+3]=Math.round(127.5+.50*arm[j+2])
}
for (const [name,b,channels] of [['door',base,3],['door-detail',detail,4]]) {
  await sharp(b,{raw:{width:1024,height:1024,channels}}).webp({quality:93,alphaQuality:85,smartSubsample:true}).toFile('public/art/'+name+'.webp')
}
console.log('Vertex count',points.length/8,'triangles',triangles.length/3)
