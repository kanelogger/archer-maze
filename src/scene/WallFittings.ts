import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Face } from '../core/Courtyard'
import { standards, visibleFaces } from '../core/Courtyard'
import type { Maze } from '../core/types'
import type { CarvingSite } from './Carvings'

// One float per side, indexed like the lantern fixtures on the same wall.
// A single batch covers the entire maze. Empty wall runs need no shader
// shadow lookup or alpha-blended decal.
export function wallFittings(maze: Maze, gates: readonly Face[], drains: Map<Face,number>, sites: CarvingSite[]) {
  const slots=new Int16Array(maze.walls.length).fill(-1)
  let count=0
  maze.walls.forEach((wall,i)=>{if(wall)slots[i]=count++})
  const data=new Float32Array(count*4)
  function place(face:Face,kind:number,offset=0) {
    const side=(Math.round(2*face.yaw/Math.PI)+4)%4
    data[slots[face.wall]*4+side]=kind*8192+Math.round((offset+2.25)*1000)
  }
  for(const plate of standards(visibleFaces(maze)))place(plate,1)
  for(const gate of gates)place(gate,2)
  for(const [face,x] of drains)place(face,3,x)
  for(const site of sites) {
    if(site.kind==='lion')place(site.face,4,drains.get(site.face))
    if(site.kind==='shield')place(site.face,5,site.roll)
  }
  return data
}

export function bindFittings(walls: Mesh, data:Float32Array) {
  if(data.length!==walls.thinInstanceCount*4)throw Error('Mismatched masonry instances')
  walls.thinInstanceSetBuffer('dressing',data,4,true)
}
