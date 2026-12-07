#!/usr/bin/env python3
"""APFS-clones Orchimera's profile into the official app's, leaving out what is Orchimera's alone.

Clones cost no disk until either side changes a file. Sockets, locks and Orchimera's own terminal
daemon copies are skipped: the official app starts its own.
Usage: clone-userdata.py <from> <to>
"""
import os
import stat
import subprocess
import sys

SKIP_TOP = {'daemon', 'daemon-host', 'orca-runtime.json', 'SingletonLock', 'SingletonSocket', 'SingletonCookie',
            'chrome-relay.sock', 'Crashpad'}


def main():
    source, target = sys.argv[1], sys.argv[2]
    if os.path.exists(target):
        sys.exit(f'{target} already exists')
    os.makedirs(target)
    failures = []
    for name in sorted(os.listdir(source)):
        path = os.path.join(source, name)
        mode = os.lstat(path).st_mode
        if name in SKIP_TOP or stat.S_ISSOCK(mode) or name.endswith('.sock'):
            continue
        result = subprocess.run(['/bin/cp', '-c', '-R', '-p', path, os.path.join(target, name)],
                                capture_output=True, text=True)
        # Sockets deeper down cannot be copied and are not needed; anything else is a real failure.
        real = [line for line in result.stderr.splitlines() if line and 'is a socket' not in line]
        if result.returncode != 0 and real:
            failures.extend(real)
    if failures:
        sys.exit('clone failed:\n' + '\n'.join(failures[:20]))
    apply_orchimera_defaults(os.path.join(target, 'orca-data.json'))
    print(f'cloned {source} -> {target}')


# Settings Orchimera's own UI behaved as, applied to the clone only (the source is never written).
ORCHIMERA_SETTINGS = {
    # The card layout without the primary badge, the repeated branch line or the host chip (SBR-07),
    # with sleeping workspaces marked (SBR-02).
    'experimentalNewWorktreeCardStyle': True,
}


def apply_orchimera_defaults(data_path):
    import json
    if not os.path.exists(data_path):
        return
    with open(data_path, encoding='utf-8') as f:
        data = json.load(f)
    settings = data.setdefault('settings', {})
    for key, value in ORCHIMERA_SETTINGS.items():
        settings.setdefault(key, value)
    # The sidebar's status groups in Orchimera's order (SBR-13): needs a look, in progress, todo,
    # the person's own statuses, then done. Unknown ids are kept, only reordered.
    ui = data.setdefault('ui', {})
    statuses = ui.get('workspaceStatuses')
    if isinstance(statuses, list) and statuses:
        first = ['in-review', 'in-progress', 'todo']
        rank = lambda s: first.index(s.get('id')) if s.get('id') in first else (99 if s.get('id') == 'completed' else 50)
        ui['workspaceStatuses'] = sorted(statuses, key=rank)
    else:
        ui['workspaceStatuses'] = [
            {'id': 'in-review', 'label': 'In review', 'color': 'conductor-review', 'icon': 'conductor-review'},
            {'id': 'in-progress', 'label': 'In progress', 'color': 'conductor-progress', 'icon': 'conductor-progress'},
            {'id': 'todo', 'label': 'Todo', 'color': 'neutral', 'icon': 'circle'},
            {'id': 'completed', 'label': 'Done', 'color': 'conductor-done', 'icon': 'conductor-done'},
        ]
    tmp = data_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f)
    os.replace(tmp, data_path)


if __name__ == '__main__':
    main()
