#!/usr/bin/env python3
"""Moves the external Orchimera keepalive between the old and official Orca profiles."""
import argparse
import os

HOME = os.path.expanduser('~')
PATH = os.path.join(HOME, 'orca-setup/orchimera-keepalive.py')
OLD_USER_DATA = "USER_DATA = os.path.join(HOME, 'Library/Application Support/Claudex Orca')"
NEW_USER_DATA = "USER_DATA = os.path.join(HOME, 'Library/Application Support/orca')"
OLD_PROCESS = '''def app_process():
    """(pid, elapsed seconds, cpu seconds) of the argument-less app process, or None.

    The bundled CLI runs the same executable with arguments, so only an exact match is the app.
    """
    out = subprocess.run(['/bin/ps', '-axo', 'pid=,etime=,time=,command='],
                         capture_output=True, text=True, timeout=20).stdout
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 4 and parts[3] == EXECUTABLE:
            return int(parts[0]), clock(parts[1]), clock(parts[2])
    return None
'''
NEW_PROCESS = '''def app_process():
    """(pid, elapsed seconds, cpu seconds) for this profile's desktop app, or None.

    The official app keeps its local CDP flags in argv. Its runtime metadata is the ownership proof;
    a bundled CLI or an isolated profile has another pid or userData.
    """
    runtime_pid = load(RUNTIME_META).get('pid')
    if not isinstance(runtime_pid, int) or not alive(runtime_pid):
        return None
    out = subprocess.run(['/bin/ps', '-axo', 'pid=,etime=,time=,command='],
                         capture_output=True, text=True, timeout=20).stdout
    for line in out.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 4 and int(parts[0]) == runtime_pid and parts[3].startswith(EXECUTABLE):
            return runtime_pid, clock(parts[1]), clock(parts[2])
    return None
'''
OLD_ANSWERS = """    try:
        with opener.open(f'http://127.0.0.1:{port}/', timeout=8) as response:
            return response.status == 200
    except OSError:
        return False"""
# Orca 1.4.28x answers 404 on / when no web client is bundled; any HTTP status proves the main
# process is answering, so only a timeout or refused connection counts as frozen.
NEW_ANSWERS = """    try:
        with opener.open(f'http://127.0.0.1:{port}/', timeout=8) as response:
            return response.status == 200
    except urllib.error.HTTPError:
        return True
    except OSError:
        return False"""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--restore-orchimera', action='store_true')
    args = parser.parse_args()
    with open(PATH, encoding='utf-8') as f:
        text = f.read()
    before_data, after_data = (NEW_USER_DATA, OLD_USER_DATA) if args.restore_orchimera else (OLD_USER_DATA, NEW_USER_DATA)
    before_process, after_process = (NEW_PROCESS, OLD_PROCESS) if args.restore_orchimera else (OLD_PROCESS, NEW_PROCESS)
    if before_data not in text and after_data not in text:
        raise SystemExit('keepalive userData shape changed')
    if before_process not in text and after_process not in text:
        raise SystemExit('keepalive process shape changed')
    before_answers, after_answers = (NEW_ANSWERS, OLD_ANSWERS) if args.restore_orchimera else (OLD_ANSWERS, NEW_ANSWERS)
    if before_answers not in text and after_answers not in text:
        raise SystemExit('keepalive answers shape changed')
    text = text.replace(before_data, after_data).replace(before_process, after_process)
    text = text.replace(before_answers, after_answers)
    if 'import urllib.error' not in text:
        text = text.replace('import urllib.request', 'import urllib.error\nimport urllib.request')
    with open(PATH + '.cutover-tmp', 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(PATH + '.cutover-tmp', PATH)
    print('keepalive now watches ' + ('Orchimera' if args.restore_orchimera else 'official Orca'))


if __name__ == '__main__':
    main()
