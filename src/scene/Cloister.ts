import type { Scene } from '@babylonjs/core/scene'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { SIZE, WALL_HEIGHT } from '../config/balance'
import { crossings, standards, visibleFaces, type Crossing, type Face } from '../core/Courtyard'
import { distanceSq, rng } from '../core/math'
import { distances } from '../core/maze'
import type { Maze, Rng } from '../core/types'
import { Batch } from './Batch'
import { gateMesh } from './Gate'
import { grove } from './Grove'
import type { Lighting } from './Lighting'
import { drape, dressedStone, landmarkSites, vineSurface } from './Ruins'
import { cullRuins } from './RuinsVisibility'
import { copingJoints, doorSurround, dressSpan, flank, keepsVista, masonMark, tieBeam } from './Stonework'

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
export type Courses = ReturnType<typeof frame>

function passage(site: Crossing, parts: Fittings, random: Rng, seed: number, spawn: Lighting['spawn']) {
  const { x, z, yaw, spring, span } = site
  const sn = Math.sin(yaw), cs = Math.cos(yaw)
  const point = (u: number, y: number, d: number) => ({ x: x + u*cs + d*sn, y, z: z - u*sn + d*cs })
  const { stone, ivy, arch } = frame({ point, yaw }, parts, random)
  const profile = rng(seed ^ Math.imul(site.cell, 0x411707))
  const joinery = frame({ point, yaw }, parts, profile)
  const deep = profile() < .51
  const depth = (deep ? 1.08 : .76) + .257 * profile()
  const r = span / 2, rib = .48 + .14 * random()
  const along = (x-spawn.x)*Math.sin(spawn.yaw)+(z-spawn.z)*Math.cos(spawn.yaw)+3.88
  const low = along > 20 && !keepsVista(spawn, site, 3.25, spring + 4.29)
  const rise = low ? .04 + .133*random() : .62 + .8 * random()
  const top = arch(0, spring, 0, r, rise, rib, depth, 10)
  // Two stepped orders and a pendant keystone. A raised drip mould
  // casts a long narrow shadow on the outer face of a deeper vault.
  for (const d of [-depth / 2, depth / 2]) {
    arch(0, spring, d, r - .148, rise, rib * .63, .227, 10, pale)
    stone(0, top - .07, d, .441, rib * 1.37, .35, pale)
    stone(0, top - rib * .813, d, .242, .193, .416, ash)
    if (deep) {
      joinery.arch(0, spring, d, r + .42 * rib, rise, rib * .225, .126, 8, ash)
      joinery.rivet(0, top - .029, d + Math.sign(d) * .17, .158, 0x91714c)
    }
  }
  const vineSide = random() > .5 ? 1 : -1
  for (const side of [-1, 1]) {
    const p = r * side
    const h = spring - WALL_HEIGHT
    stone(p, WALL_HEIGHT + h * .5 - .062, 0, .65, h + .13, depth + .037)
    stone(p, spring - .201, 0, .81, .17, depth + .192, dark)
    stone(p, spring - .075, 0, .95, .146, depth + .346, pale)
    // Engaged piers sit flush with the shoulder-camera collision margin.
    // The top capital is above the maximum projectile apex.
    for (let row = 0; row < 8; row++) {
      const y = .235 + row * .474
      stone(side * 2.415, y, 0, .522, .475, .661 - .023 * row)
      if (row === 0 || row === 6) stone(side * 2.43, y + .195, 0, .583, .093, .81, pale)
    }
    if (side === vineSide) {
      // Anchor the longest low strands to the pier, not to the open
      // part of the arch where they could strike the shoulder camera.
      ivy(p + side * .235, spring, Math.min(.512, depth * .5 + .024), 1.274, .63 + random() * 1.24)
      ivy(p + side * .121, spring + .58, -Math.min(.561, depth * .5), 1.02, 1.31)
    }
  }
  // The timber floor between arches has fallen away, leaving the
  // corbels and a few short joist ends. Keep the opening clear even
  // when looking back through the arch from the opposite approach.
  const braced = random() < .29 && spring < 4.65
  for (const side of [-1,1]) {
    const w = braced ? .82 : .18 + random() * .51
    tieBeam(joinery, side, r, spring, w, braced, profile)
  }
  const wear = rng(seed ^ Math.imul(site.cell, 0x581a91))
  dressSpan(frame({ point, yaw }, parts, wear), site, top, rise, rib, depth, wear, keepsVista(spawn, site, 3.71, top + 2))
}

