import { expect, it } from 'vitest'
import { drills, evaluateDrill, prepareDrill, type Drill } from '../core/Drills'
import { sameMoment } from '../core/Retake'
import { Reel } from '../core/Reel'

it.each(Object.keys(drills) as Drill[])('earns %s in the unmodified simulation and permits a different result at handoff', id => {
  const {seed,role,recording,plan}=prepareDrill(id)
  const {source,first,last}=plan
  expect(last-first).toBeLessThanOrEqual(360)
  expect(source.get(first).actors[0].hp).toBeGreaterThan(0)
  expect(evaluateDrill(id,source,first).completed).toBe(true)
  expect(()=>recording.encode()).toThrow('Incomplete match')
  const trial=recording.branch(seed,role,first)
  while(trial.advance()){}
  expect(sameMoment(trial.game,source.get(first))).toBe(true)
  const passive=new Reel()
  passive.record(trial.game)
  while(trial.game.tick<last){
    trial.game.step()
    passive.record(trial.game)
  }
  expect(evaluateDrill(id,passive,first).completed).toBe(false)
  expect(evaluateDrill(id,source,first).completed).toBe(true)
})
