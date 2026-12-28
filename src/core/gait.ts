// Angular speed of one left-right stride. Above the archer's base pace,
// lengthen the airborne phase instead of doubling the footfall frequency.
// Rendering and foley advance this same clock once per simulation step.
export function cadence(pace: number) {
  return 14 * (pace <= 1 ? pace : 1 + 0.32 * (pace - 1))
}
