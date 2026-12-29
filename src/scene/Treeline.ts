import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE } from '../config/balance'
import { rng } from '../core/math'

const center = SIZE * CELL / 2
const turn = 2 * Math.PI

// The high Alps and moon are effectively at infinity. Nearer pine ridges
// stand in world space, so walking across the courtyard changes their
// overlap with the distant castle. Nothing samples the gameplay RNG.
export function pineRidges() {
  const random = rng(0x912ea3)
  // Avoid growing large JS arrays during the first interactive load.
  const layers = [380, 490]
  const levels = 12, boughs = 4
  const trees = layers.reduce((total, n) => total + n, 0)
  const vertices = 2 * (trees + layers.length) + trees * (1 + levels * (1 + boughs))
  if (vertices > 65535) throw new Error('Treeline exceeds 16-bit vertex range')
  const positions = new Float32Array(vertices * 3)
  const shades = new Float32Array(vertices)
  const indices = new Uint16Array(trees * (2 + (2 * levels - 1) * boughs) * 3)
  let cursor = 0, next = 0
  const triangle = (a: number, b: number, c: number) => {
    indices[next++] = a
    indices[next++] = b
    indices[next++] = c
  }
  const vertex = (x: number, y: number, z: number, shade: number) => {
    const id = cursor++
    positions[id * 3] = x
    positions[id * 3 + 1] = y
    positions[id * 3 + 2] = z
    shades[id] = shade
    return id
  }

  for (const [layer, count] of layers.entries()) {
    const radius = layer ? 129 : 92
    const ridge = (angle: number) => {
      const a = angle + layer * 1.94
      return 2.2 + 4.7 * layer + 2.8 * Math.sin(5 * a) + 1.9 * Math.cos(9 * a)
        + 1.1 * Math.sin(17 * a) + .4 * Math.cos(39 * a)
    }
    let last = -1
    for (let j = 0; j <= count; j++) {
      const angle = turn * j / count
      const x = center + radius * Math.sin(angle)
      const z = center + radius * Math.cos(angle)
      const top = vertex(x, ridge(angle), z, .36)
      vertex(x, -5, z, .08)
      if (j) {
        triangle(last, last + 1, top)
        triangle(top, last + 1, top + 1)
      }
      last = top
    }
    for (let j = 0; j < count; j++) {
      const a = (j + random()) * turn / count
      const r = radius + (random() - .5) * 9
      const x = center + Math.sin(a) * r, z = center + Math.cos(a) * r
      const height = 4.6 + random() ** 2 * 5.7 + layer * 2
      const y = ridge(a) - 1
      const width = height * (.14 + .079 * random())
      const shade = .12 + .47 * random()
      const lean = height * (random() - .5) * .09
      // Shared trunk vertices and irregular whorls of drooping boughs.
      // Vary the radial phase to break up the edges on oblique passes.
      let root = vertex(x, y, z, shade)
      let previous = root
      for (let k = 1; k <= levels; k++) {
        const u = k / levels
        const branch = vertex(x + lean * u, y + height * u, z, shade + .18 * u)
        const phase = random() * .62 + k * .31
        for (let b = 0; b < boughs; b++) {
          const angle = phase + b * turn / boughs
          const length = width * (1.13 - u) ** .73 * (.69 + random() * .61)
          const end = vertex(x + lean * u + Math.sin(angle) * length,
            y + height * (u - .11 - random() * .085),
            z + Math.cos(angle) * length, -(shade + random() * .38))
          triangle(root, end, branch)
          // The under-bough closes the interior in silhouette while
          // leaving gaps at the tips for small patches of sky.
          if (k > 1) triangle(previous, end, root)
        }
        previous = root
        root = branch
      }
    }
  }
  return { positions, shades, indices }
}

export function createTreeline(scene: Scene) {
  const { positions, shades, indices } = pineRidges()
  const mesh = new Mesh('pine ridges', scene)
  const data = new VertexData()
  data.positions = positions
  data.indices = indices
  data.applyToMesh(mesh)
  mesh.setVerticesData('shade', shades, false, 1)
  mesh.isPickable = false
  mesh.applyFog = false
  mesh.freezeWorldMatrix()
  const material = new ShaderMaterial('alpine mist', scene, {
    vertexSource: `
      precision highp float;
      attribute vec3 position;
      attribute float shade;
      uniform mat4 viewProjection;
      uniform vec3 cameraPosition, haze;
      varying vec3 color;
      varying vec3 branch;
      void main(){
        vec3 d = position - cameraPosition;
        float path = length(d.xz);
        float mist = .48 + .42 * smoothstep(26.,164.,path);
        float crown = smoothstep(1.,14.,position.y);
        vec3 pine = vec3(.016,.044,.083) + vec3(.061,.087,.123)*abs(shade);
        branch = vec3(position.x - .68*position.z, position.y, step(shade, 0.));
        color = mix(pine, haze, mist * (1.-.16*crown));
        gl_Position = viewProjection * vec4(position,1.);
      }`,
    fragmentSource: `
      precision highp float;
      varying vec3 color;
      varying vec3 branch;
      // Needle sprays stay anchored on each bough. Keep the trunk and
      // ridge solid, thinning just the tips as the mesh approaches.
      void main(){
        float row = branch.y * 9. + .8 * branch.x;
        float filterWidth = fwidth(row);
        vec2 cell = floor(vec2(2.9*branch.x, row));
        vec3 key = fract(cell.xyx * vec3(.1031,.103,.0973));
        key += dot(key, key.yzx + 33.33);
        float cluster = fract((key.x+key.y)*key.z);
        float density = mix(cluster,.5,smoothstep(.9,2.4,filterWidth));
        if(branch.z > .26 + .76 * density) discard;
        gl_FragColor=vec4(color*(1.+.24*branch.z*density),1.);
      }`,
  }, { attributes: ['position', 'shade'], uniforms: ['viewProjection', 'cameraPosition', 'haze'] })
  material.setColor3('haze', scene.fogColor)
  material.backFaceCulling = false
  mesh.material = material
}
