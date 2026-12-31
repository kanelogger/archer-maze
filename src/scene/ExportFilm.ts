import {
  AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, WebMOutputFormat,
  canEncodeAudio, canEncodeVideo,
} from 'mediabunny'
import type { SoundEngine } from '../audio/SoundEngine'
import type { ReplayStage } from './ReplayStage'

const fps = 60, sampleRate = 48000
const audio = {numberOfChannels:2,sampleRate,bitrate:192000}
const videoRate = 16_000_000
export async function formats(w:number,h:number) {
  const video = {width:w,height:h,bitrate:videoRate,frameRate:fps}
  if(await canEncodeVideo('avc',video) && await canEncodeAudio('aac',audio))
    return {video:'avc',audio:'aac',kind:'mp4'} as const
  if(await canEncodeVideo('vp9',video) && await canEncodeAudio('opus',audio))
    return {video:'vp9',audio:'opus',kind:'webm'} as const
  if(await canEncodeVideo('vp8',video) && await canEncodeAudio('opus',audio))
    return {video:'vp8',audio:'opus',kind:'webm'} as const
}

/** Step the stage, the audio graph and the encoder against one timeline.
 * An expensive frame may take longer to produce, but the file still has
 * one frame per 1/60 second and the corresponding 800 audio samples. */
export async function printFilm(
  stage:Pick<ReplayStage,'bounds'|'duration'|'render'|'audio'|'source'>,
  canvas:HTMLCanvasElement, live:SoundEngine, speed:number,
  codec:NonNullable<Awaited<ReturnType<typeof formats>>>, signal:AbortSignal,
  progress:(position:number,percentage:number)=>void,
) {
  const total=1+Math.ceil(stage.duration/speed)
  const {first,last}=stage.bounds
  const graph = new OfflineAudioContext(2,total*sampleRate/fps,sampleRate)
  const mix = live.offline(graph)
  const format = codec.kind==='mp4' ? new Mp4OutputFormat() : new WebMOutputFormat()
  const out=new Output({format,target:new BufferTarget()})
  const image=new CanvasSource(canvas,{codec:codec.video,bitrate:videoRate,latencyMode:'quality'})
  const sound=new AudioBufferSource({codec:codec.audio,bitrate:audio.bitrate})
  out.addVideoTrack(image,{frameRate:fps})
  out.addAudioTrack(sound)
  let rendering:Promise<AudioBuffer> | undefined
  try {
    await out.start()
    signal.throwIfAborted()
    stage.render(first)
    stage.audio(mix)
    for(let i=0;i<total;i++){
      signal.throwIfAborted()
      const tick=stage.source(i*speed)
      if(i)stage.render(tick)
      const frame=image.add(i/fps,1/fps)
      const suspend=i+1<total?graph.suspend((i+1)/fps):undefined
      if(i===0)rendering=graph.startRendering()
      else await graph.resume()
      await Promise.all([frame,suspend])
      if(!(i%4))progress(tick,Math.round(96*i/total))
    }
    const samples=await rendering!
    signal.throwIfAborted()
    // Keep the very first strike, fade the room at the out point.
    const fade=Math.min(samples.length,Math.round(.044*sampleRate))
    for(let ch=0;ch<samples.numberOfChannels;ch++) {
      const pcm=samples.getChannelData(ch)
      for(let i=0;i<fade;i++)pcm[pcm.length-i-1]*=Math.sin(1.570796*i/fade)
    }
    progress(last,97)
    await sound.add(samples)
    await out.finalize()
    return new Blob([out.target.buffer!],{type:'video/'+codec.kind})
  } catch (err) {
    if(rendering && graph.state==='suspended')void graph.resume().catch(()=>{})
    await out.cancel().catch(()=>{})
    throw err
  } finally {
    stage.audio()
    mix?.dispose()
  }
}
