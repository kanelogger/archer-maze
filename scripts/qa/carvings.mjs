// Compile the CC0 Poly Haven glTF 1K sets. Run from the project root:
// node scripts/qa/carvings.mjs <folder containing the three unpacked sets>
// Offline dependencies only: sharp and meshoptimizer. No runtime loader.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const sharp = (await import(process.env.SHARP_MODULE || 'sharp')).default
const { MeshoptSimplifier: meshopt } = await import(process.env.MESHOPT_MODULE || 'meshoptimizer')
await meshopt.ready
const source = process.argv[2]
const width = 1536, height = 1024
const colour = Buffer.alloc(width * height * 4, 255)
const surface = Buffer.alloc(width * height * 4, 255)
const geometry = []
const sets = [
  ['gothic_statue', [[0, 0, 1024, 1024]], [12200]],
  ['lion_head', [[1024, 0, 512, 512]], [4800]],
  ['kite_shield', [[1024, 512, 312, 512], [1336, 512, 200, 512]], [1330, 830, 710]],
]
for (const [key, tiles, targets] of sets) {
  const dir = join(source, key)
  const gltf = JSON.parse(readFileSync(join(dir,key+'_1k.gltf')))
  const bin = readFileSync(join(dir,key+'.bin'))
  const view = i => {
    const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView]
    if (v.byteStride || a.sparse || ![5123,5126].includes(a.componentType)) throw Error('Unsupported glTF format')
    const ArrayType = a.componentType === 5123 ? Uint16Array : Float32Array
    return new ArrayType(bin.buffer,bin.byteOffset+(v.byteOffset??0)+(a.byteOffset??0),v.byteLength/ArrayType.BYTES_PER_ELEMENT)
  }
  for (const [id, [x,y,w,h]] of tiles.entries()) {
    const mat = gltf.materials[id], pbr = mat.pbrMetallicRoughness
    const channels = await Promise.all([pbr.baseColorTexture,pbr.metallicRoughnessTexture,mat.normalTexture].map(ref =>
      sharp(join(dir,gltf.images[gltf.textures[ref.index].source].uri)).removeAlpha().resize(w,h,{fit:'fill'}).raw().toBuffer()))
    const [albedo,arm,normal] = channels
    for (let row=0;row<h;row++) for (let col=0;col<w;col++) {
      const i=3*(row*w+col),j=4*((y+row)*width+x+col)
      colour[j]=albedo[i]
      colour[j+1]=albedo[i+1]
      colour[j+2]=albedo[i+2]
      colour[j+3]=Math.round(51+.8*arm[i])
      surface[j]=normal[i]
      surface[j+1]=normal[i+1]
      surface[j+2]=arm[i+1]
      surface[j+3]=128+(arm[i+2]>>1)
    }
  }
  const texels=[], faces=[]
  for (const node of gltf.nodes) {
    const m=gltf.meshes[node.mesh].primitives[0],t=node.translation??[0,0,0]
    if (node.rotation||node.scale)throw Error('Expected translation only')
    const pos=view(m.attributes.POSITION),norm=view(m.attributes.NORMAL),uv=view(m.attributes.TEXCOORD_0)
    const [ox,oy,w,h]=tiles[m.material]
    const index=Uint32Array.from(view(m.indices))
    const attributes=new Float32Array(pos.length/3*5)
    for(let k=0;k<pos.length/3;k++){
      attributes.set(norm.subarray(k*3,k*3+3),k*5)
      attributes.set(uv.subarray(k*2,k*2+2),k*5+3)
    }
    const [indices,error]=meshopt.simplifyWithAttributes(index,pos,3,attributes,5,[.033,.033,.033,.086,.086],null,
      targets[node.mesh]*3,.065,['Permissive','Regularize'])
    const unique=new Map()
    console.log(node.name,index.length/3,'to',indices.length/3,'error',error.toFixed(5))
    for (const i of indices) {
      if (!unique.has(i)) {
        const x=pos[3*i]+t[0], y=pos[3*i+1]+t[1], z=pos[3*i+2]+t[2]
        const tuple=[-x,y,z,-norm[i*3],norm[i*3+1],norm[i*3+2],
          (ox+uv[i*2]*w)/width,1-(oy+uv[i*2+1]*h)/height]
        const vals=tuple.map((v,j)=>Math.round((j<3?16000:32000)*v))
        if(vals.some(x=>!Number.isFinite(x)||Math.abs(x)>32767))throw Error('Out of range')
        unique.set(i,texels.length/8)
        texels.push(...vals)
      }
      faces.push(unique.get(i))
    }
  }
  const header=Buffer.alloc(8)
  header.writeUInt32LE(texels.length/8)
  header.writeUInt32LE(faces.length,4)
  geometry.push(header,Buffer.from(Int16Array.from(texels).buffer),Buffer.from(Uint16Array.from(faces).buffer))
}
writeFileSync('src/scene/meshes/carvings.bin',Buffer.concat(geometry))
const save=(data,name,options)=>sharp(data,{raw:{width,height,channels:4}}).webp({effort:6,...options}).toFile('public/art/'+name+'.webp')
await save(colour,'carvings',{quality:81,alphaQuality:71,smartSubsample:true})
await save(surface,'carvings-shape',{nearLossless:true,quality:47})
