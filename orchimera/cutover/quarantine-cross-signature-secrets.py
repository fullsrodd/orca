#!/usr/bin/env python3
"""Moves sealed cloud sessions aside before a differently signed app opens a cloned profile."""

import glob
import os
import shutil
import sys


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: quarantine-cross-signature-secrets.py <userData> <backup dir>')
    user_data, backup = map(os.path.abspath, sys.argv[1:])
    moved = 0
    for source in glob.glob(os.path.join(user_data, 'profiles', '*', 'account-session.json.enc')):
        profile = os.path.basename(os.path.dirname(source))
        target = os.path.join(backup, profile, 'account-session.json.enc')
        os.makedirs(os.path.dirname(target), mode=0o700, exist_ok=True)
        if os.path.exists(target):
            raise SystemExit(f'backup already exists: {target}')
        shutil.move(source, target)
        moved += 1
    print(f'quarantined {moved} sealed cloud session(s)')


if __name__ == '__main__':
    main()
