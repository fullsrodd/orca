#!/usr/bin/env python3
"""Checks the isolated app remains alive after the full cutover post-start sequence."""

import json
import os
import subprocess
import sys
import time
import urllib.request


PLUGIN_IDS = {
    'local.orchimera-browser', 'local.orchimera-taskgod', 'local.orchimera-agent-care',
    'local.orchimera-sources', 'local.orchimera-dot-planning', 'local.orchimera-workflow',
    'local.orchimera-hub', 'local.orchimera-claudex-archive',
}


def cli(app, user_data, *args):
    env = dict(os.environ, HOME=os.path.join(os.path.dirname(user_data), 'home'), ORCA_USER_DATA_PATH=user_data)
    env.pop('ORCA_CLI_COMMAND', None)
    output = subprocess.check_output(
        [os.path.join(app, 'Contents', 'Resources', 'bin', 'orca'), *args, '--json'],
        env=env,
        text=True,
    )
    return json.loads(output)


def values(value, key):
    found = []
    if isinstance(value, dict):
        if key in value and isinstance(value[key], str):
            found.append(value[key])
        for child in value.values():
            found.extend(values(child, key))
    elif isinstance(value, list):
        for child in value:
            found.extend(values(child, key))
    return found


def app_pids(app, user_data):
    executable = f'{app}/Contents/MacOS/Orca'
    profile = f'--user-data-dir={user_data}'
    output = subprocess.check_output(['/bin/ps', '-axo', 'pid=,command='], text=True)
    return [
        int(line.split(None, 1)[0])
        for line in output.splitlines()
        if executable in line and profile in line
    ]


def main():
    root, user_data, app, port = sys.argv[1:5]
    first = app_pids(app, user_data)
    if len(first) != 1:
        raise RuntimeError(f'expected one isolated app process, got {first}')
    time.sleep(30)
    second = app_pids(app, user_data)
    if second != first:
        raise RuntimeError(f'isolated app did not remain alive: before={first}, after={second}')
    urllib.request.urlopen(f'http://127.0.0.1:{port}/json/list', timeout=3).read()
    if os.path.exists(os.path.join(user_data, 'main-thread-hang.json')):
        raise RuntimeError('isolated app recorded a main-thread hang')

    plugin_result = cli(app, user_data, 'plugin', 'list')
    plugin_entries = plugin_result.get('result', {}).get('plugins', [])
    plugins = {
        entry.get('pluginKey')
        for entry in plugin_entries
        if entry.get('status') in {'running', 'idle'}
        and not entry.get('error')
        and not entry.get('needsReconsent')
    }
    missing = PLUGIN_IDS - plugins
    if missing:
        raise RuntimeError(
            f'missing healthy plugins: {sorted(missing)}; entries={plugin_entries}'
        )
    bots = set(values(cli(app, user_data, 'bot', 'list'), 'name'))
    for name in ('dot', 'rehearsal-codex-app', 'rehearsal-orchimera-app'):
        if name not in bots:
            raise RuntimeError(f'missing migrated Bot: {name}')
    automations = set(values(cli(app, user_data, 'automations', 'list'), 'name'))
    for name in ('dot 先回りチェック', 'dot 案件・担当追跡'):
        if name not in automations:
            raise RuntimeError(f'missing dot automation: {name}')

    manifest_path = os.path.join(root, 'chrome-hosts', 'jp.walkers.orchimera.chrome_relay.json')
    manifest = json.load(open(manifest_path, encoding='utf-8'))
    launcher = manifest.get('path', '')
    if not launcher.startswith(root + os.sep) or not os.path.isfile(launcher):
        raise RuntimeError('Chrome native host escaped the rehearsal root')
    print(f'cutover rehearsal proof passed: pid {first[0]} remained alive, 8 plugins, 3 Bots, dot automations and isolated Chrome host')


if __name__ == '__main__':
    main()
