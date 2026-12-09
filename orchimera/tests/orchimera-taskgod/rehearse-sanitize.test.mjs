import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const script = resolve('orchimera/cutover/rehearse-sanitize.py')

test('TaskGod legacy config is cloned before its API and token path are isolated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orchimera-rehearse-'))
  const live = join(root, 'live')
  const ud = join(root, 'ud')
  const home = join(root, 'home')
  await Promise.all([mkdir(live), mkdir(ud), mkdir(home)])
  const tokenPath = join(live, 'token')
  const sourceConfigPath = join(live, 'dot-taskgod.json')
  const cloneConfigPath = join(ud, 'dot-taskgod.json')
  const token = 'fixture-secret\n'
  const sourceConfig = `${JSON.stringify({ api: 'https://real.invalid', tokenFile: tokenPath })}\n`
  await writeFile(tokenPath, token)
  await chmod(tokenPath, 0o600)
  await writeFile(sourceConfigPath, sourceConfig)
  await writeFile(cloneConfigPath, sourceConfig)
  const sourceBefore = await stat(sourceConfigPath, { bigint: true })
  const tokenBefore = await stat(tokenPath, { bigint: true })

  const run = spawnSync('/usr/bin/python3', [script, ud, live, home, 'http://127.0.0.1:19352'], {
    encoding: 'utf8'
  })
  assert.equal(run.status, 0, run.stderr)

  const clone = JSON.parse(await readFile(cloneConfigPath, 'utf8'))
  assert.equal(clone.api, 'http://127.0.0.1:19352')
  assert.equal(join(ud, 'rehearsal-secrets', 'taskgod-token'), clone.tokenFile)
  assert.equal(await readFile(clone.tokenFile, 'utf8'), token)
  assert.equal(await readFile(sourceConfigPath, 'utf8'), sourceConfig)
  assert.equal(await readFile(tokenPath, 'utf8'), token)
  assert.equal((await stat(sourceConfigPath, { bigint: true })).mtimeNs, sourceBefore.mtimeNs)
  assert.equal((await stat(tokenPath, { bigint: true })).mtimeNs, tokenBefore.mtimeNs)

  const proof = JSON.parse(await readFile(join(root, 'taskgod-proof-before.json'), 'utf8'))
  assert.equal(proof.cloneSourceSha256, sha256(sourceConfig))
  assert.equal(proof.sourceToken.sha256, sha256(token))
})