// Double-hung gate behind an iron grate. The boards fill the curved head
// individually. A split lintel and offset latch make the two leaves distinct.
function postern(c: Courses, random: Rng, locked: boolean, house: number) {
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
  stone(0,frame+.04,.019,.362,.437,.188,pale)
  masonMark(c, frame + .042, house)
  if(random()<.74) ivy(.794,3.68,-.042,1.075,.588)
}

// A lancet gallery on a broken wall. Thin mouldings have their own depth
// on either side of the opening. The sky is genuinely visible through it.
function gallery(c: Courses, random: Rng, kind: number, low: boolean) {
  const { stone, arch, ivy, ironwork, rivet } = c
  const base = WALL_HEIGHT - .036
  const d = -.74
  const height = low ? .614 + .247 * random() : 1.15 + 1.31 * random()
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

// A small vaulted water outlet. Recess the dark opening behind a
// bowed grille, with the lower staples corroded by repeated flooding.
function sluice(c: Courses, random: Rng) {
  const { stone, board, ironwork, arch, rivet } = c
  const u=(random()-.5)*1.63
  arch(u,.367,.037,.371,0,.159,.164,6)
  const bent = Math.round(u * 3)
  for(let j=-4;j<=4;j++) {
    const x = .069 * j
    const h = .195 + Math.sqrt(.324**2 - x*x)
    board(u + x,.18 + h*.5,.004,.071,h,.019,0x0c1015)
    const lift = bent === j ? .061 : 0
    ironwork(u + x,.18 + (h+lift)*.5,.073,.022,h-lift,.032,0x665547, lift ? .068 : 0)
    if (Math.abs(j)===3) rivet(u + x,.352,.113,.027,0x9f6f42)
  }
  for (const sign of [-1,1]) {
    ironwork(u+sign*.347,.292,.082,.104,.212,.029,0x504c43)
    ironwork(u+sign*.345,.359,.104,.112,.047,.026,0x875939,sign*.19)
  }
  for (let j=0;j<12;j++) {
    const a=(j+.5)*Math.PI/12
    ironwork(u+.301*Math.cos(a),.367+.301*Math.sin(a),.091,.084,.024,.037,
      j%3 ? 0x6d6451 : 0x5a4839,a-Math.PI*.5)
  }
  ironwork(u,.352,.095,.748,.036,.026,0x796450)
  stone(u,.197,.054,.837,.058,.169,ash)
  ironwork(u,.236,.083,.674,.022,.041,0x364138)
  return u
}

export function buildCloister(scene: Scene, maze: Maze, glow: GlowLayer, seed: number, light: Lighting) {
  const random = rng(seed ^ 0xbea17)
  const stone = new Batch(dressedStone(scene), light.surface('edge'), 13312)
  const wood = new Batch(CreateBox('posterns', {}, scene), light.surface('wood'), 1152)
  const metal = new Batch(CreateBox('wrought fittings', {}, scene), light.surface('iron'), 3696)
  const stud = new Batch(CreateCylinder('clavos', { height: 1, tessellation: 9 }, scene), light.surface('brass'), 608)
  const vine = new Batch(drape(scene, 'hanging vines', 9, 5, vineSurface), light.surface('ivy'), 176)
  const gate = new Batch(gateMesh(scene), light.surface('door'), 24)
  const parts = { stone, wood, metal, stud, vine, gate }
  const faces = visibleFaces(maze)
  const reserved = new Set(standards(faces))
  const taken = new Set(landmarkSites(maze, light.spawn, faces).map(x=>x.wall))
  for(const face of reserved) taken.add(face.wall)
  for(const site of crossings(maze,light.spawn,random)){
    passage(site, parts, random, seed, light.spawn)
    const delta = site.yaw===0 ? 1 : SIZE
    taken.add(site.cell-delta)
    taken.add(site.cell+delta)
  }
  const fronts = new Set<number>()
  const gates: (Face & {detailed:boolean})[] = []
  const drains = new Map<Face, number>()
  // A gate belongs to the court reached by the shortest walk, even
  // when a nearer banner in world coordinates stands across a wall.
  const walks = maze.plazas.map(tile => distances(maze, [tile]))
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
        let house = 0
        for (let j = 1; j < walks.length; j++) if (walks[j][f.cell] < walks[house][f.cell]) house = j
        postern(c,random,detailed,house)
        const chisel = rng(seed ^ Math.imul(f.wall, 0xf31603))
        doorSurround(frame(f, parts, chisel), house, chisel)
        gates.push({...f,detailed})
        fronts.add(f.cell)
      } else if(chance > .78) {
        drains.set(f, sluice(c, random))
      }
    }
    if(taken.has(f.wall) || (f.plaza<0 && random()>.116)) continue
    const dx=p.x-light.spawn.x, dz=p.z-light.spawn.z
    const along=dx*Math.sin(light.spawn.yaw)+dz*Math.cos(light.spawn.yaw)
    const across=dx*Math.cos(light.spawn.yaw)-dz*Math.sin(light.spawn.yaw)-.86
    if(along>0 && (Math.abs(across+.31*(along+4))<2.05 || Math.abs(across-.16*(along+4))<2.25)) continue
    gallery(c, random, f.plaza, !keepsVista(light.spawn, f.point(0, 0, -.74), 2.19, WALL_HEIGHT + 5.03))
    taken.add(f.wall)
  }
  // Dress the standing fabric last. A separate stream per face keeps
  // every playable door, beacon and gate identical as the stone ages.
  const alcoves: Face[] = []
  for (const f of faces) {
    const wear = rng(seed ^ Math.imul(f.cell, 0x271011) ^ Math.imul(f.wall, 0xa0b51))
    const gate = gates.some(g => g.wall === f.wall && g.cell === f.cell)
    const pier = flank(frame(f, parts, wear), f, wear, light, reserved.has(f), gate, drains.get(f), taken)
    const front = f.point(0, 0, .42)
    if (!pier && !gate && !drains.has(f) && !reserved.has(f) &&
      !light.lamps.some(l => distanceSq(l,front) < 1.1 ** 2)) alcoves.push(f)
  }
  // Shallow capstones left along a failing walkway. The long joint
  // runs through the bed shared by the smaller debris in Ruins.
  for (const { f, key, u, setback, direction, size, worn } of copingJoints(faces, seed)) {
    const wear = rng(key ^ 0x614a71)
    const tint = [0x989f98, 0x93999b, 0xb0b7ad, 0x99a49f, 0x858e91]
    const high = worn && !taken.has(f.wall) && keepsVista(light.spawn, f.point(0, 0, -setback), 2.56, WALL_HEIGHT + .7)
    for (const side of [-1, 1]) {
      const length = size * ((worn ? .794 : .601) + .471 * wear())
      const width = (worn ? .732 : .471) + .438 * wear()
      const rise = (worn ? .186 : .092) + .085 * wear()
      const x = side * ((worn ? .212 : .142) + .5 * length)
      const z = -setback + x * direction
      const angle = f.yaw - direction
      const lean = side * (.019 + (worn ? .118 : .053) * wear())
      stone.add(f.point(u + x, WALL_HEIGHT + .019, z), length, rise, width,
        tint[Math.floor(wear() * tint.length)],
        rotation(angle, .117 * (wear() - .5), lean))
      // A face stone has tipped back into the old mortar. A surviving
      // upper course rests on the high end of the fallen slab.
      if (high && wear() < .69) {
        const height = .173 + .213 * wear()
        const y = WALL_HEIGHT + (rise + height) * .5 - .027
        stone.add(f.point(u + x + side * .089, y, z), length * (.51 + .31 * wear()),
          height, width * .641, 0xadada2, rotation(angle + (wear() - .5) * .38, -.04, lean))
      }
      if (wear() < (worn ? .83 : .57)) {
        const shift = setback < 2.25 ? -1 : 1
        const w = .23 + .6 * wear()
        stone.add(f.point(u + x + .132, WALL_HEIGHT + .024, z + shift * (width + w) * .5),
          length * (.63 + .3 * wear()), rise * .816, w, 0x939b95,
          rotation(angle + .328 * (wear() - .5), -.141, side * .106))
      }
    }
  }
  for(const b of Object.values(parts)) {
    b.flush()
    light.cast(b.mesh)
  }
  for(const b of [stone,wood]) glow.addIncludedOnlyMesh(b.mesh)
  const towers = new Set([...reserved].map(f => f.wall))
  const trees=grove(scene,light,faces,taken,seed,towers)
  cullRuins(scene, maze, light, [stone,wood,metal,stud,vine,gate,...trees])
  // The sill is at f.point(u, .24, .14). The clear central panel of
  // an alcove spans 1.18 x 2.15 metres, centred at f.point(0,1.68,0).
  return { gates, drains, alcoves }
}
