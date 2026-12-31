import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { ARROW_RADIUS, WALL_HEIGHT } from '../config/balance'
import { standards, visibleFaces, type Face } from '../core/Courtyard'
import { distanceSq, forward, rng } from '../core/math'
import type { Maze, Vec2, Vec3 } from '../core/types'
import { Batch } from './Batch'
import type { Lighting } from './Lighting'
import { landmarkSites } from './Ruins'
import { cullRuins } from './RuinsVisibility'
import { keepsVista } from './Stonework'
import carved from './meshes/carvings.bin?url&inline'

// Poly Haven, CC0. The original authoring assets and meshoptimizer are
// used only in scripts/qa/carvings.mjs. Keep the typed data across games.
let templates: VertexData[] | undefined
function readCarvings() {
  const data = atob(carved.slice(carved.indexOf(',') + 1))
  const bytes = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i)
  const header = new DataView(bytes.buffer), meshes: VertexData[] = []
  let offset = 0
  while (offset < bytes.length) {
    const count = header.getUint32(offset, true), length = header.getUint32(offset+4, true)
    const rows = new Int16Array(bytes.buffer, offset+8, count*8)
    const positions = new Float32Array(count*3), normals = new Float32Array(count*3)
    const uv = new Float32Array(count*2)
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < 3; j++) {
        positions[i*3+j] = rows[i*8+j] / 16000
        normals[i*3+j] = rows[i*8+j+3] / 32000
      }
      uv[i*2] = rows[i*8+6] / 32000
      uv[i*2+1] = rows[i*8+7] / 32000
    }
    const mesh = new VertexData()
    mesh.positions = positions
    mesh.normals = normals
    mesh.uvs = uv
    mesh.indices = new Uint16Array(bytes.buffer, offset+8+count*16, length)
    meshes.push(mesh)
    offset += 8 + count*16 + length*2
  }
  return meshes
}

export interface CarvingSite {
  face: Face
  position: Vec3
  kind: 'watcher' | 'lion' | 'shield'
  scale: [number, number, number]
  roll: number
  tint: number
}

// Statues keep watch from existing, supported gate piers. Select one
// alternate face in each court, avoiding the moon, the spire and towers.
export function carvingSites(maze: Maze, light: Pick<Lighting,'lamps'|'spawn'>, seed: number,
  drains: Map<Face,number>, alcoves: Face[]) {
  const sites: CarvingSite[] = []
  const faces = visibleFaces(maze)
  const reserved = new Set(landmarkSites(maze, light.spawn, faces).map(s => s.wall))
  const fronts = standards(faces)
  const random = rng(seed ^ 0x32321a1)
  const eye = light.spawn, look = forward(eye.yaw)
  const placement = (p: Vec2) => {
    const x = p.x-eye.x, z = p.z-eye.z
    return Math.hypot(x,z) - (x*look.x + z*look.z)*.45
  }
  for (let i = 0; i < maze.plazas.length; i++) {
    const candidates = fronts.filter(f => f.plaza === i && !reserved.has(f.wall) &&
      keepsVista(eye, f.point(0,0,-1.06), 1.29, WALL_HEIGHT+3.33))
    const score = (f: Face) => {
      const at = f.point(0,0,0), axis = forward(f.yaw)
      return placement(at) + ((at.x-eye.x)*axis.x + (at.z-eye.z)*axis.z > 0 ? 21 : 0)
    }
    const face = candidates.sort((a,b) => score(a)-score(b))[0]
    if (!face) continue
    reserved.add(face.wall)
    const s = 1.61 + .22 * random()
    sites.push({face,kind:'watcher', position:face.point(0,WALL_HEIGHT-.092,-1.08),
      tint:[0xe3d4b9,0xc1d6ca,0xc8ccd9][i],scale:[s,s,s],roll:0})
  }
  function clear(p: Vec3, distance: number) {
    return sites.every(s => s.kind === 'watcher' || distanceSq(s.position,p) > distance*distance)
  }
  let lions = 0
  const priority = (face: Face) => placement(face.point(0,0,0))
  for (const [face,u] of [...drains].sort(([a],[b])=>priority(a)-priority(b))) {
    if (lions >= 10) break
    if (light.lamps.some(p => distanceSq(p,face.point(u,0,.42))<.74**2)) continue
    const position=face.point(u,.824,.046)
    if (!clear(position,14)) continue
    sites.push({face,position,kind:'lion',scale:[1.49,1.49,1.04],tint:0xb8c4bd,roll:0})
    lions++
  }
  let shields = 0
  for (const face of [...alcoves].sort((a,b)=>priority(a)-priority(b))) {
    if (shields >= 11) break
    const position=face.point(0,1.58,.061)
    if (!clear(position,11.4)) continue
    const roll = (random()-.5)*.276
    sites.push({face,position,kind:'shield',scale:[.94,.94,.93],tint:0xe7dcce,roll})
    shields++
  }
  return sites
}

