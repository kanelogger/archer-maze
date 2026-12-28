// ego-lite may expose a labelled button as a role or as an aria-label selector.
export async function pickRole(page, role = 'archer') {
  if (role !== 'archer' && role !== 'assassin') throw Error('Unknown player role')
  await page.waitForFunction(
    (r) => !!document.querySelector(`#role-select[open] [data-action="pick-role"][data-role="${r}"]`),
    role,
    { timeout: 5000 },
  )
  const label = role === 'assassin' ? '以刺客出战' : '以弓箭手出战'
  const snap = await page.snapshot()
  const row = snap.split('\n').find(line => line.includes('button[') && line.includes('="' + label + '"'))
  const ref = row?.match(/@\d+/)?.[0]
  if (!ref) throw Error(snap)
  await page.click(ref)
}
