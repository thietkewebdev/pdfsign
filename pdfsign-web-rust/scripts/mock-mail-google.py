#!/usr/bin/env python3
"""Local stand-ins for DigiMail (POST /v1/emails) and Google OAuth, for tests.
DigiMail mock: :9911, records every message to $MOCK_DIR/mail.jsonl.
Google mock:   :9912, /auth (redirects back with a code), /token (checks PKCE), /userinfo.
The profile returned for a code is set with POST /_profile {email, sub, email_verified, name}."""
import base64, hashlib, json, os, secrets, threading, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DIR = os.environ.get("MOCK_DIR", "/tmp/pdfsign-mocks"); os.makedirs(DIR, exist_ok=True)
MAIL = os.path.join(DIR, "mail.jsonl")
codes, tokens, profile = {}, {}, {"sub": "g-1", "email": "g@example.com", "email_verified": True, "name": "G User"}

class Base(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def body(self):
        n = int(self.headers.get("Content-Length") or 0); return self.rfile.read(n).decode()
    def send(self, code, obj=None, headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items(): self.send_header(k, v)
        data = json.dumps(obj).encode() if obj is not None else b""
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)

class Mail(Base):
    def do_POST(self):
        if self.path.startswith("/hook"):
            # Webhook receiver for tests: keeps body + signature headers.
            raw = self.body()
            with open(os.path.join(os.path.dirname(MAIL), "hooks.jsonl"), "a") as f:
                f.write(json.dumps({"path": self.path, "body": raw, "ts": self.headers.get("X-PDFSign-Timestamp"), "sig": self.headers.get("X-PDFSign-Signature")}) + "\n")
            return self.send(500 if "fail" in self.path else 200, {"ok": True})
        if self.path != "/v1/emails": return self.send(404, {"error": "not found"})
        if self.headers.get("Authorization") != "Bearer test-digimail-key": return self.send(401, {"error": "bad key"})
        msg = json.loads(self.body()); msg["_idem"] = self.headers.get("Idempotency-Key")
        with open(MAIL, "a") as f: f.write(json.dumps(msg, ensure_ascii=False) + "\n")
        self.send(202, {"id": secrets.token_hex(8), "status": "queued"})

class Google(Base):
    def do_GET(self):
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query))
        if u.path == "/auth":
            code = secrets.token_urlsafe(16); codes[code] = {"challenge": q["code_challenge"], "redirect_uri": q["redirect_uri"], "profile": dict(profile)}
            loc = q["redirect_uri"] + "?" + urllib.parse.urlencode({"code": code, "state": q["state"]})
            return self.send(302, None, {"Location": loc})
        if u.path == "/userinfo":
            tok = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
            if tok not in tokens: return self.send(401, {"error": "invalid_token"})
            return self.send(200, tokens[tok])
        self.send(404, {})
    def do_POST(self):
        if self.path == "/_profile":
            profile.clear(); profile.update(json.loads(self.body())); return self.send(200, {"ok": True})
        if self.path == "/token":
            f = dict(urllib.parse.parse_qsl(self.body())); c = codes.pop(f.get("code"), None)
            if not c or f.get("client_secret") != "test-google-secret" or f.get("redirect_uri") != c["redirect_uri"]:
                return self.send(400, {"error": "invalid_grant"})
            chal = base64.urlsafe_b64encode(hashlib.sha256(f.get("code_verifier", "").encode()).digest()).rstrip(b"=").decode()
            if chal != c["challenge"]: return self.send(400, {"error": "invalid_grant", "error_description": "PKCE mismatch"})
            t = secrets.token_urlsafe(16); tokens[t] = c["profile"]
            return self.send(200, {"access_token": t, "token_type": "Bearer", "expires_in": 3600})
        self.send(404, {})

for port, h in ((9911, Mail), (9912, Google)):
    threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", port), h).serve_forever, daemon=True).start()
print("mocks up", flush=True)
threading.Event().wait()
