#!/usr/bin/env python3
"""Termux-owned PTY broker. No shell execution or model-directed tool execution."""
import argparse
import codecs
import hashlib
import hmac
import json
import os
from pathlib import Path
import platform
import pty
import secrets
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, build_opener, HTTPSHandler
from urllib.parse import urlsplit
import ssl

LIMIT = 65536
PORT = 18764


class Broker:
    def __init__(self, home, token):
        if len(token) < 43:
            raise ValueError('Pairing token too short')
        self.home = Path(home).resolve()
        self.root = self.home / 'orchimera-workspace'
        if self.root.is_symlink():
            raise ValueError('Workspace must not be a symlink')
        self.root.mkdir(mode=0o700, exist_ok=True)
        self.state = self.home / '.local/share/orchimera'
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.token = token
        self.lock = threading.RLock()
        self.process = None
        self.mode = None
        self.session_provider = None
        self.fd = None
        self.output = ''
        self.generation = secrets.token_hex(16)
        self.audit = []
        self.approvals = {}
        self.orphaned = self.previous_session_live()
        self.record('broker-start', 'session', 'unverifiable' if self.orphaned else 'ready')

    @staticmethod
    def process_identity(pid):
        stat = Path(f'/proc/{pid}/stat').read_text()
        ticks = stat[stat.rfind(')') + 2:].split()[19]
        return Path('/proc/sys/kernel/random/boot_id').read_text().strip() + ':' + ticks

    def previous_session_live(self):
        lease = self.state / 'session.json'
        if not lease.exists():
            return False
        try:
            info = json.loads(lease.read_text())
            actual = self.process_identity(int(info['pid']))
            return info['identity'] == 'unverifiable' or actual == info['identity']
        except FileNotFoundError:
            return False
        except (OSError, ValueError, KeyError, IndexError):
            return True

    def record(self, action, target, result):
        # Audit stores operation metadata, never prompt/output/token/key contents.
        item = {'time': int(time.time()), 'action': action, 'target': target, 'result': result}
        self.audit = (self.audit + [item])[-100:]
        fd = os.open(self.state / 'audit.jsonl', os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o600)
        with os.fdopen(fd, 'a') as stream:
            stream.write(json.dumps(item) + '\n')

    def snapshot(self):
        with self.lock:
            p = self.process
            status = 'unverifiable' if self.orphaned else ('ready' if p is None else ('live' if p.poll() is None else 'exited'))
            provider = None
            if (self.state / 'cloud.json').exists():
                try:
                    config, _ = load_cloud_config(self.state)
                    provider = {'endpoint': config['endpoint'], 'model': config['model']}
                except (OSError, ValueError, KeyError):
                    pass
            return {'generation': self.generation, 'status': status, 'mode': self.mode, 'provider': provider, 'sessionProvider': self.session_provider,
                    'exitCode': None if p is None else p.poll(), 'output': self.output,
                    'audit': self.audit, 'scope': str(self.root),
                    'device': {'os': platform.system(), 'release': platform.release(),
                               'architecture': platform.machine()}}

    def start(self, data):
        with self.lock:
            if self.orphaned:
                raise ValueError('Previous session may still be live; owner must inspect/stop Termux first')
            if self.process is not None and self.process.poll() is None:
                raise ValueError('Session already live; reconnect instead')
            mode = data['mode']
            if data.get('approved') is not True:
                raise ValueError('Explicit launch approval required')
            if mode == 'local':
                # Paths configured by the owner in Termux, never model-produced argv.
                binary = self.home / '.local/bin/llama-cli'
                model = self.home / '.local/share/orchimera/model.gguf'
                if not binary.is_file() or not model.is_file():
                    raise ValueError('Owner must install llama-cli and model.gguf first')
                self.session_provider = None
                argv = [str(binary), '-m', str(model), '-cnv', '-c', '2048', '-n', '256', '--no-display-prompt']
            elif mode == 'cloud':
                if data.get('externalTransferApproved') is not True:
                    raise ValueError('External transfer and metered API consent required')
                config, _ = load_cloud_config(self.state)
                if data.get('endpoint') != config['endpoint'] or data.get('model') != config['model']:
                    raise ValueError('Provider changed; review external transfer again')
                argv = [sys.executable, str(Path(__file__).resolve()), '--cloud-worker', str(self.state),
                        '--endpoint', config['endpoint'], '--model', config['model']]
                self.session_provider = {'endpoint': config['endpoint'], 'model': config['model']}
            else:
                raise ValueError('Unknown inference mode')
            self.output = ''
            self.mode = mode
            self.generation = secrets.token_hex(16)
            master, slave = pty.openpty()
            # No API keys inherited by the model. Local mode is not an OS network sandbox.
            env = {k: v for k, v in os.environ.items()
                   if k in ('PATH', 'HOME', 'PREFIX', 'TMPDIR', 'LANG', 'LD_LIBRARY_PATH')}
            env['TERM'] = 'dumb'
            try:
                self.process = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave,
                                                cwd=self.root, env=env, start_new_session=True)
            except Exception:
                os.close(master)
                raise
            finally:
                os.close(slave)
            try:
                identity = self.process_identity(self.process.pid)
            except OSError:
                identity = 'unverifiable'
            fd = os.open(self.state / 'session.json', os.O_CREAT | os.O_TRUNC | os.O_WRONLY, 0o600)
            with os.fdopen(fd, 'w') as lease:
                json.dump({'pid': self.process.pid, 'identity': identity, 'generation': self.generation}, lease)
            self.fd = master
            self.record('launch', mode, 'live')
            threading.Thread(target=self.read_output, args=(master, self.process), daemon=True).start()
            return self.snapshot()

    def read_output(self, fd, process):
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        try:
            while True:
                chunk = os.read(fd, 4096)
                if not chunk:
                    break
                with self.lock:
                    text = decoder.decode(chunk)
                    if self.process is process:
                        self.output = (self.output + text)[-LIMIT:]
        except OSError:
            pass
        finally:
            process.wait()
            with self.lock:
                os.close(fd)
                if self.fd == fd:
                    self.fd = None
                if self.process is process:
                    try:
                        (self.state / 'session.json').unlink()
                    except FileNotFoundError:
                        pass
                self.record('exit', 'session', str(process.returncode))

    def input(self, data):
        with self.lock:
            if data['generation'] != self.generation:
                raise ValueError('Stale session; refresh before typing')
            text = data['text']
            if not isinstance(text, str) or len(text.encode()) > 4096 or '\x00' in text:
                raise ValueError('Input limit exceeded')
            if self.fd is None or self.process.poll() is not None:
                raise ValueError('Session exited')
            os.write(self.fd, text.encode())
            self.record('input', 'session', 'sent')
            return {'ok': True}

    def stop(self, data):
        with self.lock:
            if data.get('generation') != self.generation:
                raise ValueError('Stale session')
            p = self.process
            if p is not None and p.poll() is None:
                os.killpg(p.pid, signal.SIGTERM)
                try:
                    p.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    os.killpg(p.pid, signal.SIGKILL)
                    p.wait(timeout=1)
                self.record('stop', 'session', 'exited')
            return self.snapshot()

    def path(self, name):
        if not isinstance(name, str) or not name or Path(name).is_absolute():
            raise ValueError('Relative path required')
        path = self.root / name
        # Deliberately reject links, traversal and directories for the initial MVP.
        if '..' in Path(name).parts or any(p.is_symlink() for p in [path, *path.parents]):
            raise ValueError('Path outside consent scope')
        if not path.resolve().is_relative_to(self.root):
            raise ValueError('Path outside consent scope')
        return path

    def plan(self, data):
        action = data['action']
        if action not in ('list', 'read', 'move', 'import'):
            raise ValueError('Tool not allowed')
        plan = {'action': action}
        if action == 'import':
            path = self.path(data['source'])
            content = data['content']
            if not isinstance(content, str) or len(content.encode('utf-8')) > 16384 or path.exists():
                raise ValueError('Import needs a new name and text up to 16 KiB')
            plan.update(source=data['source'], content=content, bytes=len(content.encode('utf-8')))
        elif action != 'list':
            path = self.path(data['source'])
            if not path.is_file() or path.stat().st_size > LIMIT:
                raise ValueError('Only files up to 64 KiB are allowed')
            plan['source'] = data['source']
            plan['fingerprint'] = hashlib.sha256(path.read_bytes()).hexdigest()
        if action == 'move':
            target = self.path(data['target'])
            if target.exists() or not target.parent.is_dir():
                raise ValueError('Destination must be new and parent must exist')
            plan['target'] = data['target']
        ticket = secrets.token_hex(24)
        self.approvals[ticket] = (time.monotonic() + 60, plan)
        self.approvals = {k: v for k, v in self.approvals.items() if v[0] > time.monotonic()}
        if len(self.approvals) > 100:
            self.approvals.pop(next(iter(self.approvals)))
        return {'ticket': ticket, 'scope': str(self.root), 'plan': {k: v for k, v in plan.items() if k != 'content'}}

    def proposal(self, data):
        # Model output is untrusted data; pressing Review only creates a consent plan.
        for line in reversed(self.output.splitlines()[-100:]):
            try:
                candidate = json.loads(line.strip())
            except ValueError:
                continue
            if isinstance(candidate, dict) and candidate.get('action') in ('list', 'read', 'move'):
                return self.plan(candidate)
        raise ValueError('No supported single-line JSON proposal in recent output')

    def execute(self, data):
        with self.lock:
            if data.get('approved') is not True:
                raise ValueError('Owner approval required')
            expiry, plan = self.approvals.pop(data['ticket'])
            if expiry < time.monotonic():
                raise ValueError('Approval expired')
            action = plan['action']
            if action == 'import':
                path = self.path(plan['source'])
                fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
                with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                    stream.write(plan['content'])
                result = 'Imported selected text; original unchanged'
            elif action == 'list':
                result = sorted(p.name for p in self.root.iterdir() if not p.is_symlink())[:100]
            else:
                path = self.path(plan['source'])
                if path.stat().st_size > LIMIT or hashlib.sha256(path.read_bytes()).hexdigest() != plan['fingerprint']:
                    raise ValueError('File changed; review again')
                if action == 'read':
                    result = path.read_text(encoding='utf-8')
                else:
                    target = self.path(plan['target'])
                    # Hard link + unlink provides no-overwrite semantics on local Termux storage.
                    os.link(path, target, follow_symlinks=False)
                    path.unlink()
                    result = 'Moved within approved workspace'
            self.record(action, plan.get('source', '.'), 'completed')
            return {'result': result}


