#!/usr/bin/env python3
"""Makes a cloned Orchimera profile safe to open in the cutover rehearsal app.

Removes what would let it act as this Mac (phone pairing, relay identity, encrypted account
session), points absolute paths into the live profile and ~/.claude at the rehearsal copies,
turns automations off and routes Claude and Codex to the rehearsal stubs.
Usage: rehearse-sanitize.py <rehearsal userData> <live userData> <rehearsal HOME>
"""
import glob
import hashlib
import json
import os
import sqlite3
import sys

REMOVE = ['orca-devices.json', 'orca-devices.json.before-mcp-207a', 'orca-e2ee-keypair.json',
          'paired-desktop-instance-id', 'mobile-ws-fallback-port.json', 'orca-runtime.json',
          'chrome-relay', 'dot-link.json', 'dot-chathub-login.json',
          'profiles/local-default/account-session.json.enc',
          'profiles/local-default/account-session-mutation.json',
          'profiles/local-default/browser-host-client-identity.json']


def main():
    ud, live, home = sys.argv[1:4]
    real_claude = os.path.join(os.path.expanduser('~'), '.claude')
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
