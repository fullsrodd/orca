#!/usr/bin/env python3
"""Proves the TaskGod worker used the isolated legacy clone and left live files unchanged."""
import hashlib
import json
import os
import stat
import sys
import time


def fingerprint(path):
    stat = os.stat(path)
    data = open(path, 'rb').read()
    return {'sha256': hashlib.sha256(data).hexdigest(), 'size': stat.st_size,
            'mtimeNs': stat.st_mtime_ns}


def tree_fingerprint(path):
    if not os.path.exists(path):
        return None
    result = {}
    for current, dirs, files in os.walk(path, followlinks=False):
        dirs.sort()
        files.sort()
        for name in files:
            item = os.path.join(current, name)
            relative = os.path.relpath(item, path)
            mode = os.lstat(item).st_mode
            if os.path.islink(item):
                result[relative] = {'symlink': os.readlink(item)}
            elif stat.S_ISREG(mode):
                result[relative] = fingerprint(item)
    return result


def inside(path, parent):
    return os.path.commonpath((os.path.realpath(path), os.path.realpath(parent))) == os.path.realpath(parent)


def main():
    root, ud = sys.argv[1:3]
    before = json.load(open(os.path.join(root, 'taskgod-proof-before.json'), encoding='utf-8'))
    deadline = time.time() + 45
    imported = f"imported the TaskGod connection ({before['localApi']})"
    plugin_log_path = os.path.join(root, 'taskgod-plugin-logs.json')
    requests_path = os.path.join(root, 'taskgod-requests.jsonl')
    while time.time() < deadline:
        plugin_log = open(plugin_log_path, encoding='utf-8', errors='replace').read() if os.path.exists(plugin_log_path) else ''
        if imported in plugin_log and os.path.exists(requests_path) and os.path.getsize(requests_path):
            break
        time.sleep(1)
    else:
        raise RuntimeError('the worker did not import and read the isolated TaskGod clone')

    if fingerprint(before['sourceConfigPath']) != before['sourceConfig']:
        raise RuntimeError('the live TaskGod config changed during rehearsal')
    if fingerprint(before['sourceTokenPath']) != before['sourceToken']:
        raise RuntimeError('the live TaskGod token changed during rehearsal')
    if before.get('sourceHomeStatePath') and tree_fingerprint(before['sourceHomeStatePath']) != before['sourceHomeState']:
        raise RuntimeError('the source home state changed during rehearsal')
    if not os.path.exists(os.path.join(root, 'offline-sandbox.checked')):
        raise RuntimeError('the app was not proven to run under the localhost-only network sandbox')

    clone = json.load(open(os.path.join(ud, 'dot-taskgod.json'), encoding='utf-8'))
    if clone.get('api') != before['localApi']:
        raise RuntimeError('the cloned TaskGod API is not isolated')
    token_path = clone.get('tokenFile')
    if not isinstance(token_path, str) or not inside(token_path, ud):
        raise RuntimeError('the cloned TaskGod token does not stay inside isolated userData')
    if fingerprint(token_path)['sha256'] != before['sourceToken']['sha256']:
        raise RuntimeError('the isolated TaskGod token is not a byte-for-byte copy')
    if 'TaskGod の接続が未設定です' in plugin_log:
        raise RuntimeError('the worker reported an unconfigured TaskGod connection')

    requests = [json.loads(line) for line in open(requests_path, encoding='utf-8') if line.strip()]
    if not requests or any(item.get('method') != 'GET' for item in requests):
        raise RuntimeError('the rehearsal made a non-read-only TaskGod request')
    print(f"TaskGod rehearsal proof passed: cloned config imported, {len(requests)} local GET request(s), source config/token unchanged, external network denied")


if __name__ == '__main__':
    main()
