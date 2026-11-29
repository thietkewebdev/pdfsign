#!/usr/bin/env bash
# Signing requests: invite by email, electronic signature (email OTP + drawn
# signature, platform seal), digital signature with a token (SoftHSM + the
# pdfsign CLI as the desktop app), completion, audit trail, decline, cancel and
# the Free plan limit. Starts the DigiMail mock; needs SoftHSM like e2e-web-job.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/pdfsign-web-rust/scripts"
SIGNER="$ROOT/pdfsign-signer-rust"
export APP_URL="${APP_URL:-http://127.0.0.1:8080}" ADMIN_EMAIL="${ADMIN_EMAIL:-ci-admin@pdfsign.local}"
export SAMPLE="$SIGNER/tests/fixtures/sample.pdf"
export BIN="${PDFSIGN_BIN:-$SIGNER/target/debug/pdfsign}"
[[ -x "$BIN" ]] || (cd "$SIGNER" && cargo build -p pdfsign-cli)

MODULE="${SOFTHSM2_MODULE:-}"
for cand in /usr/lib/softhsm/libsofthsm2.so /usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so; do
  [[ -z "$MODULE" && -f "$cand" ]] && MODULE="$cand"
done
[[ -n "$MODULE" ]] || { echo "SoftHSM2 module not found"; exit 1; }
export MODULE
export TOKDIR="$(mktemp -d)" MOCK_DIR="$(mktemp -d)"
export SOFTHSM2_CONF="$TOKDIR/softhsm2.conf"
printf 'directories.tokendir = %s\nobjectstore.backend = file\nlog.level = ERROR\n' "$TOKDIR" > "$SOFTHSM2_CONF"
PKI="$SIGNER/tests/fixtures/pki-ltv"
softhsm2-util --init-token --free --label "ENV-E2E" --pin 123456 --so-pin 12345678 >/dev/null
softhsm2-util --import "$PKI/signer.key.pem" --token "ENV-E2E" --label "env" --id 01 --pin 123456 >/dev/null
pkcs11-tool --module "$MODULE" --token-label "ENV-E2E" --login --pin 123456 \
  --write-object "$PKI/signer.cert.der" --type cert --id 01 --label "env" >/dev/null

python3 "$HERE/mock-mail-google.py" > "$MOCK_DIR/mock.log" 2>&1 &
MOCK_PID=$!
trap 'kill $MOCK_PID 2>/dev/null || true; rm -rf "$MOCK_DIR" "$TOKDIR"' EXIT
for i in $(seq 1 30); do grep -q "mocks up" "$MOCK_DIR/mock.log" 2>/dev/null && break; sleep 0.2; done

python3 - <<'PY'
import base64, http.cookiejar, io, json, os, re, subprocess, time, urllib.request, urllib.error, uuid

APP = os.environ["APP_URL"]; BASE = APP + "/api/v1"
PDF = open(os.environ["SAMPLE"], "rb").read()
MAIL = os.path.join(os.environ["MOCK_DIR"], "mail.jsonl")
# Small PNG drawn signature.
SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAAA8CAYAAADha7EVAAACkklEQVR4Xu2b203FMBAFgRoogrIojbIogh5A+bBkmdhe2/vOmR/EFUrubsbH60i8vAAAAAAAAAAAAAAAAAAAT+T94+u3rrv9HeTgzWMZRbbeT5AHdwIi+Z6FKwEp2yzlb0AcXAl4x8/352v7OSTMgxsB76S6k6+QTcK6nmy1jXAh4KzhIxEz0B62Lq7PZn3JwL/tTZtek6lbb3Q5qZJFr7OHqYAr8o223qgPhypfTdRae5htwTvy9dh5kF65BJvNvpnqNUnAU/lWDyweodYwky16IpolYMtKI6nzoVdmUrVbbuZEVE9A6sqnwHktLSTSP/KMqJqAKyt/F4177HIq30W2GVEtATmaf0eUFNSsP1Iiqggo1fyCdwml67+YJf/KjK2JuIAaze89AC9N11wg0UQUFVBLvlECWEuoKV9NFBFVDyFliJaIeGvRqPOpFlEOKyIyWG6JVonTopn+FLwmooiA1s23ltC6/hHeRGQX0EPzLb+D5b1X8CIiq4Cemm+Rgp7qp2ItIpuAHpuvLaH2/TixEpFFQI/yFbSk0LqPNNoiir2G8fhaZCTlCbOHFgnt1zfHCRhh5Ut+R8/pz8FscZ0GzZGAkZovIWGk+k+REnFbwIjN55QwYv0ccIu4JWDU5nN9b67rRIZLxOVDSOTmn84rIySv7RGuw8qSgJHlK5z+PwnnNp6BmYgzlgS8I+LK35Vwtu08mTsRKW6QBXzCyh8JliH9NVhNRJKAGVc+ZXXOXlyvXONpUHszFTDzyqdsxZnr9wD5NUz9IKh2R6E3XkA+eaYJ2J4es8nXA/LpQE7A7PSEq3nK4tOEnIDZgVw2QMCKkYQQVAYISADyAVXKPEiZCwEAAAAAAAAAAAAAAACM+QN6IQVaLXvfzwAAAABJRU5ErkJggg=="

