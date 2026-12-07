// render-manifests: the pure renderer and the command-line rules, on copies of the templates in a
// temp folder only (the repo's plugins/*/orca-plugin.json are never written).
import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { main, renderManifest, resolveTargets } from '../../scripts/render-manifests.mjs'

const PLUGINS = fileURLToPath(new URL('../../plugins/', import.meta.url))
const root = mkdtempSync(join(process.env.TEST_TMPDIR || tmpdir(), 'render-'))
test.after(() => rmSync(root, { recursive: true, force: true }))

const templates = readdirSync(PLUGINS)
  .filter((name) => existsSync(join(PLUGINS, name, 'orca-plugin.template.json')))
  .map((name) => ({ name, text: readFileSync(join(PLUGINS, name, 'orca-plugin.template.json'), 'utf8') }))

/** The previous script's output, for the macOS comparison. */
const before = (text, app, dir) => {
  const out = text.replaceAll('${ORCA_APP}', app).replaceAll('${PLUGIN_DIR}', dir)
  return out.endsWith('\n') ? out : `${out}\n`
}

test('macOS: the same manifests as before for an Orca.app', () => {
  assert.ok(templates.length >= 4)
  const targets = resolveTargets({ platform: 'darwin', argv: ['/Applications/Test Orca.app'] })
  assert.deepEqual(targets, {
    app: '/Applications/Test Orca.app',
    executable: '/Applications/Test Orca.app/Contents/MacOS/Orca',
    cli: '/Applications/Test Orca.app/Contents/Resources/bin/orca'
  })
  for (const { name, text } of templates) {
    const dir = `/repo/plugins/${name}`
    assert.equal(renderManifest(text, { ...targets, pluginDir: dir }).text, before(text, '/Applications/Test Orca.app', dir), name)
  }
  assert.equal(resolveTargets({ platform: 'darwin', argv: [] }).app, '/Applications/Orca.app')
})

test('Linux and Windows: no .app is guessed; without --executable it fails with a reason', () => {
  for (const platform of ['linux', 'win32']) {
    const result = resolveTargets({ platform, argv: [] })
    assert.match(result.error, /推測しません。--executable <絶対パス> を指定してください/, platform)
    assert.match(resolveTargets({ platform, argv: ['/opt/Orca.app'] }).error, /--executable/, platform)
  }
  assert.match(resolveTargets({ platform: 'linux', argv: ['--executable', 'relative/orca'] }).error, /絶対パス/)
  assert.match(resolveTargets({ platform: 'win32', argv: ['--executable', 'Orca\\orca.exe'] }).error, /絶対パス/)
})

test('Linux and Windows with --executable (and --cli): manifests name exactly those, nothing of a .app', () => {
  const cases = [
    ['linux', '/opt/orca/orca', '/opt/orca/bin/orca', '/srv/plugins'],
    ['win32', 'C:\\Program Files\\Orca\\Orca.exe', 'C:\\Program Files\\Orca\\bin\\orca.cmd', 'C:\\plugins']
  ]
  for (const [platform, executable, cli, base] of cases) {
    const targets = resolveTargets({ platform, argv: ['--executable', executable, '--cli', cli] })
    assert.deepEqual(targets, { executable, cli }, platform)
    for (const { name, text } of templates) {
      const result = renderManifest(text, { ...targets, pluginDir: `${base}/${name}` })
      assert.ok(result.text, `${platform} ${name}: ${result.error}`)
      assert.doesNotMatch(result.text, /Contents\/MacOS|\.app|\$\{ORCA_APP\}|\$\{PLUGIN_DIR\}/, `${platform} ${name}`)
      const manifest = JSON.parse(result.text)
      for (const server of manifest.contributes?.mcpServers ?? []) {
        assert.equal(server.command, executable)
        assert.equal(server.args[0], `${base}/${name}/mcp/server.mjs`)
      }
      if (name === 'orchimera-browser') assert.equal(manifest.contributes.mcpServers[0].env.ORCHIMERA_ORCA_CLI, cli)
    }
    // A template that needs the CLI path fails without --cli instead of half-filling it.
    const browser = templates.find((t) => t.name === 'orchimera-browser')
    assert.match(renderManifest(browser.text, { executable, pluginDir: base }).error, /--cli/)
  }
})

