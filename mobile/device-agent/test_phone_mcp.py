import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('phone', Path(__file__).with_name('phone_mcp.py'))
phone = importlib.util.module_from_spec(spec)
spec.loader.exec_module(phone)


class FakePhone(BaseHTTPRequestHandler):
    calls = []
    reply = {'result': 'done', 'foreground': 'com.example'}

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        FakePhone.calls.append((self.path, self.headers['Authorization'], self.headers['Host'], body))
        raw = json.dumps(FakePhone.reply).encode()
        self.send_response(403 if self.headers['Authorization'] != 'Bearer fixture-token' else 200)
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, *args):
        pass


class PhoneMcpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.token = Path(self.tmp.name) / 'phone.token'
        self.token.write_text('fixture-token\n')
        self.token.chmod(0o600)
        FakePhone.calls = []
        FakePhone.reply = {'result': 'done', 'foreground': 'com.example'}
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), FakePhone)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.api = f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def call(self, name, arguments=None):
        return phone.handle({'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call',
                             'params': {'name': name, 'arguments': arguments or {}}}, self.api, self.token)

    def test_initialize_and_lists_every_phone_tool(self):
        init = phone.handle({'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-03-26'}})
        self.assertEqual(init['result']['protocolVersion'], '2025-03-26')
        self.assertIn('tools', init['result']['capabilities'])
        self.assertIsNone(phone.handle({'method': 'notifications/initialized'}))
        names = {tool['name'] for tool in phone.handle({'id': 2, 'method': 'tools/list'})['result']['tools']}
        self.assertTrue({'phone_screen', 'phone_tap', 'phone_type', 'phone_scroll', 'phone_swipe',
                         'phone_back', 'phone_home', 'phone_launch_app'} <= names)

    def test_relays_to_loopback_with_bearer_even_when_proxy_is_set(self):
        with patch.dict(os.environ, {'HTTP_PROXY': 'http://127.0.0.1:9', 'http_proxy': 'http://127.0.0.1:9',
                                     'NO_PROXY': '', 'no_proxy': ''}):
            reply = self.call('phone_tap', {'node': 'n3'})
        self.assertFalse(reply['result']['isError'])
        path, auth, host, body = FakePhone.calls[-1]
        self.assertEqual((path, auth, body), ('/tap', 'Bearer fixture-token', {'node': 'n3'}))
        self.assertEqual(host, f'127.0.0.1:{self.server.server_port}')
        self.assertIn('com.example', reply['result']['content'][0]['text'])

    def test_routes_each_tool_to_its_operation(self):
        for name, operation in [('phone_screen', '/screen'), ('phone_launch_app', '/launch'),
                                ('phone_back', '/back'), ('phone_scroll', '/scroll')]:
            self.call(name, {'direction': 'down'} if name == 'phone_scroll' else {})
            self.assertEqual(FakePhone.calls[-1][0], operation)

    def test_refusals_are_errors_for_the_model(self):
        FakePhone.reply = {'result': 'refused_needs_owner'}
        self.assertTrue(self.call('phone_tap', {'node': 'n1'})['result']['isError'])
        FakePhone.reply = {'result': 'denied', 'reason': 'timeout'}
        self.assertTrue(self.call('phone_type', {'node': 'n1', 'text': 'x'})['result']['isError'])

    def test_rejects_loose_token_file_and_unknown_tool(self):
        self.token.chmod(0o644)
        reply = self.call('phone_screen')
        self.assertTrue(reply['result']['isError'])
        self.assertIn('chmod 600', reply['result']['content'][0]['text'])
        self.assertEqual(FakePhone.calls, [])
        self.assertEqual(self.call('shell')['error']['code'], -32602)

    def test_unreachable_phone_explains_accessibility(self):
        reply = phone.handle({'id': 3, 'method': 'tools/call', 'params': {'name': 'phone_home'}},
                             'http://127.0.0.1:9', self.token)
        self.assertIn('Accessibility', reply['result']['content'][0]['text'])


if __name__ == '__main__':
    unittest.main()
