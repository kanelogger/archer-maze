import type { Scene } from '@babylonjs/core/scene'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { SIZE, WALL_HEIGHT } from '../config/balance'
import { crossings, standards, visibleFaces, type Crossing, type Face } from '../core/Courtyard'
import { distanceSq, rng } from '../core/math'
import type { Maze, Rng } from '../core/types'
import { Batch } from './Batch'
import { gateMesh } from './Gate'
import { grove } from './Grove'
import type { Lighting } from './Lighting'
import { drape, landmarkSites, masonry, vineSurface } from './Ruins'
import { cullRuins } from './RuinsVisibility'

type Fittings = Record<'stone' | 'wood' | 'metal' | 'stud' | 'vine' | 'gate', Pick<Batch, 'add' | 'link'>>
type Plane = Pick<Face, 'point' | 'yaw'>
const pale = 0xe9dfca, ash = 0xa8b4b9, dark = 0x6e7072
const iron = 0x403a37, bronze = 0xb68756
const rock = [0xe2d9c8, 0xbdc5ca, 0xc9c5b8, 0xb6b9b6, 0xd4d3c8, 0xc2bbb1]
const rotation = Quaternion.RotationYawPitchRoll

function frame({ point, yaw }: Plane, parts: Fittings, random: Rng) {
  const q = rotation(yaw, 0, 0)
  const stone = (u: number, y: number, d: number, w: number, h: number, depth: number, color?: number, roll = 0) =>
    parts.stone.add(point(u, y, d), w, h, depth, color ?? rock[Math.floor(random() * rock.length)],
      rotation(yaw, (random() - .5) * .018, roll + (random() - .5) * .021))
  const board = (u: number, y: number, d: number, w: number, h: number, depth: number, color: number, roll = 0) =>
    parts.wood.add(point(u, y, d), w, h, depth, color, roll ? rotation(yaw, 0, roll) : q)
  const ironwork = (u: number, y: number, d: number, w: number, h: number, depth: number, color = iron, roll = 0) =>
    parts.metal.add(point(u, y, d), w, h, depth, color, roll ? rotation(yaw, 0, roll) : q)
  const rivet = (u: number, y: number, d: number, r: number, color = bronze) =>
    parts.stud.add(point(u, y, d), r, .024, r, color, rotation(yaw, Math.PI * .5, 0))
  const ivy = (u: number, y: number, d: number, w: number, h: number) =>
    parts.vine.add(point(u, y - h / 2, d), random() < .5 ? w : -w, h, .68, 0xa7bb86, rotation(yaw, 0, .06 * (random() - .5)))

  // Two-centred lancet. Each half pivots around the opposite springing
  // line; the blocks bear on their neighbours along radial joints.
  function arch(u: number, y: number, d: number, radius: number, offset: number,
    width: number, depth: number, cuts: number, tint?: number) {
    const r = radius + offset
    const step = Math.acos(offset / r) / cuts
    for (const side of [-1, 1]) {
      for (let j = 0; j < cuts; j++) {
        const a = (j + .5) * step
        const x = (r * Math.cos(a) - offset) * side
        const z = r * Math.sin(a)
        const length = (2 * r + width) * Math.tan(step / 2)
        stone(u + x, y + z, d, length, width, depth * (.98 + .04 * random()), tint,
          side * (a - Math.PI / 2))
      }
    }
    return y + Math.sqrt(r * r - offset * offset)
  }
  const gate = () => parts.gate.add(point(0, .151, .098), .905, 1.006, .86, 0xe6e2da, q)
  return { point, stone, board, ironwork, rivet, ivy, arch, gate }
}
type Courses = ReturnType<typeof frame>