function pluginsCopy() {
  const dir = mkdtempSync(join(root, 'plugins-'))
  for (const { name } of templates) {
    mkdirSync(join(dir, name))
    cpSync(join(PLUGINS, name, 'orca-plugin.template.json'), join(dir, name, 'orca-plugin.template.json'))
  }
  return dir
}

test('the command line writes into the given folder only, checks the executable, and writes nothing on failure', () => {
  const exe = join(root, 'orca-exe')
  writeFileSync(exe, '')
  const logs = []
  const errors = []
  const io = { log: (line) => logs.push(line), error: (line) => errors.push(line) }
  // Linux without --cli: the browser template needs it, so nothing at all is written.
  const failing = pluginsCopy()
  assert.equal(main({ argv: ['--executable', exe, '--plugins-dir', failing], platform: 'linux', ...io }), 1)
  assert.ok(templates.every(({ name }) => !existsSync(join(failing, name, 'orca-plugin.json'))))
  assert.match(errors.at(-1), /--cli/)
  // A missing executable is refused before anything is read.
  assert.equal(main({ argv: ['--executable', join(root, 'missing'), '--cli', exe, '--plugins-dir', failing], platform: 'linux', ...io }), 1)
  assert.match(errors.at(-1), /見つかりません/)
  // No --executable outside macOS.
  assert.equal(main({ argv: ['--plugins-dir', failing], platform: 'win32', ...io }), 1)
  assert.ok(templates.every(({ name }) => !existsSync(join(failing, name, 'orca-plugin.json'))))
  // With both paths, every plugin in the folder gets its manifest.
  const ok = pluginsCopy()
  assert.equal(main({ argv: ['--executable', exe, '--cli', exe, '--plugins-dir', ok], platform: 'linux', ...io }), 0)
  for (const { name } of templates) {
    const manifest = JSON.parse(readFileSync(join(ok, name, 'orca-plugin.json'), 'utf8'))
    for (const server of manifest.contributes?.mcpServers ?? []) {
      assert.equal(server.command, exe, name)
      assert.equal(server.args[0], join(ok, name, 'mcp', 'server.mjs'), name)
    }
  }
})

// CYCLE-031 revision 1: started through a symlink to the script, the command line still runs.
test('run through a symlink to the script, the command line writes (and reports) as before', () => {
  const script = fileURLToPath(new URL('../../scripts/render-manifests.mjs', import.meta.url))
  const linkDir = mkdtempSync(join(root, 'link-'))
  const link = join(linkDir, 'render-manifests.mjs')
  symlinkSync(script, link)
  const exe = join(root, 'orca-exe-link')
  writeFileSync(exe, '')
  const out = pluginsCopy()
  const run = spawnSync(process.execPath, [link, '--executable', exe, '--cli', exe, '--plugins-dir', out], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /wrote orca-plugin\.json/)
  for (const { name } of templates) assert.ok(existsSync(join(out, name, 'orca-plugin.json')), name)
  // A failure through the link is reported, not silent.
  const none = pluginsCopy()
  const failed = spawnSync(process.execPath, [link, '--plugins-dir', none], { encoding: 'utf8', env: { ...process.env } })
  if (process.platform !== 'darwin') {
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /--executable/)
  } else {
    // On macOS the default /Applications/Orca.app may or may not exist; either way it must not be silent.
    assert.ok(failed.status === 1 ? /見つかりません|--cli/.test(failed.stderr) : /wrote/.test(failed.stdout), failed.stderr + failed.stdout)
  }
})
