"""Minimal DTLS 1.2 client for TLS_PSK_WITH_AES_128_GCM_SHA256 (RFC 6347 + RFC 5487).

The Hue bridge's Entertainment endpoint (UDP 2100) only speaks this one cipher suite.
Python's ssl module has no DTLS and python-mbedtls has no wheels for current Pythons,
so this implements just enough of the protocol for that single connection: no
fragmentation, no session resumption, no renegotiation.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import select
import socket
import struct
import time
from typing import Callable, Iterator

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VERSION = b"\xfe\xfd"  # DTLS 1.2
CT_CHANGE_CIPHER_SPEC, CT_ALERT, CT_HANDSHAKE, CT_APPLICATION_DATA = 20, 21, 22, 23
HS_CLIENT_HELLO, HS_SERVER_HELLO, HS_HELLO_VERIFY_REQUEST = 1, 2, 3
HS_SERVER_HELLO_DONE, HS_CLIENT_KEY_EXCHANGE, HS_FINISHED = 14, 16, 20
SUITE_PSK_AES128_GCM_SHA256 = b"\x00\xa8"


class DtlsError(Exception):
    pass


def _prf(secret: bytes, label: bytes, seed: bytes, length: int) -> bytes:
    """TLS 1.2 PRF (P_SHA256)."""
    seed = label + seed
    out, a = b"", seed
    while len(out) < length:
        a = hmac.new(secret, a, hashlib.sha256).digest()
        out += hmac.new(secret, a + seed, hashlib.sha256).digest()
    return out[:length]


def _handshake_message(msg_type: int, msg_seq: int, body: bytes) -> bytes:
    n = len(body).to_bytes(3, "big")
    return bytes([msg_type]) + n + msg_seq.to_bytes(2, "big") + b"\x00\x00\x00" + n + body


def _record(ctype: int, epoch: int, seq: int, fragment: bytes) -> bytes:
    return (
        bytes([ctype]) + VERSION + epoch.to_bytes(2, "big") + seq.to_bytes(6, "big")
        + len(fragment).to_bytes(2, "big") + fragment
    )


def _parse_records(datagram: bytes) -> Iterator[tuple[int, int, int, bytes]]:
    pos = 0
    while pos + 13 <= len(datagram):
        length = int.from_bytes(datagram[pos + 11:pos + 13], "big")
        fragment = datagram[pos + 13:pos + 13 + length]
        if len(fragment) < length:
            return
        yield (
            datagram[pos],
            int.from_bytes(datagram[pos + 3:pos + 5], "big"),
            int.from_bytes(datagram[pos + 5:pos + 11], "big"),
            fragment,
        )
        pos += 13 + length


def _parse_handshake(fragment: bytes) -> Iterator[tuple[int, int, bytes]]:
    pos = 0
    while pos + 12 <= len(fragment):
        length = int.from_bytes(fragment[pos + 1:pos + 4], "big")
        offset = int.from_bytes(fragment[pos + 6:pos + 9], "big")
        frag_len = int.from_bytes(fragment[pos + 9:pos + 12], "big")
        if offset != 0 or frag_len != length:
            raise DtlsError("fragmented handshake messages are not supported")
        yield (
            fragment[pos],
            int.from_bytes(fragment[pos + 4:pos + 6], "big"),
            fragment[pos + 12:pos + 12 + frag_len],
        )
        pos += 12 + frag_len


class DtlsPskClient:
    def __init__(self, host: str, port: int, identity: bytes, psk: bytes,
                 handshake_timeout: float = 10.0) -> None:
        self.host, self.port = host, port
        self._identity, self._psk = identity, psk
        self._timeout = handshake_timeout
        self._sock: socket.socket | None = None
        self._epoch0_seq = 0
        self._epoch1_seq = 0
        self.closed = False

    # -- public API ---------------------------------------------------------

    def connect(self) -> None:
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self._sock.connect((self.host, self.port))
        self._epoch0_seq = self._epoch1_seq = 0
        self.closed = False
        try:
            self._handshake()
        except BaseException:
            self._sock.close()
            raise

    def send(self, data: bytes) -> None:
        seq, self._epoch1_seq = self._epoch1_seq, self._epoch1_seq + 1
        self._sock.send(_record(CT_APPLICATION_DATA, 1, seq, self._encrypt(CT_APPLICATION_DATA, seq, data)))

    def poll(self) -> None:
        """Drain anything the bridge sent; mark the session closed if it sent an alert."""
        while select.select([self._sock], [], [], 0)[0]:
            for ctype, epoch, seq, fragment in _parse_records(self._sock.recv(2048)):
                if ctype != CT_ALERT:
                    continue
                if epoch == 1:
                    try:
                        fragment = self._decrypt(ctype, epoch, seq, fragment)
                    except InvalidTag:
                        continue
                self.closed = True

    def close(self) -> None:
        if self._sock is None:
            return
        try:
            seq, self._epoch1_seq = self._epoch1_seq, self._epoch1_seq + 1
            alert = b"\x01\x00"  # warning, close_notify
            self._sock.send(_record(CT_ALERT, 1, seq, self._encrypt(CT_ALERT, seq, alert)))
        except OSError:
            pass
        self._sock.close()
        self._sock = None
        self.closed = True

    # -- record protection --------------------------------------------------

    def _encrypt(self, ctype: int, seq: int, plaintext: bytes) -> bytes:
        explicit = (1).to_bytes(2, "big") + seq.to_bytes(6, "big")
        aad = explicit + bytes([ctype]) + VERSION + len(plaintext).to_bytes(2, "big")
        return explicit + self._client_aead.encrypt(self._client_iv + explicit, plaintext, aad)

    def _decrypt(self, ctype: int, epoch: int, seq: int, fragment: bytes) -> bytes:
        explicit, ciphertext = fragment[:8], fragment[8:]
        aad = (epoch.to_bytes(2, "big") + seq.to_bytes(6, "big") + bytes([ctype]) + VERSION
               + (len(ciphertext) - 16).to_bytes(2, "big"))
        return self._server_aead.decrypt(self._server_iv + explicit, ciphertext, aad)

    # -- handshake ----------------------------------------------------------

    def _exchange(self, datagram: bytes, collect: Callable[..., None], done: Callable[[], bool]) -> None:
        """Send `datagram`, feed replies to `collect` until `done()`; resend if the bridge goes quiet."""
        interval = 1.0
        while True:
            self._sock.send(datagram)
            end = min(time.monotonic() + interval, self._deadline)
            while (remaining := end - time.monotonic()) > 0:
                if not select.select([self._sock], [], [], remaining)[0]:
                    break
                for rec in _parse_records(self._sock.recv(2048)):
                    collect(*rec)
                if done():
                    return
            if time.monotonic() >= self._deadline:
                raise DtlsError("DTLS handshake timed out")
            interval = min(interval * 2, 4.0)

    def _send_epoch0(self, ctype: int, fragment: bytes) -> bytes:
        seq, self._epoch0_seq = self._epoch0_seq, self._epoch0_seq + 1
        return _record(ctype, 0, seq, fragment)

    def _handshake(self) -> None:
        self._deadline = time.monotonic() + self._timeout
        client_random = os.urandom(32)
        server_msgs: dict[int, tuple[int, bytes]] = {}

        def collect_hello(ctype: int, epoch: int, seq: int, fragment: bytes) -> None:
            if ctype == CT_ALERT and epoch == 0:
                raise DtlsError(f"bridge rejected the handshake (alert {fragment.hex()})")
            if ctype == CT_HANDSHAKE and epoch == 0:
                for mtype, mseq, body in _parse_handshake(fragment):
                    server_msgs[mseq] = (mtype, body)

        def have(*types: int) -> Callable[[], bool]:
            return lambda: all(any(t == want for t, _ in server_msgs.values()) for want in types)

        def client_hello(msg_seq: int, cookie: bytes) -> bytes:
            body = (VERSION + client_random + b"\x00" + bytes([len(cookie)]) + cookie
                    + b"\x00\x02" + SUITE_PSK_AES128_GCM_SHA256 + b"\x01\x00")
            return _handshake_message(HS_CLIENT_HELLO, msg_seq, body)

        hello, next_seq = client_hello(0, b""), 1
        self._exchange(self._send_epoch0(CT_HANDSHAKE, hello), collect_hello,
                       lambda: have(HS_SERVER_HELLO)() or have(HS_HELLO_VERIFY_REQUEST)())

        verify = next((b for t, b in server_msgs.values() if t == HS_HELLO_VERIFY_REQUEST), None)
        if verify is not None:  # cookie exchange: resend the hello (same random) with the cookie
            cookie = verify[3:3 + verify[2]]
            server_msgs.clear()
            hello, next_seq = client_hello(1, cookie), 2
            self._exchange(self._send_epoch0(CT_HANDSHAKE, hello), collect_hello,
                           have(HS_SERVER_HELLO, HS_SERVER_HELLO_DONE))

        transcript = bytearray(hello)
        server_random = b""
        for mseq in sorted(server_msgs):
            mtype, body = server_msgs[mseq]
            if mtype == HS_HELLO_VERIFY_REQUEST:
                continue
            transcript += _handshake_message(mtype, mseq, body)
            if mtype == HS_SERVER_HELLO:
                server_random = body[2:34]
                sid_len = body[34]
                if body[35 + sid_len:37 + sid_len] != SUITE_PSK_AES128_GCM_SHA256:
                    raise DtlsError("bridge chose an unexpected cipher suite")

        n = len(self._psk)
        premaster = n.to_bytes(2, "big") + b"\x00" * n + n.to_bytes(2, "big") + self._psk
        master = _prf(premaster, b"master secret", client_random + server_random, 48)
        block = _prf(master, b"key expansion", server_random + client_random, 40)
        self._client_aead, self._server_aead = AESGCM(block[0:16]), AESGCM(block[16:32])
        self._client_iv, self._server_iv = block[32:36], block[36:40]

        key_exchange = _handshake_message(
            HS_CLIENT_KEY_EXCHANGE, next_seq,
            len(self._identity).to_bytes(2, "big") + self._identity)
        transcript += key_exchange
        finished_body = _prf(master, b"client finished", hashlib.sha256(transcript).digest(), 12)
        finished = _handshake_message(HS_FINISHED, next_seq + 1, finished_body)
        expected = _prf(master, b"server finished",
                        hashlib.sha256(bytes(transcript) + finished).digest(), 12)

        flight = (self._send_epoch0(CT_HANDSHAKE, key_exchange)
                  + self._send_epoch0(CT_CHANGE_CIPHER_SPEC, b"\x01")
                  + _record(CT_HANDSHAKE, 1, 0, self._encrypt(CT_HANDSHAKE, 0, finished)))
        self._epoch1_seq = 1
        verified = False

        def collect_finished(ctype: int, epoch: int, seq: int, fragment: bytes) -> None:
            nonlocal verified
            if ctype == CT_ALERT:
                raise DtlsError(f"bridge rejected the handshake (alert {fragment.hex()})")
            if ctype == CT_HANDSHAKE and epoch == 1:
                try:
                    plain = self._decrypt(ctype, epoch, seq, fragment)
                except InvalidTag:
                    raise DtlsError("bad Finished record: wrong PSK or application key?") from None
                for mtype, _, body in _parse_handshake(plain):
                    if mtype == HS_FINISHED:
                        if not hmac.compare_digest(body, expected):
                            raise DtlsError("server Finished did not verify")
                        verified = True

        self._exchange(flight, collect_finished, lambda: verified)