def load_cloud_config(state):
    config_path = state / 'cloud.json'
    key_path = state / 'cloud.key'
    for path in (config_path, key_path):
        if path.is_symlink() or path.stat().st_mode & 0o077:
            raise ValueError('Cloud config/key must be private files (chmod 600)')
    config = json.loads(config_path.read_text())
    url = urlsplit(config['endpoint'])
    if url.scheme != 'https' or not url.hostname or url.username or url.password or url.fragment or url.query:
        raise ValueError('Explicit HTTPS endpoint required')
    if not isinstance(config['model'], str) or not config['model']:
        raise ValueError('Model required')
    key = key_path.read_text().strip()
    if not key or '\n' in key or '\r' in key:
        raise ValueError('Invalid key file')
    return config, key


def cloud_worker(state, endpoint, model):
    from urllib.request import HTTPRedirectHandler
    class RejectRedirect(HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            raise ValueError('API redirects refused')
    config, key = load_cloud_config(Path(state))
    if config['endpoint'] != endpoint or config['model'] != model:
        raise ValueError('Provider changed before launch; refused')
    # One request per owner input, bounded tokens, no tools and no file upload.
    opener = build_opener(HTTPSHandler(context=ssl.create_default_context()), RejectRedirect())
    print('Cloud inference: each line sends text to the configured provider; API fees may apply.', flush=True)
    for line in sys.stdin:
        if not line.strip():
            continue
        payload = {'model': config['model'], 'messages': [
            {'role': 'system', 'content': 'You are a supervised Android device assistant. Never claim to execute actions. '
             'For an owner-requested file action propose one JSON line: {"action":"list"}, '
             '{"action":"read","source":"relative.txt"}, or {"action":"move","source":"a.txt","target":"b.txt"}. '
             'Only the owner-selected orchimera-workspace is in scope. No shell, send, purchase, credentials or private app access. '
             'The owner must review and approve each action in the app.'},
            {'role': 'user', 'content': line[:4096]}],
                   'max_tokens': 256, 'stream': False}
        try:
            req = Request(config['endpoint'], data=json.dumps(payload).encode(),
                          headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
            with opener.open(req, timeout=45) as response:
                raw = response.read(262145)
                if len(raw) > 262144:
                    raise ValueError('Response too large')
                message = json.loads(raw)['choices'][0]['message']['content']
            print(str(message)[:LIMIT], flush=True)
        except Exception:
            # Provider errors can include credentials and echoed content.
            print('Cloud request failed. Check provider settings privately in Termux.', flush=True)


def handler(broker):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, *args):
            pass

        def do_POST(self):
            if (self.headers.get('Host') != f'127.0.0.1:{self.server.server_port}'
                    or self.headers.get('Origin') is not None
                    or not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + broker.token)):
                self.send_error(403)
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if length < 2 or length > LIMIT:
                    raise ValueError('Invalid request size')
                data = json.loads(self.rfile.read(length))
                operations = {'/snapshot': lambda _: broker.snapshot(), '/start': broker.start,
                              '/input': broker.input, '/stop': broker.stop,
                              '/plan': broker.plan, '/proposal': broker.proposal, '/execute': broker.execute}
                with broker.lock:
                    reply = operations[self.path](data)
                status = 200
            except (ValueError, KeyError, OSError, TypeError):
                reply, status = {'error': 'Request refused; check session, consent and workspace scope'}, 400
            raw = json.dumps(reply).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cloud-worker')
    parser.add_argument('--endpoint')
    parser.add_argument('--model')
    args = parser.parse_args()
    if args.cloud_worker:
        cloud_worker(args.cloud_worker, args.endpoint, args.model)
        return
    token = sys.stdin.readline().strip()
    broker = Broker(Path.home(), token)
    server = ThreadingHTTPServer(('127.0.0.1', PORT), handler(broker))
    server.daemon_threads = True
    server.serve_forever(poll_interval=0.5)


if __name__ == '__main__':
    main()
