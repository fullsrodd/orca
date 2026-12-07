#!/usr/bin/env python3
"""MCP stdio server relaying phone tools to the Orchimera app's accessibility service."""
import json
import stat
import sys
import urllib.error
import urllib.request
from pathlib import Path

API = 'http://127.0.0.1:18766'
TOKEN_FILE = Path.home() / '.local/share/orchimera/phone.token'
PROTOCOL = '2025-06-18'
CONFIRM = ' Each action waits for the owner to approve a card on the phone screen. ' \
    'If the result is denied, do not retry the same action without asking. ' \
    'If it is refused_needs_owner, ask the owner to do it themselves.'
NODE = {'type': 'string', 'description': 'Node id from the latest phone_screen, e.g. "n12".'}
COORD = {'type': 'number', 'minimum': 0}
EMPTY = {'type': 'object', 'properties': {}, 'additionalProperties': False}

TOOLS = {
    'phone_screen': ('screen', 'Read the foreground app and a summary of its accessibility tree. '
                     'No approval needed. Node ids reset on every call; password fields are never returned.', EMPTY),
    'phone_tap': ('tap', 'Tap a node (preferred) or screen coordinates.' + CONFIRM, {
        'type': 'object', 'properties': {'node': NODE, 'x': COORD, 'y': COORD}, 'additionalProperties': False}),
    'phone_type': ('type', 'Replace the text of an editable node. Password fields are refused.' + CONFIRM, {
        'type': 'object', 'properties': {'node': NODE, 'text': {'type': 'string', 'maxLength': 2000}},
        'required': ['node', 'text'], 'additionalProperties': False}),
    'phone_scroll': ('scroll', 'Scroll the screen, or a scrollable node, in a direction.' + CONFIRM, {
        'type': 'object', 'properties': {
            'direction': {'type': 'string', 'enum': ['up', 'down', 'left', 'right']}, 'node': NODE},
        'required': ['direction'], 'additionalProperties': False}),
    'phone_swipe': ('swipe', 'Swipe between two screen coordinates.' + CONFIRM, {
        'type': 'object', 'properties': {
            'x1': COORD, 'y1': COORD, 'x2': COORD, 'y2': COORD,
            'duration_ms': {'type': 'integer', 'minimum': 50, 'maximum': 3000}},
        'required': ['x1', 'y1', 'x2', 'y2'], 'additionalProperties': False}),
    'phone_back': ('back', 'Press the system back button.' + CONFIRM, EMPTY),
    'phone_home': ('home', 'Go to the home screen.' + CONFIRM, EMPTY),
    'phone_recents': ('recents', 'Open the recent apps list.' + CONFIRM, EMPTY),
    'phone_launch_app': ('launch', 'Launch an installed app by Android package name.' + CONFIRM, {
        'type': 'object', 'properties': {'package': {'type': 'string'}},
        'required': ['package'], 'additionalProperties': False}),
}
NOT_DONE = {'denied', 'refused_needs_owner', 'refused_password', 'not_editable', 'not_installed', 'failed', 'error'}
# The phone API is loopback only; a Termux HTTP(S)_PROXY must never see the bearer token.
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def read_token(path=None):
    path = Path(path or TOKEN_FILE)
    info = path.stat()
    if info.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise PermissionError(f'{path} must be chmod 600')
    token = path.read_text().strip()
    if not token:
        raise ValueError(f'{path} is empty')
    return token


def call_api(operation, arguments, api=API, token_file=None):
    request = urllib.request.Request(
        f'{api}/{operation}', data=json.dumps(arguments).encode(), method='POST',
        headers={'Authorization': 'Bearer ' + read_token(token_file), 'Content-Type': 'application/json'})
    try:
        with OPENER.open(request, timeout=90) as response:
            return json.loads(response.read(1_048_576))
    except urllib.error.HTTPError as error:
        try:
            body = json.loads(error.read(65536))
        except ValueError:
            body = {}
        if error.code == 403:
            body.setdefault('message', 'Token rejected. Re-run the Orchimera phone setup command in Termux.')
        return {'result': 'error', 'status': error.code, **body}
    except urllib.error.URLError as error:
        return {'result': 'error', 'error': 'unreachable', 'message':
                f'Phone control is not reachable ({error.reason}). Ask the owner to turn on '
                'Orchimera in Android Settings > Accessibility.'}


def handle(message, api=API, token_file=None):
    method, ident = message.get('method'), message.get('id')
    if ident is None:
        return None
    if method == 'initialize':
        version = (message.get('params') or {}).get('protocolVersion') or PROTOCOL
        result = {'protocolVersion': version, 'capabilities': {'tools': {}},
                  'serverInfo': {'name': 'orchimera-phone', 'version': '1'}}
    elif method == 'ping':
        result = {}
    elif method == 'tools/list':
        result = {'tools': [{'name': name, 'description': text, 'inputSchema': schema}
                            for name, (_, text, schema) in TOOLS.items()]}
    elif method == 'tools/call':
        params = message.get('params') or {}
        tool = TOOLS.get(params.get('name'))
        if tool is None:
            return {'jsonrpc': '2.0', 'id': ident, 'error': {'code': -32602, 'message': 'Unknown tool'}}
        try:
            outcome = call_api(tool[0], params.get('arguments') or {}, api, token_file)
        except (OSError, ValueError) as error:
            outcome = {'result': 'error', 'message': str(error)}
        result = {'content': [{'type': 'text', 'text': json.dumps(outcome, ensure_ascii=False)}],
                  'isError': outcome.get('result') in NOT_DONE}
    else:
        return {'jsonrpc': '2.0', 'id': ident, 'error': {'code': -32601, 'message': 'Method not found'}}
    return {'jsonrpc': '2.0', 'id': ident, 'result': result}


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            message = json.loads(line)
            if not isinstance(message, dict):
                raise ValueError('not an object')
            reply = handle(message)
        except ValueError:
            reply = {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Parse error'}}
        if reply is not None:
            sys.stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
            sys.stdout.flush()


if __name__ == '__main__':
    main()
