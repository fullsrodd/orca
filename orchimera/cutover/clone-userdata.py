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
    print(f'cloned {source} -> {target}')


if __name__ == '__main__':
    main()
