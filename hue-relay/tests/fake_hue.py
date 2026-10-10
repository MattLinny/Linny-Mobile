"""A stand-in Hue bridge REST API (HTTPS, self-signed) for tests.

It encodes this project's understanding of the Hue v2 API; it can't prove the real bridge agrees.
"""

import datetime
import json
import ssl
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

AREA_ID = "12345678-1234-1234-1234-123456789abc"
APP_KEY = "fake-application-key"
CLIENT_KEY = "000102030405060708090a0b0c0d0e0f"


def make_cert(directory: Path) -> tuple[Path, Path]:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "fake-hue")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(1).not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=1)).sign(key, hashes.SHA256()))
    cert_path, key_path = directory / "cert.pem", directory / "key.pem"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                           serialization.NoEncryption()))
    return cert_path, key_path


class FakeHue:
    def __init__(self, directory: Path, port: int = 0, button_presses_needed: int = 2) -> None:
        self.requests: list[tuple[str, str, object]] = []
        self.streaming: bool | None = None
        self._pair_attempts, self._needed = 0, button_presses_needed
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _reply(self, payload):
                raw = json.dumps(payload).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _body(self):
                n = int(self.headers.get("Content-Length") or 0)
                return json.loads(self.rfile.read(n)) if n else None

            def do_POST(self):
                body = self._body()
                fake.requests.append(("POST", self.path, body))
                fake._pair_attempts += 1
                if fake._pair_attempts < fake._needed:
                    return self._reply([{"error": {"type": 101, "description": "link button not pressed"}}])
                self._reply([{"success": {"username": APP_KEY, "clientkey": CLIENT_KEY}}])

            def do_GET(self):
                fake.requests.append(("GET", self.path, self.headers.get("hue-application-key")))
                data = {
                    "/clip/v2/resource/entertainment_configuration": [{
                        "id": AREA_ID, "metadata": {"name": "Stage"}, "status": "inactive",
                        "channels": [
                            {"channel_id": 1, "members": [{"service": {"rid": "svc-b", "rtype": "entertainment"}, "index": 0}]},
                            {"channel_id": 0, "members": [{"service": {"rid": "svc-a", "rtype": "entertainment"}, "index": 0}]},
                        ]}],
                    "/clip/v2/resource/device": [
                        {"id": "dev-a", "metadata": {"name": "Stage left 1"}},
                        {"id": "dev-b", "metadata": {"name": "Stage left 2"}}],
                    "/clip/v2/resource/entertainment": [
                        {"id": "svc-a", "owner": {"rid": "dev-a"}}, {"id": "svc-b", "owner": {"rid": "dev-b"}}],
                }.get(self.path)
                self._reply({"data": data, "errors": []} if data is not None else {"data": [], "errors": ["nope"]})

            def do_PUT(self):
                body = self._body()
                fake.requests.append(("PUT", self.path, body))
                fake.streaming = body["action"] == "start"
                self._reply({"data": [{"rid": AREA_ID}], "errors": []})

        self.server = HTTPServer(("127.0.0.1", port), Handler)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(*make_cert(directory))
        self.server.socket = ctx.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