export function installCarvings(scene: Scene, maze: Maze, light: Lighting, sites: CarvingSite[]) {
  templates ??= readCarvings()
  const kinds = ['watcher','lion','shield'] as const
  const batches = []
  for (const [index, kind] of kinds.entries()) {
    const members = sites.filter(s=>s.kind===kind)
    if (!members.length) continue
    const mesh = new Mesh(kind + ' carvings', scene)
    templates[index].applyToMesh(mesh)
    const batch = new Batch(mesh, light.surface('carvings'), members.length)
    for (const site of members) {
      batch.slot = kind==='watcher' ? 3 + site.face.plaza : kind==='lion' ? 6 : 7
      batch.add(site.position, ...site.scale, site.tint, Quaternion.RotationYawPitchRoll(site.face.yaw,0,site.roll))
    }
    batch.flush()
    light.cast(mesh)
    batches.push(batch)
  }
  cullRuins(scene,maze,light,batches)
}

/** Evaluate the actual relief under a shaft. There are only a few thousand
 * triangles and the plane/extent test rejects every unrelated carving.
 * The trim was packed in a separate atlas tile, letting an iron nail ring
 * instead of trapping the shaft like the softer boards around it. */
export function carvingContact(site: CarvingSite, point: Vec3) {
  const { kind, face, scale, position, roll } = site
  if (kind === 'watcher' || distanceSq(point,position) > .53**2) return
  const dx = point.x-position.x, dz = point.z-position.z
  const sn = Math.sin(face.yaw), cs = Math.cos(face.yaw)
  const lift = kind === 'lion' ? .046 : .061
  const along = dx*cs - dz*sn, high = point.y-position.y
  const x = (along*Math.cos(roll)+high*Math.sin(roll))/scale[0]
  const y = (high*Math.cos(roll)-along*Math.sin(roll))/scale[1]
  if (Math.abs(dx*sn+dz*cs+lift-ARROW_RADIUS) > .016 ||
    Math.abs(x) > .28 || Math.abs(y) > .74) return
  templates ??= readCarvings()
  const shape = templates[kind === 'lion' ? 1 : 2]
  const p = shape.positions!, triangle = shape.indices!, uv = shape.uvs!
  let depth = 0, metal = false
  for (let i = 0; i < triangle.length; i += 3) {
    const a = triangle[i]*3, b = triangle[i+1]*3, c = triangle[i+2]*3
    const u = x-p[a], v = y-p[a+1]
    const bx = p[b]-p[a], by = p[b+1]-p[a+1]
    const cx = p[c]-p[a], cy = p[c+1]-p[a+1]
    const den = bx*cy - cx*by
    if (Math.abs(den) < 1e-12) continue
    const s = (u*cy-cx*v)/den
    if (s < 0 || s > 1) continue
    const t = (bx*v-u*by)/den
    if (t < 0 || t+s > 1) continue
    const d = lift + scale[2]*(p[a+2]*(1-s-t)+p[b+2]*s+p[c+2]*t)
    if (d > depth) {
      depth = d
      metal = kind === 'lion' || uv[triangle[i]*2] >= 1336/1536
    }
  }
  if (depth > 0) return { kind: metal ? 'iron' as const : 'shield' as const, depth }
}