function passage(site: Crossing, parts: Fittings, random: Rng) {
  const { x, z, yaw, spring, span } = site
  const sn = Math.sin(yaw), cs = Math.cos(yaw)
  const point = (u: number, y: number, d: number) => ({ x: x + u*cs + d*sn, y, z: z - u*sn + d*cs })
  const { stone, ivy, board, arch } = frame({ point, yaw }, parts, random)
  const r = span / 2, rib = .48 + .14 * random()
  const rise = .62 + .8 * random()
  const top = arch(0, spring, 0, r, rise, rib, .64, 10)
  // Recessed ribs on both faces, and a projecting keystone.
  for (const d of [-.33, .33]) {
    arch(0, spring, d, r + .07, rise, rib * .39, .15, 10, pale)
    stone(0, top + .012, d, .35, rib * 1.38, .26, pale)
    stone(0, top - rib * .63, d, .22, .17, .24, ash)
  }
  const vineSide = random() > .5 ? 1 : -1
  for (const side of [-1, 1]) {
    const p = r * side
    const h = spring - WALL_HEIGHT
    stone(p, WALL_HEIGHT + h * .5 - .062, 0, .65, h + .13, .74)
    stone(p, spring - .201, 0, .81, .17, .96, dark)
    stone(p, spring - .075, 0, .95, .146, 1.11, pale)
    // Engaged piers sit flush with the shoulder-camera collision margin.
    // The top capital is above the maximum projectile apex.
    for (let row = 0; row < 8; row++) {
      const y = .235 + row * .474
      stone(side * 2.415, y, 0, .522, .475, .661 - .023 * row)
      if (row === 0 || row === 6) stone(side * 2.43, y + .195, 0, .583, .093, .81, pale)
    }
    if (side === vineSide) {
      ivy(p, spring, .39, 1.63, .63 + random() * 1.24)
      ivy(p - side * .21, spring + .58, -.34, 1.02, 1.31)
    }
  }
  // Some of the old wooden ties survive under the arches. Splintered
  // ends remain on the corbels where the rest of the span fell away.
  const intact = random() < .29 && spring < 4.65
  if (intact) board(0, spring + .11, 0, span + .28, .14, .17, 0x64412f)
  for (const side of [-1,1]) {
    const w = intact ? 1.03 : .18 + random() * .51
    board((r - w * .47) * side, spring + .13, 0, w, .17, .23, 0x553a2c, intact ? 0 : side * .12)
    if (intact) board((r - .42) * side, spring - .145, 0, .98, .098, .125, 0x583726, -side * .6)
  }
}

// Double-hung gate behind an iron grate. The boards fill the curved head
// individually. A split lintel and offset latch make the two leaves distinct.
function postern(c: Courses, random: Rng, locked: boolean) {
  const { stone, ironwork, board, rivet, arch, ivy } = c
  const r = .89, spring = 1.97, offset = .24
  const frame = arch(0, spring, .043, r+.117, offset, .27, .18, 7)
  const color = random() > .5 ? [0x654b38, 0x503b2e, 0x493224] : [0x364447, 0x454340, 0x494f51]
  if (locked) c.gate()
  for (let i = -6; i < 6; i++) {
    const w = r / 6
    const u = w * (i + .5)
    const head = spring + Math.sqrt(Math.max(.01, (r + offset + .04) ** 2 - (Math.abs(u) + offset) ** 2))
    const plank=color[Math.floor(random() * 3)]
    if (!locked) board(u, (.174 + head) / 2, .022, w - .006, head - .174, .057, plank)
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i++) stone(side * (r + .11), .294 + i * .303, .052, .255, .309, .17)
    stone(1.003*side, 1.962, .05, .34, .122, .179, pale)
    stone(1.01*side, .29, .05, .38, .27, .185, ash)
    if(locked) continue
    ironwork(.048*side, 1.26, .061, .029, 2.14, .013)
    for (const y of [.55,1.66,2.11]) {
      const span = y > 2 ? .55 : .72
      ironwork(side * (.86 - span / 2), y, .065, span, .079, .02)
      for (const t of [0,1,2]) rivet((.81 - t * .255)*side, y, .083, .032)
      for (const slope of [-1,1])
        ironwork(side * (.775 - span), y + .047 * slope, .071, .165, .036, .029, iron, -.52*side*slope)
    }
  }
  if(!locked) board(0,1.19,.095,1.84,.127,.072,0x6e4933,-.068)
  if(!locked) for (const s of [-1, 1]) ironwork(s*.694,1.19-s*.049,.125,.053,.23,.046,0x594735)
  stone(0,frame+.04,.04,.297,.411,.208,pale)
  rivet(0,frame+.042,.147,.153)
  if(random()<.74) ivy(.65,3.71,.067,2.14,1.12)
}

