#!/usr/bin/env python3
"""Points Claude Code and Codex at the plugins' MCP servers instead of Orchimera's CLI.

orca-browser was `Orchimera.app/.../orca mcp-browser`; the official CLI has no such command, so the
global entry now starts the plugin's server directly. taskgod-ledger replaces the `orca ledger` CLI.
orchimera-sources gives Bots the read-only analysis layer used with their inherited Chathub MCP.
The instruction files get one line saying so. Safe to repeat.
"""
import argparse
import json
import os
import re

HOME = os.path.expanduser('~')
NOTE_MARK = 'taskgod-ledger MCP'
NOTE = ('- 2026-12-02 から `orca ledger` は廃止。同じ操作は taskgod-ledger MCP の ledger_where / ledger_search / '
        'ledger_place / ledger_state / ledger_guide で行う（引数は CLI と同じ意味）。')


def servers(app, plugins):
    node = os.path.join(app, 'Contents/MacOS/Orca')
    return {
        'orca-browser': [node, os.path.join(plugins, 'orchimera-browser/mcp/server.mjs')],
        'taskgod-ledger': [node, os.path.join(plugins, 'orchimera-taskgod/mcp/server.mjs')],
        'orchimera-sources': [node, os.path.join(plugins, 'orchimera-sources/mcp/server.mjs')],
        'orchimera-dot-planning': [node, os.path.join(plugins, 'orchimera-dot-planning/mcp/server.mjs')],
    }


def rewrite_claude(entries):
    path = os.path.join(HOME, '.claude.json')
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    mcp = data.setdefault('mcpServers', {})
    for name, (command, script) in entries.items():
        mcp[name] = {'type': 'stdio', 'command': command, 'args': [script], 'env': {'ELECTRON_RUN_AS_NODE': '1'}}
    tmp = path + '.cutover-tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def toml_block(name, command, script):
    return (f'[mcp_servers.{name}]\ncommand = {json.dumps(command)}\nargs = [{json.dumps(script)}]\n'
            f'env_vars = ["ORCA_WORKTREE_ID", "ORCA_USER_DATA_PATH"]\ntool_timeout_sec = 660\n\n'
            f'[mcp_servers.{name}.env]\nELECTRON_RUN_AS_NODE = "1"\n\n')


def rewrite_codex(entries):
    path = os.path.join(HOME, '.codex/config.toml')
    with open(path, encoding='utf-8') as f:
        text = f.read()
    for name, (command, script) in entries.items():
        # The block and its sub-tables run until the next table that is not mcp_servers.<name>.*
        pattern = re.compile(rf'^\[mcp_servers\.{re.escape(name)}(\.[^\]]+)?\]\n(?:(?!^\[).*\n?)*', re.M)
        text = pattern.sub('', text)
        text = text.rstrip('\n') + '\n\n' + toml_block(name, command, script)
    with open(path + '.cutover-tmp', 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(path + '.cutover-tmp', path)


def add_ledger_note(path):
    if not os.path.exists(path):
        return
    with open(path, encoding='utf-8') as f:
        text = f.read()
    if NOTE_MARK in text:
        return
    heading = re.search(r'^## 仕事の台帳.*\n', text, re.M)
    if not heading:
        return
    text = text[:heading.end()] + '\n' + NOTE + '\n' + text[heading.end():]
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def restore_orchimera(app):
    """Rollback: Orchimera's own `orca mcp-browser`, no taskgod-ledger, no note."""
    cli = os.path.join(app, 'Contents/Resources/bin/orca')
    path = os.path.join(HOME, '.claude.json')
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    mcp = data.setdefault('mcpServers', {})
    mcp['orca-browser'] = {'type': 'stdio', 'command': cli, 'args': ['mcp-browser'], 'env': {}}
    mcp.pop('taskgod-ledger', None)
    mcp.pop('orchimera-sources', None)
    mcp.pop('orchimera-dot-planning', None)
    with open(path + '.cutover-tmp', 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(path + '.cutover-tmp', path)
    path = os.path.join(HOME, '.codex/config.toml')
    with open(path, encoding='utf-8') as f:
        text = f.read()
    for name in ('orca-browser', 'taskgod-ledger', 'orchimera-sources', 'orchimera-dot-planning'):
        text = re.compile(rf'^\[mcp_servers\.{re.escape(name)}(\.[^\]]+)?\]\n(?:(?!^\[).*\n?)*', re.M).sub('', text)
    text = text.rstrip('\n') + '\n\n' + (f'[mcp_servers.orca-browser]\ncommand = {json.dumps(cli)}\nargs = ["mcp-browser"]\n'
                                       'env_vars = ["ORCA_WORKTREE_ID", "ORCA_USER_DATA_PATH"]\ntool_timeout_sec = 660\n')
    with open(path + '.cutover-tmp', 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(path + '.cutover-tmp', path)
    for note_path in (os.path.join(HOME, '.claude/CLAUDE.md'), os.path.join(HOME, '.codex/AGENTS.md')):
        if os.path.exists(note_path):
            with open(note_path, encoding='utf-8') as f:
                text = f.read()
            with open(note_path, 'w', encoding='utf-8') as f:
                f.write(text.replace('\n' + NOTE + '\n', ''))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--app', required=True)
    parser.add_argument('--plugins')
    parser.add_argument('--restore-orchimera', action='store_true')
    args = parser.parse_args()
    if args.restore_orchimera:
        restore_orchimera(args.app)
        print('agent configs point at Orchimera again')
        return
    entries = servers(args.app, args.plugins)
    rewrite_claude(entries)
    rewrite_codex(entries)
    add_ledger_note(os.path.join(HOME, '.claude/CLAUDE.md'))
    add_ledger_note(os.path.join(HOME, '.codex/AGENTS.md'))
    print('agent configs now use the plugin MCP servers')


if __name__ == '__main__':
    main()
