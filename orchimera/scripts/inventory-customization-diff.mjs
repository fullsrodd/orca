#!/usr/bin/env node
// 版名ではなく固定コミットの三者差分を記録する。チェックアウト・本番変更はしない。
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'

const [repository, baseRef, installedRef, targetRef, outputDirectory] = process.argv.slice(2)
if (!outputDirectory) throw new Error('usage: node inventory-customization-diff.mjs <repo> <base> <installed> <target> <output>')
const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', maxBuffer: 24 * 1024 * 1024 })
const commit = (ref) => git('rev-parse', `${ref}^{commit}`).trim()
const refs = { base: commit(baseRef), installed: commit(installedRef), target: commit(targetRef) }
git('merge-base', '--is-ancestor', refs.base, refs.installed)

function changes(from, to) {
  const parts = git('diff', '--no-renames', '--name-status', '-z', from, to).split('\0')
  const result = new Map()
  for (let i = 0; i + 1 < parts.length; i += 2) result.set(parts[i + 1], parts[i])
  return result
}
function tree(ref) {
  const entries = git('ls-tree', '-r', '-z', ref).split('\0').filter(Boolean)
  return new Map(entries.map((entry) => {
    const split = entry.indexOf('\t')
    return [entry.slice(split + 1), entry.slice(0, split)]
  }))
}
const ours = changes(refs.base, refs.installed)
const theirs = changes(refs.base, refs.target)
const installedTree = tree(refs.installed)
const targetTree = tree(refs.target)
const mappingPath = join(resolve(outputDirectory), 'customization-classifications.json')
const mappings = existsSync(mappingPath) ? JSON.parse(readFileSync(mappingPath, 'utf8')) : {}
const validDestinations = new Set(['plugin', 'component', 'host-extension', 'upstream-equivalent', 'non-runtime'])

const rows = [...ours].map(([path, status]) => {
  const mapping = mappings[path]
  if (mapping && (!validDestinations.has(mapping.destination) || !mapping.evidence || !mapping.acceptance)) {
    throw new Error(`分類根拠・受入項目が不足: ${path}`)
  }
  return {
    path,
    installedChange: status,
    upstreamChange: theirs.get(path) ?? null,
    sameAsTarget: installedTree.get(path) === targetTree.get(path),
    destination: mapping?.destination ?? 'unclassified',
    evidence: mapping?.evidence ?? null,
    acceptance: mapping?.acceptance ?? null
  }
}).sort((a, b) => a.path.localeCompare(b.path))
const counts = {
  customizedFiles: rows.length,
  alsoChangedUpstream: rows.filter((row) => row.upstreamChange).length,
  identicalToTarget: rows.filter((row) => row.sameAsTarget).length,
  unclassified: rows.filter((row) => row.destination === 'unclassified').length
}
const report = {
  schemaVersion: 1, refs, counts,
  scope: 'Git追跡ファイルの分岐元→稼働版差分。リポジトリ外の設定・補助アプリ・自宅サーバーは別途棚卸しが必要。',
  complete: counts.unclassified === 0,
  rows
}
mkdirSync(outputDirectory, { recursive: true })
writeFileSync(join(outputDirectory, 'customization-diff.json'), JSON.stringify(report, null, 2) + '\n')
const groups = new Map()
for (const row of rows) {
  const area = row.path.split('/').slice(0, row.path.startsWith('src/') ? 3 : 2).join('/')
  const count = groups.get(area) ?? { files: 0, overlap: 0 }
  count.files += 1
  if (row.upstreamChange) count.overlap += 1
  groups.set(area, count)
}
const md = [
  '# 独自変更の三者差分棚卸し', '',
  `- 分岐元: \`${refs.base}\``, `- 稼働版: \`${refs.installed}\``, `- 移行先本家: \`${refs.target}\``, '',
  `独自差分 ${counts.customizedFiles} ファイル。本家でも変更 ${counts.alsoChangedUpstream}、移行先と同一 ${counts.identicalToTarget}、未分類 ${counts.unclassified}。`, '',
  '**これは全ファイル差分の抽出結果であり、全機能の移行完了を意味しない。**', '',
  '各ファイルを customization-classifications.json で分類し、destination・evidence・acceptanceを記録して再実行する。未分類を自動で「不要」にしない。', '',
  '同じファイルが本家でも変更されているだけでは競合とは断定せず、変更箇所と機能単位で確認する。', '',
  '## 領域別', '', '| 領域 | 独自変更ファイル | 本家でも変更 |', '|---|---:|---:|',
  ...[...groups].sort((a, b) => b[1].files - a[1].files).map(([area, count]) => `| ${area} | ${count.files} | ${count.overlap} |`), '',
  '## Git外の棚卸し（別途必須）', '',
  '- orca-setupの固定署名シェル・反映・復旧・launchd。',
  '- Chrome拡張登録、MCP設定、音声補助、⌥Space、macOS権限。',
  '- 自宅dotサーバー、Hub、記憶・案件・台帳・添付の実データ契約。',
  '- インストール済みアプリの未記録パッチ・実際の起動経路。', ''
]
writeFileSync(join(outputDirectory, 'CUSTOMIZATION-DIFF.md'), md.join('\n'))
console.log(JSON.stringify({ refs, counts, complete: report.complete }, null, 2))
