// Inspect encoded presentation timestamps. A browser counter cannot
// distinguish smooth rendering from a stuttering captured file.
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
for (const path of process.argv.slice(2)) {
  const probe=args=>JSON.parse(execFileSync('ffprobe',['-v','error','-of','json',...args,path],{encoding:'utf8',maxBuffer:8*1024*1024}))
  const {streams}=probe(['-show_entries','stream=codec_type,codec_name,width,height,sample_rate,channels,duration'])
  const {frames}=probe(['-select_streams','v:0','-show_entries','frame=best_effort_timestamp_time'])
  const stamps=frames.map(f=>Number(f.best_effort_timestamp_time))
  if(stamps.length<2)throw Error('Insufficient decoded frames in '+path)
  const intervals=stamps.slice(1).map((t,i)=>(t-stamps[i])*1000).sort((a,b)=>a-b)
  const span=stamps.at(-1)-stamps[0]
  const sample=p=>+intervals[Math.floor(p*(intervals.length-1))].toFixed(3)
  const average=intervals.length/span
  console.log(JSON.stringify({file:basename(path), streams, frames:stamps.length,
    fps:+average.toFixed(3), seconds:+(span+1/average).toFixed(3),
    p50:sample(.5),p99:sample(.99),max:sample(1),
    nonincreasing:intervals.filter(t=>t<=0).length,over50:intervals.filter(t=>t>50.01).length}))
}
