#!/usr/bin/env python3
"""Atomically exchanges two complete app bundles on the same macOS volume."""

import ctypes
import os
import sys


RENAME_SWAP = 0x00000002
AT_FDCWD = -2


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: atomic-app-swap.py <installed app> <staged app>')
    installed, staged = map(os.path.abspath, sys.argv[1:])
    for path in (installed, staged):
        if not os.path.isdir(path) or not os.path.isfile(os.path.join(path, 'Contents', 'Info.plist')):
            raise SystemExit(f'not a complete app bundle: {path}')
    if os.stat(installed).st_dev != os.stat(staged).st_dev:
        raise SystemExit('app bundles are on different filesystems; atomic swap is unavailable')

    libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
    renameatx_np = libc.renameatx_np
    renameatx_np.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    renameatx_np.restype = ctypes.c_int
    result = renameatx_np(
        AT_FDCWD,
        os.fsencode(installed),
        AT_FDCWD,
        os.fsencode(staged),
        RENAME_SWAP,
    )
    if result != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), f'{installed} <-> {staged}')


if __name__ == '__main__':
    main()
