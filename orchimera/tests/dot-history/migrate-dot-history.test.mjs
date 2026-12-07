import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, access, rm, symlink, chmod } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildHistoryBundle, writeHistoryBundle } from '../../scripts/dot-history-bundle.mjs'

const scratch = process.env.TEST_TMPDIR
if (!scratch) throw new Error('セッション専用TEST_TMPDIRを指定してください')

async function fixture(t) {
  const root = await mkdtemp(join(scratch, 'dot-history-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  const output = join(root, 'output')
  await mkdir(source)
  const items = { version: 1, next: { demo: 5 }, items: ['planned', 'working', 'needs_you', 'done', 'canceled'].map((status, i) => ({
    id: `legacy-${i}`, project: 'demo', n: i + 1, title: `項目${i}`, doneMeans: '結果を照合', status,
    links: [{ kind: 'url', ref: 'https://example.test/evidence' }, { kind: 'task', ref: 'task-1' }],
    events: [{ at: 123, by: 'user', kind: 'comment', text: '本人の記録' }],
    ...(i === 1 ? { waiting: { on: '回答', until: '2026-12-10' }, ledgerItemId: 'ledger-1' } : {}),
    ...(i === 2 ? { ask: { question: 'どちら？', options: [{ label: 'A', recommended: true }], askedAt: 123 } } : {}),
    createdAt: 100, updatedAt: 123
  })) }
  const cases = { version: 1, meta: { classifier: { failures: 0 }, sources: {} }, cases: ['needs_reply', 'waiting_on_others', 'fyi', 'done'].map((state, i) => ({
    id: `case-${i}`, title: '案件', state, link: 'https://example.test/mail', messages: [{ id: 'm1', text: '原文', at: 123, fromMe: false, sender: 'fixture' }], updatedAt: 123
  })) }
  await writeFile(join(source, 'dot-items.json'), JSON.stringify(items))
  await writeFile(join(source, 'dot-cases.json'), JSON.stringify(cases))
  return { root, source, output, items, cases }
}

test('全状態・ID・リンク・判断待ち・履歴を欠落なく保存し再実行では変更しない', async (t) => {
  const f = await fixture(t)
  const bundle = await buildHistoryBundle(f.source)
  const before = await readFile(join(f.source, 'dot-items.json'))
  assert.equal((await writeHistoryBundle(bundle, f.output)).changed, true)
  assert.equal((await writeHistoryBundle(bundle, f.output)).changed, false)
  assert.deepEqual(await readFile(join(f.source, 'dot-items.json')), before)
  assert.deepEqual(JSON.parse(await readFile(join(f.output, 'original/dot-items.json'))), f.items)
  assert.deepEqual(JSON.parse(await readFile(join(f.output, 'original/dot-cases.json'))), f.cases)
  const index = JSON.parse(await readFile(join(f.output, 'index.json'))).records
  assert.equal(index.length, 9)
  assert.equal(index.find((r) => r.legacyId === 'legacy-1').displayState, 'waiting')
  assert.equal(index.find((r) => r.legacyId === 'legacy-1').originalState, 'working')
  for (const entry of index) {
    const original = (entry.kind === 'item' ? f.items.items : f.cases.cases).find((r) => r.id === entry.legacyId)
    assert.deepEqual(JSON.parse(await readFile(join(f.output, entry.recordPath))), original)
    assert.equal(entry.targetStatus, 'not-imported')
  }
})

test('途中失敗では完了印を付けず、同じ計画で再開できる', async (t) => {
  const f = await fixture(t)
  const bundle = await buildHistoryBundle(f.source)
  await assert.rejects(writeHistoryBundle(bundle, f.output, { afterWrite: () => { throw new Error('中断') } }), /中断/)
  await assert.rejects(access(join(f.output, 'manifest.json')))
  assert.equal((await writeHistoryBundle(bundle, f.output)).changed, true)
})

test('欠落・壊れたJSON・未対応状態・重複IDを空扱いしない', async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.source, 'dot-items.json'), '{broken')
  await assert.rejects(buildHistoryBundle(f.source))
  for (const items of [
    { ...f.items, items: [{ ...f.items.items[0], status: 'unknown' }] },
    { ...f.items, items: [f.items.items[0], f.items.items[0]] }
  ]) {
    await writeFile(join(f.source, 'dot-items.json'), JSON.stringify(items))
    await assert.rejects(buildHistoryBundle(f.source))
  }
  await rm(join(f.source, 'dot-items.json'))
  await assert.rejects(buildHistoryBundle(f.source), { code: 'ENOENT' })
})

test('計画後の元データ変更と移行先競合を拒否する', async (t) => {
  const f = await fixture(t)
  const old = await buildHistoryBundle(f.source)
  await writeFile(join(f.source, 'dot-items.json'), JSON.stringify({ ...f.items, next: { demo: 6 } }))
  await assert.rejects(writeHistoryBundle(old, f.output), /変更されました/)
  const fresh = await buildHistoryBundle(f.source)
  await writeHistoryBundle(fresh, f.output)
  await writeFile(join(f.output, 'index.json'), '{}')
  await assert.rejects(writeHistoryBundle(fresh, f.output), /上書きせず停止/)
})

test('書込ロックとシンボリックリンク先への書込を拒否する', async (t) => {
  const f = await fixture(t)
  const bundle = await buildHistoryBundle(f.source)
  await mkdir(f.output)
  await writeFile(join(f.output, '.migration-lock'), 'other writer')
  await assert.rejects(writeHistoryBundle(bundle, f.output), { code: 'EEXIST' })
  await rm(join(f.output, '.migration-lock'))
  await symlink(f.source, join(f.output, 'original'))
  await assert.rejects(writeHistoryBundle(bundle, f.output), /通常ディレクトリ/)
})

