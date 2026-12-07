#!/usr/bin/env python3
"""Loopback HTTPS CONNECT proxy so static-musl/glibc CLIs resolve names through Android (bionic)."""
import argparse
import select
import socket
import threading

PORT = 18765
ALLOWED_PORTS = {443}
IDLE_SECONDS = 600


def parse_connect(head):
    line = head.split(b'\r\n', 1)[0].decode('latin-1')
    parts = line.split()
    if len(parts) != 3 or parts[0] != 'CONNECT':
        return None
    host, sep, port = parts[1].rpartition(':')
    if not sep or not port.isdigit():
        return None
    host = host.strip('[]')
    if not host or int(port) not in ALLOWED_PORTS:
        return None
    return host, int(port)


def relay(a, b):
    sockets = [a, b]
    while True:
        readable, _, _ = select.select(sockets, [], [], IDLE_SECONDS)
        if not readable:
            return
        for source in readable:
            data = source.recv(65536)
            if not data:
                return
            (b if source is a else a).sendall(data)


def handle(client):
    upstream = None
    try:
        client.settimeout(15)
        head = b''
        while b'\r\n\r\n' not in head:
            chunk = client.recv(4096)
            if not chunk or len(head) > 16384:
                return
            head += chunk
        target = parse_connect(head)
        if target is None:
            client.sendall(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
            return
        upstream = socket.create_connection(target, timeout=15)
        client.sendall(b'HTTP/1.1 200 Connection Established\r\n\r\n')
        client.settimeout(None)
        upstream.settimeout(None)
        relay(client, upstream)
    except OSError:
        try:
            client.sendall(b'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
        except OSError:
            pass
    finally:
        client.close()
        if upstream is not None:
            upstream.close()


def serve(port):
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(('127.0.0.1', port))
    server.listen(64)
    while True:
        client, _ = server.accept()
        threading.Thread(target=handle, args=(client,), daemon=True).start()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=PORT)
    serve(parser.parse_args().port)
