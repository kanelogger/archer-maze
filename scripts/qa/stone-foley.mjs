// Offline edit of the original 16-second fountain/impact take.
// Provide an input WAV and run from the project root. Game playback is
// entirely local and timed independently for each material.
import { execFileSync } from 'node:child_process'
const input = process.argv[2], rate = 24000
const pcm = execFileSync('ffmpeg', ['-v','error','-i',input,'-ac','1','-ar',String(rate),'-f','f32le','pipe:1'], {maxBuffer:4000000})
const data = new Float32Array(pcm.buffer,pcm.byteOffset,pcm.length/4)
const samples=[]
function take(offset, seconds, peak, overlap = 0) {
  const start = Math.round(offset*rate), length = Math.round(seconds*rate)
  const tail = Math.round(overlap*rate)
  if (data.length < start + length + tail) throw Error('Missing section')
  const block = data.slice(start,start+length)
  let max = .0001
  for (let i = 0; i < length; i++) {
    if (tail) {
      // Equal-power splice across the end of the steady stream.
      if (i < tail) {
        const a = i/tail*Math.PI*.5
        block[i] = block[i]*Math.sin(a) + data[start+length+i]*Math.cos(a)
      }
    } else block[i] *= Math.min(1,i/(rate*.004),(length-i-1)/(rate*.036))
    max = Math.max(max,Math.abs(block[i]))
  }
  console.log({offset,seconds,peak: max})
  for (const value of block) samples.push(value*peak/max)
}
take(.18,7.2,.71,.315)
take(8.707,.54,.75)
take(10.755,.42,.76)
take(13.17,1.55,.79)
execFileSync('ffmpeg',['-v','error','-y','-f','f32le','-ar',String(rate),'-ac','1','-i','pipe:0',
  '-c:a','pcm_s16le','public/foley/cistern.wav'], {input:Buffer.from(Float32Array.from(samples).buffer)})
