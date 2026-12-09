import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

test('sealed cloud sessions move out of a profile cloned for a differently signed app', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orchimera-secrets-'))
  const userData = join(root, 'ud')
  const backup = join(root, 'backup')
  const first = join(userData, 'profiles', 'first', 'account-session.json.enc')
  const second = join(userData, 'profiles', 'second', 'account-session.json.enc')
  await mkdir(join(userData, 'profiles', 'first'), { recursive: true })
  await mkdir(join(userData, 'profiles', 'second'), { recursive: true })
  await writeFile(first, 'sealed-first')
  await writeFile(second, 'sealed-second')

  const result = spawnSync(
    '/usr/bin/python3',
    [resolve('orchimera/cutover/quarantine-cross-signature-secrets.py'), userData, backup],
    { encoding: 'utf8' }
  )
  assert.equal(result.status, 0, result.stderr)
  await assert.rejects(readFile(first, 'utf8'))
  await assert.rejects(readFile(second, 'utf8'))
  assert.equal(await readFile(join(backup, 'first', 'account-session.json.enc'), 'utf8'), 'sealed-first')
  assert.equal(await readFile(join(backup, 'second', 'account-session.json.enc'), 'utf8'), 'sealed-second')
})