// A lancet gallery on a broken wall. Thin mouldings have their own depth
// on either side of the opening. The sky is genuinely visible through it.
function gallery(c: Courses, random: Rng, kind: number) {
  const { stone, arch, ivy, ironwork, rivet } = c
  const base = WALL_HEIGHT - .036
  const d = -.74
  const height = 1.15 + 1.31 * random()
  const pitch = .941
  const crown = base + height + .39
  const broken = random() < .47 ? (random()<.5?-1:1) : 0
  for (let j = -1; j<=1; j++) stone(j * 1.21,base+.145,d,1.221,.344,1.32)
  stone(0,base+.389,d,3.77,.154,1.44,ash)
  for (const s of [-1,1]) {
    for (const multiplier of [.5,1.5]) {
      const u = s * multiplier * pitch
      const h = s === broken && multiplier>1 ? .61*height : height
      const w = multiplier > 1 ? .43 : .22
      for(let k=0;k<4;k++) stone(u,base+.42+(k+.5)*h/4,d,w,h/4+.017,.75)
      for(const side of [-1,1]) stone(u,base+.42+h/2,d+side*.38,.09,h,.115,pale)
      stone(u,base+.52,d,w+.16,.12,.95,pale)
      stone(u,base+.42+h,d,w+.136,.14,.897,pale)
    }
    const outer = s*1.734
    const rise = s === broken ? height*.46 : height+1.04
    for(let i=0;i<5;i++) stone(outer,base+.406+(i+.5)*rise/5,d,.349,rise/5+.018,1.22)
    stone(outer,base+.476+rise,d,.482,.156,1.315,pale)
    if(broken !== s) {
      stone(outer,base+.739+rise,d,.274,.475,.462,ash)
      stone(outer,base+.981+rise,d,.354,.108,.51,pale)
    }
  }
  for(let k=-1;k<=1;k++){
    if(broken && k===broken) continue
    const u=k*pitch
    const apex=arch(u,crown,d,.47,.307,.214,.675,5)
    for(const side of [-1,1]) arch(u,crown,d+side*.34,.47,.307,.086,.139,5,pale)
    if(k || kind!==0) {
      for (const side of [-1,1]) ironwork(u+.158*side,base+.44+height*.51,d,.019,height*1.09,.031,0x5b5142)
      ironwork(u,crown-.28,d,.83,.024,.035)
    }
    if(k===0){
      stone(0,apex+.104,d,.46,.32,.82,pale)
      rivet(0,apex+.106,d+.417,.19)
    }
  }
  // A surviving face has an open oculus, quatrefoil and sill. The other
  // profiles end in a loose, asymmetrical stack of broken springers.
  if (!broken) {
    const y = crown+1.47
    const radius = .643
    for(let i=0;i<22;i++){
      const a=i*Math.PI/11
      stone(radius*Math.sin(a),y+radius*Math.cos(a),d,.226,.247,.51,undefined,-a)
    }
    for(let i=0;i<4;i++){
      const a=i*Math.PI*.5
      for(let j=0;j<8;j++){
        const b=j*Math.PI*.25
        const dx=.285*Math.cos(a)+.187*Math.sin(b)
        const dy=.285*Math.sin(a)+.187*Math.cos(b)
        stone(dx,y+dy,d,.17,.072,.21,pale,-b)
      }
    }
    for(const side of [-1,1]) stone(side*1.07,y-.44,d,1.56,.289,.59,ash,-side*.831)
  }
  ivy(1.52*(broken||1),base+height*.7+.43,d+.63,1.383,1.37+random()*.82)
}

