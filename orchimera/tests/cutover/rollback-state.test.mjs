import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const rollback = resolve('orchimera/cutover/rollback.sh')

async function app(path, id) {
  await mkdir(join(path, 'Contents'), { recursive: true })
  await writeFile(
    join(path, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>\n`
  )
}

async function bundleId(path) {
  const plist = await readFile(join(path, 'Contents', 'Info.plist'), 'utf8')
  return plist.match(/<string>([^<]+)<\/string>/)?.[1]
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'orchimera-rollback-'))
  const home = join(root, 'home')
  const builds = join(root, 'builds.noindex')
  const installed = join(root, 'Applications', 'Orchimera.app')
  const backup = join(builds, 'cutover-backup-test')
  const userData = join(home, 'Library', 'Application Support', 'orca')
  await Promise.all([mkdir(home, { recursive: true }), mkdir(backup, { recursive: true })])
  await writeFile(join(builds, 'cutover-current'), `${backup}\n`)
  return { root, home, builds, installed, backup, userData }
}

function run(f) {
  const result = spawnSync('/bin/bash', [rollback, f.backup, '--user-said', '旧版へ戻す'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: f.home,
      ORCHIMERA_CUTOVER_APP: f.installed,
      ORCHIMERA_CUTOVER_BUILDS: f.builds,
      ORCHIMERA_CUTOVER_NEW_UD: f.userData,
      ORCHIMERA_CUTOVER_SKIP_KEEPALIVE: '1',
      ORCHIMERA_CUTOVER_SKIP_CONFIG_RESTORE: '1',
      ORCHIMERA_CUTOVER_SKIP_OPEN: '1'
    }
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
}

test('rollback preserves a prepared candidate when the installed legacy app never moved', async () => {
  const f = await fixture()
  await app(f.installed, 'jp.walkers.claudex-orca')
  await app(join(f.backup, 'candidate-Orca.app'), 'com.stablyai.orca')
  run(f)
  assert.equal(await bundleId(f.installed), 'jp.walkers.claudex-orca')
  assert.equal(await bundleId(join(f.backup, 'official-Orca.app')), 'com.stablyai.orca')
})

test('rollback atomically restores a swapped app and both userData generations', async () => {
  const f = await fixture()
  await app(f.installed, 'com.stablyai.orca')
  await app(join(f.backup, 'legacy-Orchimera.app'), 'jp.walkers.claudex-orca')
  await mkdir(f.userData, { recursive: true })
  await writeFile(join(f.userData, 'generation'), 'candidate')
  await mkdir(join(f.backup, 'orca-userdata-before'))
  await writeFile(join(f.backup, 'orca-userdata-before', 'generation'), 'before')
  run(f)
  assert.equal(await bundleId(f.installed), 'jp.walkers.claudex-orca')
  assert.equal(await bundleId(join(f.backup, 'official-Orca.app')), 'com.stablyai.orca')
  assert.equal(await readFile(join(f.userData, 'generation'), 'utf8'), 'before')
  assert.equal(await readFile(join(f.backup, 'orca-userdata-after', 'generation'), 'utf8'), 'candidate')
})

test('rollback resumes after the app was already restored', async () => {
  const f = await fixture()
  await app(f.installed, 'jp.walkers.claudex-orca')
  await app(join(f.backup, 'official-Orca.app'), 'com.stablyai.orca')
  await mkdir(f.userData, { recursive: true })
  await writeFile(join(f.userData, 'generation'), 'candidate')
  await mkdir(join(f.backup, 'orca-userdata-before'))
  await writeFile(join(f.backup, 'orca-userdata-before', 'generation'), 'before')
  run(f)
  assert.equal(await readFile(join(f.userData, 'generation'), 'utf8'), 'before')
  assert.equal(await readFile(join(f.backup, 'cutover-state'), 'utf8'), 'rolled-back\n')
})

test('rollback accepts the old Orchimera.app backup name', async () => {
  const f = await fixture()
  await app(f.installed, 'com.stablyai.orca')
  await app(join(f.backup, 'Orchimera.app'), 'jp.walkers.claudex-orca')
  run(f)
  assert.equal(await bundleId(f.installed), 'jp.walkers.claudex-orca')
  assert.equal(await bundleId(join(f.backup, 'official-Orca.app')), 'com.stablyai.orca')
})

test('rollback restores a missing installed app and keeps candidate userData aside', async () => {
  const f = await fixture()
  await app(join(f.backup, 'legacy-Orchimera.app'), 'jp.walkers.claudex-orca')
  await mkdir(f.userData, { recursive: true })
  await writeFile(join(f.userData, 'generation'), 'candidate')
  run(f)
  assert.equal(await bundleId(f.installed), 'jp.walkers.claudex-orca')
  assert.equal(await readFile(join(f.backup, 'orca-userdata-after', 'generation'), 'utf8'), 'candidate')
  await assert.rejects(readFile(join(f.userData, 'generation'), 'utf8'))
})
