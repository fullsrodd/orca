import io
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('agent', Path(__file__).with_name('local_agent.py'))
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        self.token = secrets.token_hex(32)
        self.broker = agent.Broker(self.home, self.token)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), agent.handler(self.broker))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.broker.stop({'generation': self.broker.generation})
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def request(self, operation='snapshot', body=None, token=None, origin=None, host=None):
        conn = HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        headers = {'Authorization': 'Bearer ' + (token or self.token)}
        if origin:
            headers['Origin'] = origin
        if host:
            headers['Host'] = host
        conn.request('POST', '/' + operation, json.dumps(body or {}), headers)
        response = conn.getresponse()
        status, raw = response.status, response.read()
        conn.close()
        return status, raw

    def install_fixture_model(self):
        # Fixture verifies real PTY lifecycle, not actual model quality or Android inference.
        binary = self.home / '.local/bin/llama-cli'
        binary.parent.mkdir(parents=True)
        binary.write_text('#!/usr/bin/python3\nimport sys,time\nprint("PTY READY", flush=True)\nfor s in sys.stdin:\n print("reply:"+s, flush=True)\n')
        binary.chmod(0o700)
        (self.broker.state / 'model.gguf').write_bytes(b'fixture')

    def wait_output(self, value):
        for _ in range(100):
            if value in self.broker.snapshot()['output']:
                return
            time.sleep(.01)
        self.fail('PTY output missing: ' + value)

    def test_auth_origin_host_and_unknown_operation(self):
        self.assertEqual(self.request(token='wrong')[0], 403)
        self.assertEqual(self.request(origin='https://hostile.invalid')[0], 403)
        self.assertEqual(self.request(host='hostile.invalid')[0], 403)
        self.assertEqual(self.request(operation='shell')[0], 400)
        self.assertEqual(self.request()[0], 200)

    def test_no_inference_without_consent(self):
        with self.assertRaises(ValueError):
            self.broker.start({'mode': 'local'})
        with self.assertRaises(ValueError):
            self.broker.start({'mode': 'cloud', 'approved': True})
        self.assertIsNone(self.broker.process)

    def test_missing_local_model_is_explicit(self):
        with self.assertRaisesRegex(ValueError, 'install'):
            self.broker.start({'mode': 'local', 'approved': True})

    def test_real_pty_input_resume_stop_and_stale_generation(self):
        self.install_fixture_model()
        snapshot = self.broker.start({'mode': 'local', 'approved': True})
        generation = snapshot['generation']
        self.wait_output('PTY READY')
        pid = self.broker.process.pid
        self.broker.input({'generation': generation, 'text': 'hello\n'})
        self.wait_output('reply:hello')
        status, raw = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw)['generation'], generation)
        self.assertEqual(pid, self.broker.process.pid)
        with self.assertRaises(ValueError):
            self.broker.start({'mode': 'local', 'approved': True})
        with self.assertRaises(ValueError):
            self.broker.input({'generation': 'old', 'text': 'wrong\n'})
        stopped = self.broker.stop({'generation': generation})
        self.assertEqual(stopped['status'], 'exited')
        self.assertIsNotNone(stopped['exitCode'])
        # Wait for reader cleanup before reusing OS descriptor numbers.
        for _ in range(100):
            if self.broker.fd is None:
                break
            time.sleep(.01)
        next_snapshot = self.broker.start({'mode': 'local', 'approved': True})
        self.assertNotEqual(next_snapshot['generation'], generation)
        with self.assertRaises(ValueError):
            self.broker.stop({'generation': generation})

    def test_file_plan_read_move_and_single_use(self):
        (self.broker.root / 'memo.txt').write_text('owner selected content')
        for action in ('read', 'move'):
            plan = self.broker.plan({'action': action, 'source': 'memo.txt', 'target': 'archived.txt'})
            self.assertTrue((self.broker.root / 'memo.txt').exists())
            with self.assertRaises(ValueError):
                self.broker.execute({'ticket': plan['ticket'], 'approved': False})
            result = self.broker.execute({'ticket': plan['ticket'], 'approved': True})
            self.assertIn('result', result)
            with self.assertRaises(KeyError):
                self.broker.execute({'ticket': plan['ticket'], 'approved': True})
        self.assertFalse((self.broker.root / 'memo.txt').exists())
        self.assertEqual((self.broker.root / 'archived.txt').read_text(), 'owner selected content')

    def test_traversal_symlink_arbitrary_tool_and_size_refused(self):
        (self.home / 'private').write_text('outside')
        (self.broker.root / 'link').symlink_to(self.home / 'private')
        for name in ('../private', '/etc/passwd', 'link', 'sub/../../private'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.broker.plan({'action': 'read', 'source': name})
        for action in ('shell', 'send', 'purchase', 'tap', 'passwords'):
            with self.assertRaises(ValueError):
                self.broker.plan({'action': action})
        (self.broker.root / 'large').write_bytes(b'x' * (agent.LIMIT + 1))
        with self.assertRaises(ValueError):
            self.broker.plan({'action': 'read', 'source': 'large'})

    def test_changed_file_and_expired_confirmation_refused(self):
        f = self.broker.root / 'a'
        f.write_text('a')
        plan = self.broker.plan({'action': 'read', 'source': 'a'})
        f.write_text('b')
        with self.assertRaises(ValueError):
            self.broker.execute({'ticket': plan['ticket'], 'approved': True})
        plan = self.broker.plan({'action': 'read', 'source': 'a'})
        _, detail = self.broker.approvals[plan['ticket']]
        self.broker.approvals[plan['ticket']] = (0, detail)
        with self.assertRaises(ValueError):
            self.broker.execute({'ticket': plan['ticket'], 'approved': True})

    def test_move_never_overwrites(self):
        (self.broker.root / 'a').write_text('a')
        plan = self.broker.plan({'action': 'move', 'source': 'a', 'target': 'b'})
        (self.broker.root / 'b').write_text('existing')
        with self.assertRaises(FileExistsError):
            self.broker.execute({'ticket': plan['ticket'], 'approved': True})
        self.assertEqual((self.broker.root / 'b').read_text(), 'existing')
        self.assertTrue((self.broker.root / 'a').exists())

    def test_audit_does_not_capture_prompts_or_file_contents(self):
        (self.broker.root / 'note').write_text('PRIVATE-CONTENT')
        plan = self.broker.plan({'action': 'read', 'source': 'note'})
        self.broker.execute({'ticket': plan['ticket'], 'approved': True})
        audit = (self.broker.state / 'audit.jsonl').read_text()
        self.assertNotIn('PRIVATE-CONTENT', audit)
        self.assertNotIn(self.token, audit)
        self.assertIn('read', audit)
        self.assertEqual((self.broker.state / 'audit.jsonl').stat().st_mode & 0o777, 0o600)

    def test_cloud_config_requires_https_and_private_files(self):
        config = self.broker.state / 'cloud.json'
        key = self.broker.state / 'cloud.key'
        config.write_text(json.dumps({'endpoint': 'http://insecure.invalid', 'model': 'chosen'}))
        key.write_text('not-a-real-key')
        config.chmod(0o600)
        key.chmod(0o600)
        with self.assertRaises(ValueError):
            agent.load_cloud_config(self.broker.state)
        config.write_text(json.dumps({'endpoint': 'https://chosen.invalid/v1/chat/completions', 'model': 'chosen'}))
        key.chmod(0o644)
        with self.assertRaises(ValueError):
            agent.load_cloud_config(self.broker.state)
        key.chmod(0o600)
        self.assertEqual(agent.load_cloud_config(self.broker.state)[1], 'not-a-real-key')
        snapshot = self.broker.snapshot()
        self.assertEqual(snapshot['provider']['model'], 'chosen')
        self.assertNotIn('not-a-real-key', json.dumps(snapshot))

    def test_shared_text_import_requires_one_approval_and_preserves_original(self):
        proposal = self.broker.plan({'action': 'import', 'source': 'shared.txt', 'content': 'selected by owner'})
        self.assertNotIn('content', proposal['plan'])
        self.assertFalse((self.broker.root / 'shared.txt').exists())
        self.broker.execute({'ticket': proposal['ticket'], 'approved': True})
        self.assertEqual((self.broker.root / 'shared.txt').read_text(), 'selected by owner')
        with self.assertRaises(ValueError):
            self.broker.plan({'action': 'import', 'source': 'shared.txt', 'content': 'overwrite'})
        with self.assertRaises(ValueError):
            self.broker.plan({'action': 'import', 'source': '../outside', 'content': 'no'})
        with self.assertRaises(ValueError):
            self.broker.plan({'action': 'import', 'source': 'big', 'content': 'x' * 16385})

    def test_model_proposals_are_untrusted_and_never_auto_execute(self):
        (self.broker.root / 'a').write_text('owner file')
        self.broker.output = '{"action":"move","source":"a","target":"b"}'
        proposal = self.broker.proposal({})
        self.assertTrue((self.broker.root / 'a').exists())
        self.assertFalse((self.broker.root / 'b').exists())
        self.broker.execute({'ticket': proposal['ticket'], 'approved': True})
        self.assertTrue((self.broker.root / 'b').exists())
        for content in ('{"action":"shell","source":"rm -rf /"}',
                        '{"action":"read","source":"../private"}',
                        '{"action":"import","source":"p","content":"bad"}'):
            self.broker.output = content
            with self.assertRaises(ValueError):
                self.broker.proposal({})

    def test_cloud_worker_sends_only_owner_input_and_refuses_redirect_or_provider_change(self):
        endpoint = 'https://chosen.invalid/v1/chat/completions'
        config = self.broker.state / 'cloud.json'
        key = self.broker.state / 'cloud.key'
        config.write_text(json.dumps({'endpoint': endpoint, 'model': 'chosen'}))
        key.write_text('fixture-key')
        config.chmod(0o600)
        key.chmod(0o600)
        (self.broker.root / 'secret').write_text('NEVER-AUTO-UPLOAD')
        captured = []
        class Opener:
            def open(self, request, timeout):
                captured.append(request)
                return io.BytesIO(json.dumps({'choices': [{'message': {'content': '{"action":"list"}'}}]}).encode())
        with patch.object(agent, 'build_opener', return_value=Opener()) as factory, \
             patch.object(agent.sys, 'stdin', io.StringIO('owner input\n')), \
             patch.object(agent.sys, 'stdout', io.StringIO()) as output:
            agent.cloud_worker(self.broker.state, endpoint, 'chosen')
            self.assertIn('{"action":"list"}', output.getvalue())
            redirect_handler = factory.call_args.args[1]
            with self.assertRaises(ValueError):
                redirect_handler.redirect_request(None, None, 302, None, {}, 'https://elsewhere.invalid')
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0].full_url, endpoint)
        payload = json.loads(captured[0].data)
        self.assertEqual(payload['messages'][-1]['content'], 'owner input\n')
        self.assertNotIn('NEVER-AUTO-UPLOAD', captured[0].data.decode())
        self.assertEqual(payload['max_tokens'], 256)
        with self.assertRaises(ValueError):
            agent.cloud_worker(self.broker.state, 'https://changed.invalid', 'chosen')
        with self.assertRaises(ValueError):
            self.broker.start({'mode': 'cloud', 'approved': True, 'externalTransferApproved': True,
                               'endpoint': 'https://changed.invalid', 'model': 'chosen'})
        self.assertIsNone(self.broker.process)

    def test_workspace_symlink_is_not_accepted_as_a_consent_scope(self):
        self.broker.root.rmdir()
        self.broker.root.symlink_to(self.home, target_is_directory=True)
        with self.assertRaises(ValueError):
            agent.Broker(self.home, self.token)

    def test_broker_restart_with_live_child_is_unverifiable_and_cannot_duplicate(self):
        self.install_fixture_model()
        self.broker.start({'mode': 'local', 'approved': True})
        self.wait_output('PTY READY')
        restarted = agent.Broker(self.home, self.token)
        self.assertEqual(restarted.snapshot()['status'], 'unverifiable')
        with self.assertRaises(ValueError):
            restarted.start({'mode': 'local', 'approved': True})
        self.assertEqual(restarted.stop({'generation': restarted.generation})['status'], 'unverifiable')

    def test_broker_restart_never_restarts_inference(self):
        other = agent.Broker(self.home, self.token)
        self.assertNotEqual(other.generation, self.broker.generation)
        self.assertEqual(other.snapshot()['status'], 'ready')
        self.assertIsNone(other.process)


if __name__ == '__main__':
    unittest.main(verbosity=2)