class Client:
    def __init__(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def call(self, method, path, body=None, raw=None, ctype=None):
        h = {"X-Pdfsign-Fingerprint": "fp-env-test"}
        data = raw
        if body is not None: h["Content-Type"] = "application/json"; data = json.dumps(body).encode()
        if ctype: h["Content-Type"] = ctype
        req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
        try:
            r = self.op.open(req); t = r.read(); s = r.status; ct = r.headers.get("Content-Type", "")
        except urllib.error.HTTPError as e:
            t = e.read(); s = e.code; ct = e.headers.get("Content-Type", "")
        if "json" in ct:
            return s, json.loads(t.decode() or "null")
        return s, t
    def multipart(self, path, fields):
        b = "----env" + uuid.uuid4().hex; body = b""
        for k, v in fields.items():
            if isinstance(v, bytes):
                body += f"--{b}\r\nContent-Disposition: form-data; name=\"{k}\"; filename=\"f.pdf\"\r\nContent-Type: application/pdf\r\n\r\n".encode() + v + b"\r\n"
            else:
                body += f"--{b}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
        body += f"--{b}--\r\n".encode()
        return self.call("POST", path, raw=body, ctype=f"multipart/form-data; boundary={b}")

def ok(c, m):
    if not c: raise SystemExit("FAIL: " + m)
    print("ok -", m)

def mails(to, tag, n=1, timeout=8):
    end = time.time() + timeout
    while time.time() < end:
        if os.path.exists(MAIL):
            rows = [json.loads(l) for l in open(MAIL) if l.strip()]
            got = [m for m in rows if m["to"] == to and m["tags"].get("type") == tag]
            if len(got) >= n: return got
        time.sleep(0.2)
    return []

def link_token(mail):
    m = re.search(r"/ky/([A-Za-z0-9_]+\.[0-9a-f]{32})", mail["text"])
    return m.group(1)

def box(page="LAST", x=0.1, y=0.08):
    return {"page": page, "rectPct": {"x": x, "y": y, "w": 0.3, "h": 0.09}}

tag = uuid.uuid4().hex[:6]
sender_email = f"sender-{tag}@example.com"
a_email, b_email = f"a-{tag}@example.com", f"b-{tag}@example.com"

sender = Client()
s, me = sender.call("POST", "/auth/register", {"email": sender_email, "password": "sender-pass-123", "name": "Công ty An Phát"})
ok(s == 200, "sender registers (Free plan)")
s, up = sender.multipart("/documents", {"title": "Hop dong dich vu.pdf", "file": PDF})
doc = up["publicId"]

body = {"documentId": doc, "title": "Hợp đồng dịch vụ 2026", "message": "Anh chị xem và ký giúp em nhé.",
        "signers": [
            {"name": "Nguyễn Văn A", "email": a_email, "method": "electronic", "boxes": [box(x=0.06), box(page=1, x=0.6, y=0.9)]},
            {"name": "Trần Thị B", "email": b_email, "method": "digital", "boxes": [box(x=0.6)]},
        ]}
ok(sender.call("POST", "/envelopes", {**body, "signers": [{**body["signers"][0], "email": "bad"}]})[0] == 400, "invalid email refused")
ok(sender.call("POST", "/envelopes", {**body, "signers": [{**body["signers"][0], "boxes": []}]})[0] == 400, "signer without a box refused")
s, env = sender.call("POST", "/envelopes", body)
ok(s == 200 and env["status"] == "in_progress" and env["signers"][0]["status"] == "pending" and env["signers"][1]["status"] == "waiting", f"request created, first signer pending ({s})")
env_id = env["id"]

inv = mails(a_email, "envelope_invite")
ok(len(inv) == 1 and "Hợp đồng dịch vụ 2026" in inv[0]["subject"] and "Công ty An Phát" in inv[0]["subject"], "signer A invited by email")
ok(not mails(b_email, "envelope_invite", timeout=1), "signer B not invited yet")
ta = link_token(inv[0])

anon = Client()
ok(anon.call("GET", "/sign/" + ta[:-1] + ("0" if ta[-1] != "0" else "1"))[0] == 404, "tampered link → 404")
s, v = anon.call("GET", f"/sign/{ta}")
ok(s == 200 and v["me"]["myTurn"] and v["me"]["method"] == "electronic" and len(v["signers"]) == 2, "A opens the link: their turn, electronic")
s, f = anon.call("GET", f"/sign/{ta}/file")
ok(s == 200 and f[:5] == b"%PDF-", "A can read the PDF")
ok(anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": True})[0] == 400, "signing before OTP refused")
ok(anon.call("POST", f"/sign/{ta}/job")[0] == 400, "electronic signer cannot start a token job")

s, r = anon.call("POST", f"/sign/{ta}/otp")
ok(s == 200 and "***" in r["email"], "OTP sent (email masked)")
ok(anon.call("POST", f"/sign/{ta}/otp")[0] == 429, "OTP resend throttled")
otp_mail = mails(a_email, "envelope_otp")[0]
code = re.search(r"\b(\d{6})\b", otp_mail["subject"]).group(1)
wrong = "000000" if code != "000000" else "111111"
s, r = anon.call("POST", f"/sign/{ta}/otp/verify", {"code": wrong})
ok(s == 400 and "còn" in r["error"], "wrong OTP → attempts left shown")
ok(anon.call("POST", f"/sign/{ta}/otp/verify", {"code": code})[0] == 200, "correct OTP verified")
ok(anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": False})[0] == 400, "must agree to e-signature")
s, r = anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": True})
ok(s == 200 and r["version"] == 2, f"A signs electronically → version 2 ({r})")
ok(anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": True})[0] == 400, "cannot sign twice")
ok(len(mails(sender_email, "envelope_progress")) == 1, "sender told that A signed")

inv_b = mails(b_email, "envelope_invite")
ok(len(inv_b) == 1 and "USB Token" in inv_b[0]["html"], "signer B invited, told to use a USB token")
tb = link_token(inv_b[0])
ok(anon.call("POST", f"/sign/{tb}/otp")[0] == 400, "token signer cannot request an OTP")
s, job = anon.call("POST", f"/sign/{tb}/job")
ok(s == 200 and job["deepLink"].startswith("pdfsign://v1/sign?t="), "B starts a desktop signing job")
p = subprocess.run([os.environ["BIN"], "web-sign", "--deep-link", job["deepLink"], "--module", os.environ["MODULE"], "--pin-stdin", "--level", "B-B"],
                   input=b"123456\n", capture_output=True)
ok(p.returncode == 0, "desktop app signs with the token: " + p.stderr.decode()[-300:])

s, d = sender.call("GET", f"/envelopes/{env_id}")
ok(d["status"] == "completed" and d["signedCount"] == 2 and d["signers"][1]["cert"]["cn"], f"request completed, B's certificate recorded ({d['status']})")
s, final = anon.call("GET", f"/sign/{tb}/file?download=1")
s, rep = Client().multipart("/verify", {"file": final})
sigs = rep.get("signatures", rep.get("reports", []))
ok(len(sigs) == 2 and all(x.get("digestOk", x.get("digest_ok", True)) for x in sigs), f"final PDF has 2 valid signatures ({len(sigs)})")
ok(len(mails(a_email, "envelope_completed")) == 1 and len(mails(b_email, "envelope_completed")) == 1 and len(mails(sender_email, "envelope_completed")) == 1, "everyone gets the completed email")

s, au = anon.call("GET", f"/sign/{ta}/audit")
evs = [e["event"] for e in au["events"]]
for need in ["created", "invited", "viewed", "otp_sent", "otp_failed", "otp_verified", "signed", "job_started", "completed"]:
    ok(need in evs, f"audit has '{need}'")
ok(au["envelope"]["originalSha256"] and au["envelope"]["finalSha256"] and au["envelope"]["originalSha256"] != au["envelope"]["finalSha256"], "audit shows original and final SHA-256")
ok(au["signers"][0]["otpVerifiedAt"] is not None, "audit shows OTP time for the e-signer")
ok(sender.call("GET", f"/envelopes/{env_id}/audit")[0] == 200, "sender reads the audit trail")
ok(Client().call("GET", f"/envelopes/{env_id}")[0] == 401 and anon.call("GET", f"/envelopes/{env_id}")[0] == 401, "request details need the sender's account")

# Free plan: one request a month.
s, up2 = sender.multipart("/documents", {"title": "second.pdf", "file": PDF})
s, r = sender.call("POST", "/envelopes", {"documentId": up2["publicId"], "signers": [{"name": "C", "email": f"c-{tag}@example.com", "method": "electronic", "boxes": [box()]}]})
ok(s == 402 and r.get("errorCode") == "ENVELOPE_LIMIT", f"Free: second request this month → 402 ({s})")

# Pro: decline and cancel.
adm = Client()
s, _ = adm.call("POST", "/auth/register", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
if s != 200: adm.call("POST", "/auth/login", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
adm.call("POST", "/admin/payments", {"user": sender_email, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000})
d_email = f"d-{tag}@example.com"
s, env2 = sender.call("POST", "/envelopes", {"documentId": up2["publicId"], "signers": [{"name": "D", "email": d_email, "method": "electronic", "boxes": [box()]}]})
ok(s == 200, "Pro sends another request")
ok(sender.call("POST", "/envelopes", {"documentId": up2["publicId"], "signers": [{"name": "E", "email": f"e-{tag}@example.com", "method": "electronic", "boxes": [box()]}]})[0] == 400, "same document cannot be in two open requests")
td = link_token(mails(d_email, "envelope_invite")[0])
s, _ = anon.call("POST", f"/sign/{td}/decline", {"reason": "Sai số tiền ở điều 3"})
ok(s == 200, "D declines with a reason")
s, d2 = sender.call("GET", f"/envelopes/{env2['id']}")
ok(d2["status"] == "declined" and d2["signers"][0]["declineReason"] == "Sai số tiền ở điều 3", "request declined, reason kept")
ok(len(mails(sender_email, "envelope_declined")) == 1, "sender told about the decline")

s, up3 = sender.multipart("/documents", {"title": "third.pdf", "file": PDF})
f_email = f"f-{tag}@example.com"
s, env3 = sender.call("POST", "/envelopes", {"documentId": up3["publicId"], "signers": [{"name": "F", "email": f_email, "method": "digital", "boxes": [box()]}]})
tf = link_token(mails(f_email, "envelope_invite")[0])
s, lk = sender.call("GET", f"/envelopes/{env3['id']}/signers/{env3['signers'][0]['id']}/link")
ok(s == 200 and lk["link"].endswith(tf), "sender can copy the signer's link")
s, _ = sender.call("POST", f"/envelopes/{env3['id']}/remind")
ok(s == 429, "remind right after inviting is throttled")
s, c = sender.call("POST", f"/envelopes/{env3['id']}/cancel")
ok(s == 200 and c["status"] == "cancelled", "sender cancels")
ok(len(mails(f_email, "envelope_stopped")) == 1, "pending signer told it was cancelled")
s, v = anon.call("GET", f"/sign/{tf}")
ok(v["envelope"]["status"] == "cancelled" and not v["me"]["myTurn"], "link shows the request is cancelled")
ok(anon.call("POST", f"/sign/{tf}/job")[0] == 400, "cannot sign a cancelled request")
s, lst = sender.call("GET", "/envelopes")
ok(len(lst["envelopes"]) == 3 and lst["plan"] == "pro", "sender lists 3 requests")
print("ALL SIGNING REQUEST TESTS PASSED")
PY
