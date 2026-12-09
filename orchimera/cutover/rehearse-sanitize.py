#!/usr/bin/env python3
"""Makes a cloned Orchimera profile safe to open in the cutover rehearsal app.

Removes what would let it act as this Mac (phone pairing, relay identity, encrypted account
session), points absolute paths into the live profile and ~/.claude at the rehearsal copies,
turns automations off and routes Claude and Codex to the rehearsal stubs.
The legacy TaskGod config is first proven to be an unchanged clone, then its token is copied into
the rehearsal profile and its API is redirected to the local rehearsal server. A baseline records
the live config/token fingerprints so the proof step can establish that neither was written.
Usage: rehearse-sanitize.py <rehearsal userData> <source userData> <rehearsal HOME>
       <local TaskGod API> [<source token>] [<source home state>]
"""
import glob
import hashlib
import json
import os
import sqlite3
import stat
import sys

REMOVE = ['orca-devices.json', 'orca-devices.json.before-mcp-207a', 'orca-e2ee-keypair.json',
          'paired-desktop-instance-id', 'mobile-ws-fallback-port.json', 'orca-runtime.json',
          'chrome-relay', 'dot-link.json', 'dot-chathub-login.json',
          'DevToolsActivePort', 'main-thread-hang.json', 'hang-captures',
          'profiles/local-default/account-session.json.enc',
          'profiles/local-default/account-session-mutation.json',
          'profiles/local-default/browser-host-client-identity.json']


def fingerprint(path):
    stat = os.stat(path)
    data = open(path, 'rb').read()
    return {'sha256': hashlib.sha256(data).hexdigest(), 'size': stat.st_size,
            'mtimeNs': stat.st_mtime_ns}


def tree_fingerprint(path):
    if not os.path.exists(path):
        return None
    result = {}
    for root, dirs, files in os.walk(path, followlinks=False):
        dirs.sort()
        files.sort()
        for name in files:
            item = os.path.join(root, name)
            relative = os.path.relpath(item, path)
            mode = os.lstat(item).st_mode
            if os.path.islink(item):
                result[relative] = {'symlink': os.readlink(item)}
            elif stat.S_ISREG(mode):
                result[relative] = fingerprint(item)
    return result


def sanitize_taskgod(ud, live, local_api, source_token=None, source_home_state=None):
    source_path = os.path.join(live, 'dot-taskgod.json')
    clone_path = os.path.join(ud, 'dot-taskgod.json')
    source = open(source_path, 'rb').read()
    clone = open(clone_path, 'rb').read()
    source_hash = hashlib.sha256(source).hexdigest()
    if hashlib.sha256(clone).hexdigest() != source_hash:
        raise RuntimeError('the cloned TaskGod config does not match the live source')

    config = json.loads(clone)
    token_file = source_token or config.get('tokenFile')
    if not isinstance(token_file, str) or not token_file:
        raise RuntimeError('the live TaskGod config has no tokenFile to isolate')
    if not os.path.isabs(token_file):
        token_file = os.path.join(live, token_file)
    token = open(token_file, 'rb').read()
    secrets = os.path.join(ud, 'rehearsal-secrets')
    os.makedirs(secrets, mode=0o700, exist_ok=True)
    isolated_token = os.path.join(secrets, 'taskgod-token')
    with open(isolated_token, 'wb') as output:
        output.write(token)
    os.chmod(isolated_token, 0o600)

    config['api'] = local_api.rstrip('/')
    config['tokenFile'] = isolated_token
    config.pop('token', None)
    with open(clone_path, 'w', encoding='utf-8') as output:
        json.dump(config, output, ensure_ascii=False, separators=(',', ':'))
        output.write('\n')

    proof = {
        'sourceConfigPath': source_path,
        'sourceConfig': fingerprint(source_path),
        'cloneSourceSha256': source_hash,
        'sourceTokenPath': token_file,
        'sourceToken': fingerprint(token_file),
        'isolatedTokenPath': isolated_token,
        'isolatedTokenSha256': hashlib.sha256(token).hexdigest(),
        'localApi': local_api.rstrip('/'),
        'sourceHomeStatePath': source_home_state,
        'sourceHomeState': tree_fingerprint(source_home_state) if source_home_state else None,
    }
    with open(os.path.join(os.path.dirname(ud), 'taskgod-proof-before.json'), 'w', encoding='utf-8') as output:
        json.dump(proof, output, ensure_ascii=False, indent=2)
        output.write('\n')


def main():
    ud, live, home, local_api = sys.argv[1:5]
    source_token = sys.argv[5] if len(sys.argv) > 5 else None
    source_home_state = sys.argv[6] if len(sys.argv) > 6 else None
    sanitize_taskgod(ud, live, local_api, source_token, source_home_state)
    real_claude = os.environ.get('REHEARSAL_SOURCE_CLAUDE', os.path.join(os.path.expanduser('~'), '.claude'))
    for name in REMOVE:
        path = os.path.join(ud, name)
        if os.path.isdir(path) and not os.path.islink(path):
            import shutil
            shutil.rmtree(path)
        elif os.path.lexists(path):
            os.remove(path)

    sessions = os.path.join(ud, 'agent-sessions', 'agent-sessions.json')
    if os.path.exists(sessions):
        text = open(sessions, encoding='utf-8').read()
        text = text.replace(live, ud).replace(json.dumps(real_claude)[1:-1], os.path.join(home, '.claude'))
        open(sessions, 'w', encoding='utf-8').write(text)

    for db in glob.glob(os.path.join(ud, 'profiles', '*', 'profile-state.db')):
        con = sqlite3.connect(db)
        rows = con.execute('select domain, payload from profile_state_documents').fetchall()
        for domain, payload in rows:
            new = payload.replace(live, ud)
            if domain == 'automations':
                items = json.loads(new)
                for item in items:
                    item['enabled'] = False
                new = json.dumps(items, ensure_ascii=False, separators=(',', ':'))
            if domain == 'settings':
                settings = json.loads(new)
                overrides = settings.get('agentCmdOverrides') or {}
                overrides.update({'claude': os.path.join(home, 'bin', 'claude'),
                                  'codex': os.path.join(home, 'bin', 'codex')})
                settings['agentCmdOverrides'] = overrides
                new = json.dumps(settings, ensure_ascii=False, separators=(',', ':'))
            if new != payload:
                con.execute('update profile_state_documents set payload=?, content_hash=? where domain=?',
                            (new, hashlib.sha256(new.encode()).hexdigest(), domain))
        con.commit()
        con.close()
    print('sanitized', ud)


if __name__ == '__main__':
    main()
