import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, readFile, writeFile, rename, unlink, lstat, open } from 'node:fs/promises'
import { join, resolve, relative, isAbsolute } from 'node:path'

const SOURCES = ['dot-items.json', 'dot-cases.json']
// 任意の会話履歴。JSONLとして解釈せず全バイトを原本保存する。
const MESSAGES = 'dot-messages.jsonl'
const ITEM_STATES = new Set(['planned', 'working', 'needs_you', 'done', 'canceled'])
const CASE_STATES = new Set(['unclassified', 'needs_reply', 'waiting_on_others', 'my_commitment', 'deadline', 'event', 'alert', 'fyi', 'done'])
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const jsonBytes = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const requireValue = (ok, message) => { if (!ok) throw new Error(message) }

function validate(source, name) {
  requireValue(object(source) && source.version === 1, `${name}: version 1 のオブジェクトが必要です`)
  const rows = name === 'dot-items.json' ? source.items : source.cases
  requireValue(Array.isArray(rows), `${name}: 一覧が配列ではありません`)
  if (name === 'dot-items.json') {
    requireValue(object(source.next), `${name}: next がありません`)
  } else {
    requireValue(object(source.meta), `${name}: meta がありません`)
  }
  const ids = new Set()
  for (const row of rows) {
    requireValue(object(row) && typeof row.id === 'string' && row.id.length > 0, `${name}: IDが不正です`)
    requireValue(!ids.has(row.id), `${name}: IDが重複しています`)
    ids.add(row.id)
    requireValue(typeof row.title === 'string', `${name}: title が不正です`)
    if (name === 'dot-items.json') {
      requireValue(ITEM_STATES.has(row.status), `${name}: 未対応の状態です`)
      requireValue(typeof row.project === 'string' && Number.isSafeInteger(row.n) && row.n > 0, `${name}: 案件と番号が不正です`)
      requireValue(typeof row.doneMeans === 'string' && Array.isArray(row.links) && Array.isArray(row.events), `${name}: 完了条件・リンク・履歴が不正です`)
      requireValue(row.links.every((link) => object(link) && ['task', 'url', 'file'].includes(link.kind) && typeof link.ref === 'string'), `${name}: リンクが不正です`)
      requireValue(row.events.every((event) => object(event) && Number.isFinite(event.at) && typeof event.text === 'string'), `${name}: 履歴が不正です`)
    } else {
      requireValue(CASE_STATES.has(row.state), `${name}: 未対応の案件状態です`)
      requireValue(Array.isArray(row.messages) && row.messages.every((message) => object(message) && typeof message.id === 'string' && typeof message.text === 'string'), `${name}: メッセージ履歴が不正です`)
    }
  }
  return rows
}

