#!/usr/bin/env node
import { buildHistoryBundle, writeHistoryBundle } from './dot-history-bundle.mjs'

const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('node migrate-dot-history.mjs --source <旧userDataのコピー> [--apply --output <新規保存先>]\n既定は検証・計画のみ。本家Itemsへの反映は行いません。')
} else {
  const flags = new Set(['--source', '--output', '--apply'])
  const values = {}
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i]
    if (!flags.has(key) || key in values) throw new Error(`不正な引数: ${key}`)
    values[key] = key === '--apply' ? true : args[++i]
    if (!values[key] || (key !== '--apply' && values[key].startsWith('--'))) throw new Error(`${key} の値が必要です`)
  }
  if (!values['--source']) throw new Error('--source が必要です')
  const bundle = await buildHistoryBundle(values['--source'])
  if (values['--apply']) {
    if (!values['--output']) throw new Error('--apply には --output が必要です')
    console.log(JSON.stringify(await writeHistoryBundle(bundle, values['--output'])))
  } else {
    console.log(JSON.stringify({ mode: 'dry-run', sources: bundle.manifest.sources, messages: bundle.manifest.messages, nativeItemsImported: false }, null, 2))
  }
}
