// Production-site marks: legacy JSON, profile isolation, fail-safe on corruption, live refresh.
// Fake timers and a fake connection only; no socket, launcher or worker is started.
// TEST_TMPDIR picks where the profile folders live.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { ChromeRelayService } from '../../plugins/orchimera-browser/worker/chrome/service.mjs'
import { IrreversibleGate } from '../../plugins/orchimera-browser/worker/chrome/guard.mjs'
import {
  PRODUCTION_SITES_FILE,
  productionSitesPath,
  readProductionSitesFile,
  wireProductionSites
} from '../../plugins/orchimera-browser/worker/chrome/production-sites.mjs'

const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'prod-sites-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

let counter = 0
function profile(contents) {
  const dir = join(root, `profile-${counter++}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, PRODUCTION_SITES_FILE)
  if (contents !== undefined) writeFileSync(file, contents)
  return { dir, file, env: { ORCA_USER_DATA_PATH: dir } }
}
// Exactly what the legacy setBrowserProductionSites wrote (890577579e7).
const legacy = (sites) => JSON.stringify({ sites }, null, 2)

function fakeTimers() {
  const timers = []
  return {
    setIntervalFn: (fn, ms) => {
      const t = { fn, ms, cleared: false, unrefd: false, unref() { this.unrefd = true; return this } }
      timers.push(t)
      return t
    },
    clearIntervalFn: (t) => { t.cleared = true },
    timers,
    tick: () => timers.filter((t) => !t.cleared).forEach((t) => t.fn())
  }
}

/** The worker's wiring with a real service and a recording fake Chrome connection. */
function harness(env) {
  const sent = []
  const logs = []
  const timers = fakeTimers()
  const service = new ChromeRelayService({ isProduction: (url) => gate.isProduction(url) })
  service.profiles.set('p', { connection: { capabilities: [], send: (m) => sent.push(m), close() {} } })
  service.pages.set('page1', { profileKey: 'p', tab: 7, url: 'https://admin.shop.example/edit' })
  service.pages.set('page2', { profileKey: 'p', tab: 8, url: 'https://other.example/' })
  service.controls.set('page1', { state: 'agent' })
  service.controls.set('page2', { state: 'agent' })
  const production = wireProductionSites({ getService: () => service, env, log: (m) => logs.push(m), ...timers })
  const gate = new IrreversibleGate(production.sites)
  const marks = () => sent.filter((m) => m.type === 'control').map((m) => `${m.tab}:${m.production === true}`)
  return { sent, logs, timers, service, production, gate, marks }
}

test('reads the legacy JSON shape and normalizes hosts', () => {
  const p = profile(legacy(['https://www.Shop.example/admin', 'shop.example', 'blog.example']))
  assert.deepEqual(readProductionSitesFile(p.file), { status: 'ok', sites: ['shop.example', 'blog.example'] })
})

test('any invalid entry makes the whole file invalid; a real empty array is a valid clear', () => {
  for (const sites of [[123, null, {}], ['a.com', 5], ['a.com', ''], ['a.com', 'ftp://x'], ['a.com', '   '], [null]]) {
    const p = profile(legacy(sites))
    assert.equal(readProductionSitesFile(p.file).status, 'invalid', JSON.stringify(sites))
  }
  assert.deepEqual(readProductionSitesFile(profile(legacy([])).file), { status: 'ok', sites: [] })
})

test('invalid entries keep known marks; at first read they are unsafe; empty array clears', () => {
  const p = profile(legacy(['a.com']))
  const h = harness(p.env)
  h.production.start()
  writeFileSync(p.file, JSON.stringify({ sites: [123, null, {}] }))
  h.timers.tick()
  assert.deepEqual([...h.production.sites()], ['a.com'])
  assert.equal(h.production.sites.unsafe(), false)
  writeFileSync(p.file, JSON.stringify({ sites: ['a.com', 5] }))
  h.timers.tick()
  assert.deepEqual([...h.production.sites()], ['a.com'])
  writeFileSync(p.file, legacy([]))
  h.timers.tick()
  assert.deepEqual([...h.production.sites()], [])
  h.production.stop()

  const first = harness(profile(JSON.stringify({ sites: [123, null, {}] })).env)
  first.production.start()
  assert.equal(first.production.sites.unsafe(), true)
  assert.equal(first.gate.isProduction('https://z.example/'), true)
  first.production.stop()
})

test('requires an explicit absolute profile and never falls back to the home directory', () => {
  assert.equal(productionSitesPath({}), null)
  assert.equal(productionSitesPath({ ORCA_USER_DATA_PATH: 'relative/dir' }), null)
  assert.equal(productionSitesPath({ ORCA_USER_DATA_PATH: '/a/b' }), '/a/b/' + PRODUCTION_SITES_FILE)
  const source = readFileSync(fileURLToPath(new URL('../../plugins/orchimera-browser/worker/chrome/production-sites.mjs', import.meta.url)), 'utf8')
  assert.doesNotMatch(source, /homedir|\.orchimera/)
})

test('no profile: every site is production, logged, no timer, no change calls', () => {
  const h = harness({})
  h.production.start()
  assert.equal(h.production.sites.unsafe(), true)
  assert.equal(h.gate.isProduction('https://anything.example/'), true)
  assert.equal(h.timers.timers.length, 0)
  assert.ok(h.logs.some((l) => /ORCA_USER_DATA_PATH/.test(l)))
})

test('first start: missing file is a legit empty list, not unsafe', () => {
  const p = profile()
  const h = harness(p.env)
  h.production.start()
  assert.equal(h.production.sites.unsafe(), false)
  assert.equal(h.gate.isProduction('https://admin.shop.example/'), false)
  h.production.stop()
})

test('startup read is reflected on open tabs, then updates, removal, corruption and recovery', () => {
  const p = profile(legacy(['shop.example']))
  const h = harness(p.env)
  h.production.start()
  assert.deepEqual(h.marks(), ['7:true', '8:false'])
  assert.equal(h.timers.timers.length, 1)
  assert.equal(h.timers.timers[0].unrefd, true)

  // Unchanged file: no resend.
  h.sent.length = 0
  h.timers.tick()
  assert.deepEqual(h.marks(), [])

  // Consecutive updates each reach the tabs.
  writeFileSync(p.file, legacy(['shop.example', 'other.example']))
  h.timers.tick()
  assert.deepEqual(h.marks(), ['7:true', '8:true'])
  h.sent.length = 0
  writeFileSync(p.file, legacy(['other.example']))
  h.timers.tick()
  assert.deepEqual(h.marks(), ['7:false', '8:true'])

  // Corruption keeps the known marks and logs once.
  h.sent.length = 0
  writeFileSync(p.file, '{ not json')
  h.timers.tick()
  h.timers.tick()
  assert.deepEqual(h.marks(), [])
  assert.equal(h.production.sites.unsafe(), false)
  assert.deepEqual([...h.production.sites()], ['other.example'])
  assert.equal(h.logs.filter((l) => /parse failed/.test(l)).length, 1)

  // A wrong shape is corruption too.
  writeFileSync(p.file, JSON.stringify({ sites: 'x' }))
  h.timers.tick()
  assert.deepEqual([...h.production.sites()], ['other.example'])

  // Deleted file keeps the known marks (the app never deletes it).
  rmSync(p.file)
  h.timers.tick()
  assert.deepEqual([...h.production.sites()], ['other.example'])
  assert.ok(h.logs.some((l) => /disappeared/.test(l)))

  // Recovery.
  writeFileSync(p.file, legacy(['shop.example']))
  h.timers.tick()
  assert.deepEqual(h.marks(), ['7:true', '8:false'])
  h.production.stop()
})

test('corrupt file at startup is unsafe (all production) until it becomes readable', () => {
  const p = profile('garbage')
  const h = harness(p.env)
  h.production.start()
  assert.equal(h.production.sites.unsafe(), true)
  assert.equal(h.gate.isProduction('https://unlisted.example/'), true)
  assert.deepEqual(h.marks(), ['7:true', '8:true'])
  h.sent.length = 0
  writeFileSync(p.file, legacy([]))
  h.timers.tick()
  assert.equal(h.production.sites.unsafe(), false)
  assert.equal(h.gate.isProduction('https://unlisted.example/'), false)
  assert.deepEqual(h.marks(), ['7:false', '8:false'])
  h.production.stop()
})

test('unreadable file other than ENOENT is invalid, not missing', () => {
  const error = Object.assign(new Error('denied'), { code: 'EACCES' })
  const result = readProductionSitesFile('/x', () => { throw error })
  assert.equal(result.status, 'invalid')
  assert.equal(readProductionSitesFile('/x', () => { throw Object.assign(new Error(), { code: 'ENOENT' }) }).status, 'missing')
})

test('gate stops production-only labels when marks are unsafe, and keeps the rules otherwise', async () => {
  const unsafeGate = new IrreversibleGate(Object.assign(() => [], { unsafe: () => true }))
  const probe = { url: () => 'https://x.example/', evaluate: async () => false, selectorText: async () => '更新' }
  await assert.rejects(unsafeGate.checkClick('a', 'btn', probe), { code: 'browser_confirmation_required' })
  const plain = new IrreversibleGate(() => [])
  assert.equal(await plain.checkClick('a', 'btn', probe), null)
})

test('profiles are isolated', () => {
  const a = profile(legacy(['a.example']))
  const b = profile(legacy(['b.example']))
  const ha = harness(a.env)
  const hb = harness(b.env)
  ha.production.start()
  hb.production.start()
  assert.deepEqual([...ha.production.sites()], ['a.example'])
  assert.deepEqual([...hb.production.sites()], ['b.example'])
  writeFileSync(a.file, legacy(['changed.example']))
  ha.timers.tick()
  hb.timers.tick()
  assert.deepEqual([...ha.production.sites()], ['changed.example'])
  assert.deepEqual([...hb.production.sites()], ['b.example'])
  ha.production.stop()
  hb.production.stop()
})

test('stop clears the timer and nothing is called afterwards', () => {
  const p = profile(legacy(['shop.example']))
  const h = harness(p.env)
  h.production.start()
  h.production.stop()
  assert.equal(h.timers.timers[0].cleared, true)
  h.sent.length = 0
  writeFileSync(p.file, legacy([]))
  h.production.poll()
  h.timers.timers[0].fn()
  assert.deepEqual(h.sent, [])
  assert.deepEqual([...h.production.sites()], ['shop.example'])
})

test('a throwing refresh does not break polling', () => {
  const p = profile(legacy(['a.example']))
  const logs = []
  const timers = fakeTimers()
  const production = wireProductionSites({
    getService: () => ({ refreshProductionMarks: () => { throw new Error('boom') } }),
    env: p.env, log: (m) => logs.push(m), ...timers
  })
  production.start()
  writeFileSync(p.file, legacy(['b.example']))
  timers.tick()
  assert.deepEqual([...production.sites()], ['b.example'])
  assert.ok(logs.some((l) => /boom/.test(l)))
  production.stop()
})