/** symlinkを辿らず通常ファイルの全バイトを読む。ENOENTはそのまま投げる。 */
async function readRegular(path, name) {
  const info = await lstat(path)
  requireValue(info.isFile() && !info.isSymbolicLink(), `${name}: 通常ファイルが必要です`)
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  } catch (error) {
    if (error.code === 'ELOOP') throw new Error(`${name}: 通常ファイルが必要です`)
    throw error
  }
  try {
    requireValue((await handle.stat()).isFile(), `${name}: 通常ファイルが必要です`)
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

/** 任意ファイルは欠落だけをnullにし、非通常・読取エラーは失敗させる。 */
async function readOptional(path, name) {
  try {
    return await readRegular(path, name)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function messagesEntry(bytes) {
  if (bytes === null) return { name: MESSAGES, present: false }
  return {
    name: MESSAGES,
    present: true,
    sha256: digest(bytes),
    bytes: bytes.length,
    archivePath: `original/${MESSAGES}`,
    // 行の検証・旧スキーマ変換はしない。壊れた行も原本のまま残る。
    contentValidated: false,
    conversationImported: false
  }
}

/** 元ファイルの全バイトと全フィールドを保持し、解釈は別の索引に限定する。 */
export async function buildHistoryBundle(sourceDir) {
  const source = resolve(sourceDir)
  const files = new Map()
  const sources = []
  const index = []
  for (const name of SOURCES) {
    const path = join(source, name)
    const bytes = await readRegular(path, name)
    const parsed = JSON.parse(bytes.toString('utf8'))
    const rows = validate(parsed, name)
    sources.push({ name, sha256: digest(bytes), count: rows.length })
    files.set(`original/${name}`, bytes)
    for (const row of rows) {
      const kind = name === 'dot-items.json' ? 'item' : 'case'
      const key = digest(`${kind}\0${row.id}`)
      const recordPath = `records/${kind}-${key}.json`
      files.set(recordPath, jsonBytes(row))
      index.push({
        kind,
        legacyId: row.id,
        ...(kind === 'item' ? { project: row.project, number: row.n, ledgerItemId: row.ledgerItemId ?? null } : {}),
        originalState: kind === 'item' ? row.status : row.state,
        // 旧状態は変更せず、待ちの表示だけ別フィールドへ持つ。
        displayState: kind === 'item' && row.waiting && ['planned', 'working'].includes(row.status) ? 'waiting' : (row.status ?? row.state),
        recordPath,
        targetItemId: null,
        targetStatus: 'not-imported'
      })
    }
  }
  const messageBytes = await readOptional(join(source, MESSAGES), MESSAGES)
  if (messageBytes !== null) files.set(`original/${MESSAGES}`, messageBytes)
  files.set('index.json', jsonBytes({ version: 1, records: index }))
  const manifest = {
    version: 1,
    kind: 'orchimera-dot-history-archive',
    sourceDigest: digest(jsonBytes(sources)),
    sources,
    messages: messagesEntry(messageBytes),
    nativeItemsImported: false,
    // Bot本人の会話以外からItemsを作る権限を、このファイルは付与しない。
    nextStep: '公式Botの会話で認可された移行を別途実行する。案件分類をItem状態へ自動変換しない。',
    files: [...files].map(([path, bytes]) => ({ path, sha256: digest(bytes), bytes: bytes.length }))
  }
  return { sourceDir: source, manifest, files }
}

async function assertUnchanged(bundle) {
  const changed = '移行元が計画後に変更されました。新しい計画を作成してください'
  for (const source of bundle.manifest.sources) {
    const bytes = await readRegular(join(bundle.sourceDir, source.name), source.name)
    requireValue(digest(bytes) === source.sha256, changed)
  }
  // 計画時に無かった会話履歴が後から現れた場合も、取りこぼさないよう再計画させる。
  const planned = bundle.manifest.messages
  const bytes = await readOptional(join(bundle.sourceDir, MESSAGES), MESSAGES)
  requireValue(planned.present ? bytes !== null && digest(bytes) === planned.sha256 : bytes === null, changed)
}

function inside(root, path) {
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../'))
}

async function assertRegularDirectory(path) {
  const info = await lstat(path)
  requireValue(info.isDirectory() && !info.isSymbolicLink(), '移行先は通常ディレクトリである必要があります')
}

async function identicalOrMissing(path, bytes) {
  try {
    const info = await lstat(path)
    requireValue(info.isFile() && !info.isSymbolicLink(), '移行先ファイルの種類が不正です')
    requireValue((await readFile(path)).equals(bytes), '移行先に異なる内容があります。上書きせず停止します')
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/** 明示した新規保存先へだけ出力する。本家DB・Bot memory・元ファイルは変更しない。 */
export async function writeHistoryBundle(bundle, outputDir, { afterWrite } = {}) {
  const output = resolve(outputDir)
  requireValue(!inside(bundle.sourceDir, output) && !inside(output, bundle.sourceDir), '移行元と移行先は重複できません')
  await assertUnchanged(bundle)
  await mkdir(output, { recursive: true, mode: 0o700 })
  await assertRegularDirectory(output)
  const lock = join(output, '.migration-lock')
  const handle = await import('node:fs/promises').then(({ open }) => open(lock, 'wx', 0o600))
  try {
    await handle.writeFile(jsonBytes({ pid: process.pid, sourceDigest: bundle.manifest.sourceDigest }))
    const manifestBytes = jsonBytes(bundle.manifest)
    const manifestPath = join(output, 'manifest.json')
    if (await identicalOrMissing(manifestPath, manifestBytes)) {
      for (const [path, bytes] of bundle.files) {
        requireValue(await identicalOrMissing(join(output, path), bytes), '完了済み移行のファイルが欠けています')
      }
      return { changed: false, files: bundle.files.size, nativeItemsImported: false }
    }
    for (const directory of ['original', 'records']) {
      await mkdir(join(output, directory), { recursive: true, mode: 0o700 })
      await assertRegularDirectory(join(output, directory))
    }
    let written = 0
    for (const [path, bytes] of bundle.files) {
      const target = join(output, path)
      if (!(await identicalOrMissing(target, bytes))) {
        await writeFile(target, bytes, { flag: 'wx', mode: 0o600 })
        written += 1
        await afterWrite?.(written)
      }
    }
    await assertUnchanged(bundle)
    const temporary = join(output, `.manifest-${randomUUID()}.tmp`)
    await writeFile(temporary, manifestBytes, { flag: 'wx', mode: 0o600 })
    await rename(temporary, manifestPath)
    return { changed: true, files: bundle.files.size, nativeItemsImported: false }
  } finally {
    await handle.close()
    await unlink(lock)
  }
}
