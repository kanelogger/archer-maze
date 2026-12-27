import { gloveSurface, type GloveInput } from './GloveSurface'

self.onmessage = ({ data }: MessageEvent<GloveInput>) => {
  const skin = gloveSurface(data)
  const transfer = Object.values(skin).map((array) => array.buffer)
  self.postMessage({ draw: data.draw, skin }, { transfer })
}
