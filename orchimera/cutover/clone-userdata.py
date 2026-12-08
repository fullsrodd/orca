#!/usr/bin/env python3
"""APFS-clones Orchimera's profile into the official app's, leaving out what is Orchimera's alone.

Clones cost no disk until either side changes a file. Sockets and locks are skipped. Orchimera's
terminal daemon keeps running after it quits: its endpoint is linked into the new profile so the
official app attaches it as a previous-protocol daemon and every running session stays visible.
Usage: clone-userdata.py <from> <to>
"""
import os
import re
import shutil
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
    link_running_daemons(os.path.join(source, 'daemon'), os.path.join(target, 'daemon'))
    apply_orchimera_defaults(os.path.join(target, 'orca-data.json'))
    import glob
    for db in glob.glob(os.path.join(target, 'profiles', '*', 'profile-state.db')):
        apply_orchimera_defaults_sqlite(db)
    print(f'cloned {source} -> {target}')


DAEMON_SOCKET = re.compile(r'^daemon-v(\d+)\.sock$')


def link_running_daemons(source_dir, target_dir):
    """Symlinks each daemon socket and copies its token and pid record (the app reads both by path)."""
    if not os.path.isdir(source_dir):
        return
    os.makedirs(target_dir, mode=0o700, exist_ok=True)
    for name in sorted(os.listdir(source_dir)):
        match = DAEMON_SOCKET.match(name)
        if not match or not stat.S_ISSOCK(os.lstat(os.path.join(source_dir, name)).st_mode):
            continue
        version = match.group(1)
        token = os.path.join(source_dir, f'daemon-v{version}.token')
        if not os.path.isfile(token):
            continue
        os.symlink(os.path.join(source_dir, name), os.path.join(target_dir, name))
        for extra in (f'daemon-v{version}.token', f'daemon-v{version}.pid'):
            if os.path.isfile(os.path.join(source_dir, extra)):
                shutil.copy2(os.path.join(source_dir, extra), os.path.join(target_dir, extra))
        print(f'linked daemon v{version}')


# Settings Orchimera's own UI behaved as, applied to the clone only (the source is never written).
ORCHIMERA_SETTINGS = {
    # The card layout without the primary badge, the repeated branch line or the host chip (SBR-07),
    # with sleeping workspaces marked (SBR-02).
    'experimentalNewWorktreeCardStyle': True,
}


def apply_orchimera_defaults_sqlite(db):
    """The same defaults on a SQLite profile (the live store since 1.4.214), keeping content hashes valid."""
    import hashlib
    import json
    import sqlite3
    con = sqlite3.connect(db)
    docs = dict(con.execute("select domain, payload from profile_state_documents where domain in ('settings', 'ui')"))
    data = {domain: json.loads(payload) for domain, payload in docs.items()}
    data.setdefault('settings', {})
    data.setdefault('ui', {})
    apply_orchimera_defaults_to(data)
    for domain in ('settings', 'ui'):
        payload = json.dumps(data[domain], ensure_ascii=False, separators=(',', ':'))
        if docs.get(domain) is not None and payload != docs[domain]:
            con.execute('update profile_state_documents set payload=?, content_hash=? where domain=?',
                        (payload, hashlib.sha256(payload.encode()).hexdigest(), domain))
    con.commit()
    con.close()


def apply_orchimera_defaults(data_path):
    import json
    if not os.path.exists(data_path):
        return
    with open(data_path, encoding='utf-8') as f:
        data = json.load(f)
    apply_orchimera_defaults_to(data)
    tmp = data_path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f)
    os.replace(tmp, data_path)


def apply_orchimera_defaults_to(data):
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


if __name__ == '__main__':
    main()