test('CLI既定はdry-runで書き込まない', async (t) => {
  const f = await fixture(t)
  const cli = new URL('../../scripts/migrate-dot-history.mjs', import.meta.url)
  const result = spawnSync(process.execPath, [fileURLToPath(cli), '--source', f.source, '--output', f.output], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).mode, 'dry-run')
  assert.deepEqual(JSON.parse(result.stdout).messages, { name: 'dot-messages.jsonl', present: false })
  await assert.rejects(access(f.output))
})

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const messagesPath = (f) => join(f.source, 'dot-messages.jsonl')

test('会話履歴JSONLは未知フィールド・壊れた行・改行差を含め全バイトを未解釈で保存する', async (t) => {
  const f = await fixture(t)
  const raw = Buffer.concat([
    Buffer.from('{"id":"m1","role":"user","text":"こんにちは","futureField":{"x":[1,2]}}\r\n'),
    Buffer.from('{broken line\n\n'),
    Buffer.from('{"id":"m0","text":"順序はそのまま"}'),
    Buffer.from([0xff, 0xfe])
  ])
  await writeFile(messagesPath(f), raw)
  const bundle = await buildHistoryBundle(f.source)
  assert.deepEqual(bundle.manifest.messages, {
    name: 'dot-messages.jsonl', present: true, sha256: sha(raw), bytes: raw.length,
    archivePath: 'original/dot-messages.jsonl', contentValidated: false, conversationImported: false
  })
  assert.equal(bundle.manifest.nativeItemsImported, false)
  assert.equal((await writeHistoryBundle(bundle, f.output)).changed, true)
  assert.deepEqual(await readFile(join(f.output, 'original/dot-messages.jsonl')), raw)
  assert.deepEqual(await readFile(messagesPath(f)), raw)
  const manifest = JSON.parse(await readFile(join(f.output, 'manifest.json')))
  assert.equal(manifest.files.find((file) => file.path === 'original/dot-messages.jsonl').sha256, sha(raw))
  assert.equal(JSON.parse(await readFile(join(f.output, 'index.json'))).records.length, 9)
  assert.equal((await writeHistoryBundle(await buildHistoryBundle(f.source), f.output)).changed, false)
})

test('空の会話履歴は存在する0バイトとして保存し、欠落は明示する', async (t) => {
  const f = await fixture(t)
  const absent = await buildHistoryBundle(f.source)
  assert.deepEqual(absent.manifest.messages, { name: 'dot-messages.jsonl', present: false })
  assert.equal(absent.files.has('original/dot-messages.jsonl'), false)
  await writeFile(messagesPath(f), '')
  const empty = await buildHistoryBundle(f.source)
  assert.equal(empty.manifest.messages.present, true)
  assert.equal(empty.manifest.messages.bytes, 0)
  await writeHistoryBundle(empty, f.output)
  assert.equal((await readFile(join(f.output, 'original/dot-messages.jsonl'))).length, 0)
})

test('会話履歴が読めない・通常ファイルでない・symlinkなら省略せず失敗する', async (t) => {
  const f = await fixture(t)
  await writeFile(messagesPath(f), '{"id":"m1"}\n')
  await chmod(messagesPath(f), 0o000)
  t.after(() => chmod(messagesPath(f), 0o600).catch(() => {}))
  await assert.rejects(buildHistoryBundle(f.source), { code: 'EACCES' })
  await rm(messagesPath(f), { force: true })
  await mkdir(messagesPath(f))
  await assert.rejects(buildHistoryBundle(f.source), /通常ファイル/)
  await rm(messagesPath(f), { recursive: true })
  const outside = join(f.root, 'outside.jsonl')
  await writeFile(outside, '{"id":"m1"}\n')
  await symlink(outside, messagesPath(f))
  await assert.rejects(buildHistoryBundle(f.source), /通常ファイル/)
})

test('計画後の会話履歴の追加・変更・削除を検出して再計画を求める', async (t) => {
  const f = await fixture(t)
  const absentPlan = await buildHistoryBundle(f.source)
  await writeFile(messagesPath(f), '{"id":"m1"}\n')
  await assert.rejects(writeHistoryBundle(absentPlan, f.output), /変更されました/)
  const presentPlan = await buildHistoryBundle(f.source)
  await writeFile(messagesPath(f), '{"id":"m1"}\n{"id":"m2"}\n')
  await assert.rejects(writeHistoryBundle(presentPlan, f.output), /変更されました/)
  await rm(messagesPath(f))
  await assert.rejects(writeHistoryBundle(presentPlan, f.output), /変更されました/)
  await assert.rejects(access(join(f.output, 'manifest.json')))
  // 書込途中に出現した場合も完了印を付けない。
  const midPlan = await buildHistoryBundle(f.source)
  await assert.rejects(writeHistoryBundle(midPlan, f.output, { afterWrite: (n) => n === 1 && writeFile(messagesPath(f), 'late\n') }), /変更されました/)
  await assert.rejects(access(join(f.output, 'manifest.json')))
  // 再計画すれば途中出力から再開し、後から現れた履歴も保存する。
  assert.equal((await writeHistoryBundle(await buildHistoryBundle(f.source), f.output)).changed, true)
  assert.equal(await readFile(join(f.output, 'original/dot-messages.jsonl'), 'utf8'), 'late\n')
})
