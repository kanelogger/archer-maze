import type { Scene } from '@babylonjs/core/scene'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import gate from './meshes/door.bin?url&inline'

// CC0 Large Castle Door, Tina / Poly Haven. scripts/qa/gate.mjs bakes the
// closed leaves, coordinate conversion and compressed vertex layout.
// The immutable template survives rematches, Babylon buffers do not.
let template: VertexData | undefined
let impact: Uint8Array
function unpack() {
  const bytes = Uint8Array.from(atob(gate.slice(gate.indexOf(',')+1)), c=>c.charCodeAt(0))
  const [count, length] = new Uint32Array(bytes.buffer,0,2)
  const values = new Int16Array(bytes.buffer,8,count*8)
  const positions = new Float32Array(count*3), normals = new Float32Array(count*3)
  const uvs = new Float32Array(count*2)
  for(let i=0;i<count;i++){
    const k=i*8
    positions[3*i]=values[k]/24000
    positions[3*i+1]=values[k+1]/10000
    positions[3*i+2]=values[k+2]/24000
    for(let j=0;j<3;j++)normals[3*i+j]=values[k+3+j]/31000
    uvs[i*2]=values[k+6]/31000
    uvs[i*2+1]=values[k+7]/31000
  }
  const data = new VertexData()
  data.positions = positions
  data.normals = normals
  data.uvs = uvs
  data.indices = new Uint16Array(bytes.buffer,8+count*16,length)
  impact=bytes.subarray(8+count*16+length*2)
  return data
}
export function gateContact(across:number, height:number) {
  template ??= unpack()
  const x=Math.floor((across/.905+1.04)*160/2.08)
  const y=Math.floor((height-.151)/1.006*80)
  if(x<0 || x>=160 || y<0 || y>=240)return
  const packed=impact[x+160*y]
  if(!packed)return
  return {metal:!!(packed&128), depth:.098+.86*((packed&127)-70)*.002}
}
export function gateMesh(scene:Scene) {
  const mesh=new Mesh('vault gates',scene)
  template ??= unpack()
  template.applyToMesh(mesh)
  return mesh
}