// The iron sluices are seated on the footing. Some are bricked shut,
// others have repairs and short battered bars of different lengths.
function sluice(c: Courses, random: Rng) {
  const { stone, board, ironwork, arch } = c
  const u=(random()-.5)*1.63
  arch(u,.367,.027,.371,0,.148,.14,6)
  board(u,.334,.019,.626,.289,.043,0x141511)
  for(let j=-3;j<=3;j++) {
    const h=.166+Math.sqrt(.32**2-(.085*j)**2)
    board(u+.085*j,.194+h*.5,.025,.089,h,.043,0x141511)
    ironwork(u+.085*j,.224+h*.5,.093,.025,h,.043,0x463e31)
  }
  ironwork(u,.348,.107,.739,.041,.037,iron)
  stone(u,.197,.052,.837,.058,.169,ash)
}

export function buildCloister(scene: Scene, maze: Maze, glow: GlowLayer, seed: number, light: Lighting) {
  const random = rng(seed ^ 0xbea17)
  const stone = new Batch(masonry(scene, 'abbey limestone'), light.surface('edge'), 4096)
  const wood = new Batch(CreateBox('posterns', {}, scene), light.surface('wood'), 512)
  const metal = new Batch(CreateBox('wrought fittings', {}, scene), light.surface('iron'), 768)
  const stud = new Batch(CreateCylinder('clavos', { height: 1, tessellation: 9 }, scene), light.surface('brass'), 256)
  const vine = new Batch(drape(scene, 'hanging vines', 9, 5, vineSurface), light.surface('ivy'), 128)
  const gate = new Batch(gateMesh(scene), light.surface('door'), 32)
  const parts = { stone, wood, metal, stud, vine, gate }
  const faces = visibleFaces(maze)
  const reserved = new Set(standards(faces))
  const taken = new Set(landmarkSites(maze, light.spawn, faces).map(x=>x.wall))
  for(const face of reserved) taken.add(face.wall)
  for(const site of crossings(maze,light.spawn,random)){
    passage(site, parts, random)
    const delta = site.yaw===0 ? 1 : SIZE
    taken.add(site.cell-delta)
    taken.add(site.cell+delta)
  }
  const fronts = new Set<number>()
  const gates: (Face & {detailed:boolean})[] = []
  // Reuse the actual lantern sites to avoid accidentally sealing a lamp
  // inside a door leaf. Each wall gets one tall skyline feature at most.
  for (const f of faces) {
    const c = frame(f, parts, random)
    const p = f.point(0,0,0)
    if (!reserved.has(f) && !fronts.has(f.cell)) {
      const chance = random()
      if(chance < .132 && !light.lamps.some(l=>distanceSq(l,p)<2.43) &&
          !gates.some(g=>g.wall===f.wall || distanceSq(g.point(0,0,0),p)<9.1**2)){
        const detailed=distanceSq(p,light.spawn)<14**2 || gates.length % 3 !== 2
        postern(c,random,detailed)
        gates.push({...f,detailed})
        fronts.add(f.cell)
      } else if(chance > .78) sluice(c,random)
    }
    if(taken.has(f.wall) || (f.plaza<0 && random()>.116)) continue
    const dx=p.x-light.spawn.x, dz=p.z-light.spawn.z
    const along=dx*Math.sin(light.spawn.yaw)+dz*Math.cos(light.spawn.yaw)
    const across=dx*Math.cos(light.spawn.yaw)-dz*Math.sin(light.spawn.yaw)-.86
    if(along>0 && (Math.abs(across+.31*(along+4))<2.05 || Math.abs(across-.16*(along+4))<2.25)) continue
    gallery(c,random,f.plaza)
    taken.add(f.wall)
  }
  for(const b of Object.values(parts)) {
    b.flush()
    light.cast(b.mesh)
  }
  for(const b of [stone,wood]) glow.addIncludedOnlyMesh(b.mesh)
  const trees=grove(scene,light,faces,taken,seed)
  cullRuins(scene, maze, light, [stone,wood,metal,stud,vine,gate,...trees])
  return gates
}
