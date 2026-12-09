#!/usr/bin/env bash
# Signed documents (văn bản ký): numbering, several files, verification stamp +
# QR page, copy recipients, electronic signature (email OTP + drawn signature,
# platform seal), token signature (SoftHSM / soft key + the pdfsign CLI as the
# desktop app) with the organisation tax-code check, completion, audit trail,
# bộ hồ sơ, branding, decline, cancel and the Free plan limit. Starts the DigiMail mock; needs SoftHSM like e2e-web-job.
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

export SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
python3 - <<'PY'
import base64, datetime, http.cookiejar, tempfile, io, json, os, re, subprocess, time, urllib.parse, urllib.request, urllib.error, uuid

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
                ct = "image/png" if v[:4] == b"\x89PNG" else "application/pdf"
                body += f"--{b}\r\nContent-Disposition: form-data; name=\"{k}\"; filename=\"f.bin\"\r\nContent-Type: {ct}\r\n\r\n".encode() + v + b"\r\n"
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

def box(page="LAST", x=0.1, y=0.08, doc=0):
    return {"doc": doc, "page": page, "rectPct": {"x": x, "y": y, "w": 0.3, "h": 0.09}}

def desktop_sign(link, soft=None):
    cmd = [os.environ["BIN"], "web-sign", "--deep-link", link, "--level", "B-B"]
    if soft:
        cmd += ["--soft-key", soft[0], "--soft-cert", soft[1], "--soft-chain", soft[2]]
        return subprocess.run(cmd, capture_output=True)
    return subprocess.run(cmd + ["--module", os.environ["MODULE"], "--pin-stdin"], input=b"123456\n", capture_output=True)

def org_certificate(mst):
    """A signing certificate from the test CA that carries an organisation tax code."""
    pki = os.path.join(os.path.dirname(os.environ["SAMPLE"]), "pki-ltv")
    d = tempfile.mkdtemp()
    key, csr, crt, ext = (os.path.join(d, n) for n in ("org.key", "org.csr", "org.crt", "ext.cnf"))
    open(ext, "w").write("basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,nonRepudiation\nextendedKeyUsage=clientAuth,emailProtection\n")
    subprocess.run(["openssl", "req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", csr,
                    "-subj", f"/C=VN/O=CONG TY BINH MINH/CN=CONG TY BINH MINH/UID=MST:{mst}"], check=True, capture_output=True)
    subprocess.run(["openssl", "x509", "-req", "-in", csr, "-CA", os.path.join(pki, "ca.cert.pem"), "-CAkey", os.path.join(pki, "ca.key.pem"),
                    "-set_serial", str(int(time.time())), "-days", "30", "-sha256", "-extfile", ext, "-out", crt], check=True, capture_output=True)
    return key, crt, os.path.join(pki, "ca.cert.pem")

def sigs_of(pdf):
    s, rep = Client().multipart("/verify", {"file": pdf})
    return rep.get("signatures", rep.get("reports", []))

tag = uuid.uuid4().hex[:6]
year = datetime.date.today().year
sender_email = f"sender-{tag}@example.com"
a_email, b_email, cc_email = f"a-{tag}@example.com", f"b-{tag}@example.com", f"cc-{tag}@example.com"
MST_B = "0109" + str(int(time.time()))[-6:]

adm = Client()
s, _ = adm.call("POST", "/auth/register", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
if s != 200: adm.call("POST", "/auth/login", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
import sys; sys.path.insert(0, os.environ.get("SCRIPTS_DIR", ".")); from verify_email import verify_email
verify_email(adm)

sender = Client()
s, me = sender.call("POST", "/auth/register", {"email": sender_email, "password": "sender-pass-123", "name": "Công ty An Phát"})
ok(s == 200, "sender registers (Free plan)")
s, up = sender.multipart("/documents", {"title": "Hop dong dich vu.pdf", "file": PDF})
s, upb = sender.multipart("/documents", {"title": "Phu luc bang gia.pdf", "file": PDF})
doc, doc2 = up["publicId"], upb["publicId"]

expiry = (datetime.date.today() + datetime.timedelta(days=20)).isoformat()
body = {"documentIds": [doc, doc2], "title": "Hợp đồng dịch vụ 2026", "message": "Anh chị xem và ký giúp em nhé.",
        "docType": "hop_dong", "counterparty": "Công ty Bình Minh", "valueVnd": 25000000,
        "effectiveDate": datetime.date.today().isoformat(), "expiryDate": expiry,
        "cc": [{"name": "Kế toán", "email": cc_email}],
        "signers": [
            {"name": "Nguyễn Văn A", "email": a_email, "method": "electronic", "org": "Công ty An Phát", "jobTitle": "Giám đốc", "party": "Bên A",
             "boxes": [box(x=0.06), box(page=1, x=0.6, y=0.9), box(x=0.06, doc=1)]},
            {"name": "Trần Thị B", "email": b_email, "method": "digital", "org": "Công ty Bình Minh", "taxCode": MST_B, "jobTitle": "Giám đốc", "party": "Bên B",
             "boxes": [box(x=0.6), box(x=0.6, doc=1)]},
        ]}
s, r = sender.call("POST", "/envelopes", body)
ok(s == 403 and r.get("errorCode") == "EMAIL_UNVERIFIED", f"sending needs a verified email ({s})")
ok(verify_email(sender)["emailVerified"], "sender verifies their email")
ok(sender.call("POST", "/envelopes", {**body, "signers": [{**body["signers"][0], "email": "bad"}]})[0] == 400, "invalid email refused")
ok(sender.call("POST", "/envelopes", {**body, "signers": [{**body["signers"][0], "boxes": []}]})[0] == 400, "signer without a box refused")
ok(sender.call("POST", "/envelopes", {**body, "signers": [{**body["signers"][1], "taxCode": "12345"}]})[0] == 400, "malformed tax code refused")
s, r = sender.call("POST", "/envelopes", {**body, "signers": [{**body["signers"][0], "boxes": [box()]}]})
ok(s == 400 and "chưa có ô ký" in r["error"], "a file nobody signs is refused")
s, env = sender.call("POST", "/envelopes", body)
ok(s == 200 and env["status"] == "in_progress" and env["signers"][0]["status"] == "pending" and env["signers"][1]["status"] == "waiting", f"document sent, first signer pending ({s})")
env_id, code = env["id"], env["verifyCode"]
ok(env["docNumber"] == f"HĐ-{year}-0001" and env["docTypeLabel"] == "Hợp đồng", f"auto number {env['docNumber']}")
ok(len(code) == 8 and env["verifyUrl"].endswith("/xm/" + code), "verification code and link")
ok(len(env["documents"]) == 2 and all(d["stamped"] and d["version"] == 2 for d in env["documents"]), "both files stamped before signing (v2)")
ok(len(env["signers"]) == 2 and env["cc"][0]["email"] == cc_email, "copy recipient kept apart from signers")
ok([x["party"] for x in env["signers"]] == ["Bên A", "Bên B"], "parties stored (Bên A, Bên B)")
ok(env["valueVnd"] == 25000000 and env["expiryDate"] == expiry and env["counterparty"] == "Công ty Bình Minh", "contract details stored")

inv = mails(a_email, "envelope_invite")
ok(len(inv) == 1 and "Hợp đồng dịch vụ 2026" in inv[0]["subject"] and "Công ty An Phát" in inv[0]["subject"], "signer A invited by email")
ok(not mails(b_email, "envelope_invite", timeout=1), "signer B not invited yet")
ok(not mails(cc_email, "envelope_invite", timeout=1), "copy recipient not asked to sign")
ta = link_token(inv[0])

anon = Client()
ok(anon.call("GET", "/sign/" + ta[:-1] + ("0" if ta[-1] != "0" else "1"))[0] == 404, "tampered link → 404")
s, v = anon.call("GET", f"/sign/{ta}")
ok(s == 200 and v["me"]["myTurn"] and v["me"]["method"] == "electronic" and len(v["signers"]) == 2, "A opens the link: their turn, electronic")
ok(v["me"]["party"] == "Bên A" and v["signers"][1]["party"] == "Bên B", "signing page shows each party")
ok(len(v["documents"]) == 2 and v["me"]["docsToSign"] == [0, 1] and v["envelope"]["docNumber"] == f"HĐ-{year}-0001", "A sees both files and the number")
s, f = anon.call("GET", f"/sign/{ta}/file")
ok(s == 200 and f[:5] == b"%PDF-" and code.encode() in f, "A reads file 1 with the verification stamp")
s, f2 = anon.call("GET", f"/sign/{ta}/file?doc=1")
ok(s == 200 and f2[:5] == b"%PDF-", "A reads file 2")
ok(anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": True})[0] == 400, "signing before OTP refused")
ok(anon.call("POST", f"/sign/{ta}/job")[0] == 400, "electronic signer cannot start a token job")

s, r = anon.call("POST", f"/sign/{ta}/otp")
ok(s == 200 and "***" in r["email"], "OTP sent (email masked)")
ok(anon.call("POST", f"/sign/{ta}/otp")[0] == 429, "OTP resend throttled")
otp_mail = mails(a_email, "envelope_otp")[0]
otp = re.search(r"\b(\d{6})\b", otp_mail["subject"]).group(1)
wrong = "000000" if otp != "000000" else "111111"
s, r = anon.call("POST", f"/sign/{ta}/otp/verify", {"code": wrong})
ok(s == 400 and "còn" in r["error"], "wrong OTP → attempts left shown")
ok(anon.call("POST", f"/sign/{ta}/otp/verify", {"code": otp})[0] == 200, "correct OTP verified")
ok(anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": False})[0] == 400, "must agree to e-signature")
s, r = anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": True})
ok(s == 200 and r["files"] == 2, f"A signs both files with one OTP ({r})")
ok(anon.call("POST", f"/sign/{ta}/esign", {"signature": SIG, "agree": True})[0] == 400, "cannot sign twice")
ok(len(mails(sender_email, "envelope_progress")) == 1, "sender told that A signed")
s, d = sender.call("GET", f"/envelopes/{env_id}")
ok(all(x["version"] == 3 for x in d["documents"]), "each file got A's signature (v3)")

inv_b = mails(b_email, "envelope_invite")
ok(len(inv_b) == 1 and "USB Token" in inv_b[0]["html"], "signer B invited, told to use a USB token")
tb = link_token(inv_b[0])
ok(anon.call("POST", f"/sign/{tb}/otp")[0] == 400, "token signer cannot request an OTP")
s, job = anon.call("POST", f"/sign/{tb}/job")
ok(s == 200 and job["deepLink"].startswith("pdfsign://v1/sign?t=") and job["file"] == 0 and job["remaining"] == 2, "B starts a desktop job for file 1")
s, v = anon.call("GET", f"/sign/{tb}")
ok(v["me"]["job"] == {"id": job["jobId"], "appOpened": False}, f"a new job is not claimed yet ({v['me'].get('job')})")
p = desktop_sign(job["deepLink"])
s, v = anon.call("GET", f"/sign/{tb}")
ok(v["me"]["job"] == {"id": job["jobId"], "appOpened": True}, f"the page sees the app claimed the job ({v['me'].get('job')})")
out = (p.stderr + p.stdout).decode()
ok(p.returncode != 0 and ("422" in out or "MST" in out),
   "a token of another organisation is refused: " + (p.stderr + p.stdout).decode()[-200:])
s, d = sender.call("GET", f"/envelopes/{env_id}")
ok(d["signers"][1]["status"] == "pending" and d["documents"][0]["version"] == 3, "nothing stored from the wrong token")

org = org_certificate(MST_B)
s, job = anon.call("POST", f"/sign/{tb}/job")
p = desktop_sign(job["deepLink"], soft=org)
ok(p.returncode == 0, "B signs file 1 with the organisation's certificate: " + p.stderr.decode()[-300:])
s, v = anon.call("GET", f"/sign/{tb}")
ok(v["me"]["status"] == "pending" and v["me"]["docsSigned"] == [0], "B still has file 2 to sign")
s, job = anon.call("POST", f"/sign/{tb}/job")
ok(s == 200 and job["file"] == 1 and job["remaining"] == 1, "next job is file 2")
p = desktop_sign(job["deepLink"], soft=org)
ok(p.returncode == 0, "B signs file 2: " + p.stderr.decode()[-300:])

s, d = sender.call("GET", f"/envelopes/{env_id}")
ok(d["status"] == "completed" and d["signedCount"] == 2 and d["signers"][1]["cert"]["cn"], f"document completed, B's certificate recorded ({d['status']})")
finals = []
for i in (0, 1):
    s, fin = anon.call("GET", f"/sign/{tb}/file?doc={i}&download=1")
    finals.append(fin)
    sg = sigs_of(fin)
    ok(len(sg) == 2 and all(x.get("digestOk", x.get("digest_ok", True)) for x in sg), f"file {i + 1}: 2 valid signatures ({len(sg)})")
ok(all(x["finalSha256"] for x in d["documents"]), "final SHA-256 per file")
for who in (a_email, b_email, sender_email, cc_email):
    ok(len(mails(who, "envelope_completed")) == 1, f"completed email to {who.split('-')[0]}")

# Public verification page (QR).
pub = Client()
s, x = pub.call("GET", f"/xm/{code.lower()}")
ok(s == 200 and x["status"] == "completed" and x["docNumber"] == f"HĐ-{year}-0001" and len(x["documents"]) == 2, "verify page shows the document")
ok([sg["party"] for sg in x["signers"]] == ["Bên A", "Bên B"], "verify page shows parties")
ok(all("***" in sg["email"] for sg in x["signers"]) and x["signers"][1]["org"] == "Công ty Bình Minh", "verify page masks emails, shows organisations")
ok(pub.call("GET", "/xm/ZZZZZZZZ")[0] == 404, "unknown code → 404")
s, c = pub.multipart(f"/xm/{code}/check", {"file": finals[1]})
ok(s == 200 and c["result"] == "final", "uploaded signed file matches")
s, c = pub.multipart(f"/xm/{code}/check", {"file": PDF})
ok(s == 200 and c["result"] == "intermediate", "the unstamped upload is an earlier stage")
s, c = pub.multipart(f"/xm/{code}/check", {"file": PDF + b"%tampered"})
ok(s == 200 and c["result"] == "none", "a changed file does not match")

s, au = anon.call("GET", f"/sign/{ta}/audit")
evs = [e["event"] for e in au["events"]]
for need in ["created", "invited", "viewed", "otp_sent", "otp_failed", "otp_verified", "signed", "job_started", "cert_rejected", "signed_file", "completed"]:
    ok(need in evs, f"audit has '{need}'")
ok(len(au["documents"]) == 2 and all(x["originalSha256"] != x["finalSha256"] for x in au["documents"]), "audit shows original and final SHA-256 per file")
ok(au["signers"][0]["otpVerifiedAt"] is not None and au["signers"][1]["taxCode"] == MST_B, "audit shows OTP time and tax code")
ok(sender.call("GET", f"/envelopes/{env_id}/audit")[0] == 200, "sender reads the audit trail")
ok(Client().call("GET", f"/envelopes/{env_id}")[0] == 401 and anon.call("GET", f"/envelopes/{env_id}")[0] == 401, "document details need the sender's account")

# Register: filters.
for q, n in [("?type=hop_dong", 1), ("?type=bb_nghiem_thu", 0), ("?status=expiring", 1), ("?q=B%C3%ACnh%20Minh", 1), ("?q=khong-co", 0)]:
    s, lst = sender.call("GET", "/envelopes" + q)
    ok(s == 200 and len(lst["envelopes"]) == n, f"register filter {q} → {n}")
# Expiry reminders off/on for one document.
def raw(method, path, data=None, ctype=None):
    req = urllib.request.Request(APP + path, data=data, method=method, headers={"Content-Type": ctype} if ctype else {})
    try:
        r = urllib.request.urlopen(req); return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()
ok(anon.call("PATCH", f"/envelopes/{env_id}/reminder", {"muted": True})[0] == 401, "reminder switch needs sign-in")
stranger = Client(); stranger.call("POST", "/auth/register", {"email": f"stranger-{tag}@example.com", "password": "stranger-pass-123"})
ok(stranger.call("PATCH", f"/envelopes/{env_id}/reminder", {"muted": True})[0] == 404, "another account cannot switch reminders")
s, d = sender.call("PATCH", f"/envelopes/{env_id}/reminder", {"muted": True})
ok(s == 200 and d["reminderMuted"] is True, "owner mutes the expiry reminder")
s, lst = sender.call("GET", "/envelopes?status=expiring")
ok(len(lst["envelopes"]) == 1 and lst["envelopes"][0]["reminderMuted"] is True, "muted document stays in Sắp hết hiệu lực")
s, m = adm.call("POST", "/admin/maintenance/run")
ok(s == 200, "maintenance runs")
ok(not mails(sender_email, "contract_expiring", timeout=3), "job skips a muted document")
s, d = sender.call("PATCH", f"/envelopes/{env_id}/reminder", {"muted": False})
ok(s == 200 and d["reminderMuted"] is False, "owner turns the reminder back on")
adm.call("POST", "/admin/maintenance/run")
got = mails(sender_email, "contract_expiring")
ok(len(got) == 1, "expiry notice 30 days ahead")
rm = got[0]
ok(rm["subject"] == "Hợp đồng sắp hết hiệu lực", "reminder subject")
exp_vn = datetime.date.fromisoformat(expiry).strftime("%d/%m/%Y")
ok(f"Hiệu lực đến {exp_vn}" in rm["html"] and "Chào Công ty An Phát," in rm["html"], "reminder states the end date and greets by full name")
hdr = rm.get("headers") or {}
ok(hdr.get("List-Unsubscribe-Post") == "List-Unsubscribe=One-Click" and "/tat-nhac?t=" in hdr.get("List-Unsubscribe", ""), "List-Unsubscribe headers")
mute_path = "/tat-nhac?t=" + re.search(r"/tat-nhac\?t=([A-Za-z0-9_.]+)", rm["text"]).group(1)
head_path = "/tat-nhac?t=" + re.search(r"/tat-nhac\?t=([A-Za-z0-9_.]+)", hdr["List-Unsubscribe"]).group(1)
ok(mute_path != head_path, "body link and header link are separate single-use links")
# Wrong token: tampered MAC, other document.
s, _ = raw("GET", mute_path[:-1] + ("0" if mute_path[-1] != "0" else "1"))
ok(s == 400, f"tampered mute link refused ({s})")
s, _ = raw("GET", "/tat-nhac?t=" + mute_path.split("=", 1)[1].replace(env_id, "env_0000000000000000", 1))
ok(s == 400, f"mute link for another document refused ({s})")
s, page = raw("GET", mute_path)
ok(s == 200 and "Đã tắt nhắc" in page and "Bật lại" in page, "mute link works without signing in")
ok(sender.call("GET", f"/envelopes/{env_id}")[1]["reminderMuted"] is True, "document muted by the email link")
s, page2 = raw("GET", mute_path)
ok(s == 410 and "đã được dùng" in page2, f"mute link cannot be used twice ({s})")
s, _ = raw("POST", head_path, b"List-Unsubscribe=One-Click", "application/x-www-form-urlencoded")
ok(s == 200, "one-click unsubscribe (POST) accepted")
again = re.search(r'name="t" value="([A-Za-z0-9_.]+)"', page).group(1)
s, p3 = raw("POST", "/tat-nhac/bat-lai", urllib.parse.urlencode({"t": again}).encode(), "application/x-www-form-urlencoded")
ok(s == 200 and "Đã bật lại nhắc" in p3, "Bật lại turns reminders back on")
ok(sender.call("GET", f"/envelopes/{env_id}")[1]["reminderMuted"] is False, "document reminded again")
s, _ = raw("POST", "/tat-nhac/bat-lai", urllib.parse.urlencode({"t": again}).encode(), "application/x-www-form-urlencoded")
ok(s == 410, "Bật lại link is single use too")
s, _ = raw("POST", "/tat-nhac/bat-lai", urllib.parse.urlencode({"t": mute_path.split("=", 1)[1]}).encode(), "application/x-www-form-urlencoded")
ok(s == 400, "a mute link cannot be used to switch reminders on")
adm.call("POST", "/admin/maintenance/run")
ok(not mails(sender_email, "contract_expiring", n=2, timeout=2), "notice not repeated")
# No end date, no reminder; a new date starts the reminders over.
s, d = sender.call("PATCH", f"/envelopes/{env_id}/expiry", {"expiryDate": None})
ok(s == 200 and d["expiryDate"] is None, "owner clears the end date")
adm.call("POST", "/admin/maintenance/run")
ok(not mails(sender_email, "contract_expiring", n=2, timeout=2), "no reminder without an end date")
s, d = sender.call("PATCH", f"/envelopes/{env_id}/expiry", {"expiryDate": expiry})
ok(s == 200 and d["expiryDate"] == expiry, "owner sets the end date again")
adm.call("POST", "/admin/maintenance/run")
ok(len(mails(sender_email, "contract_expiring", n=2)) == 2, "a new end date starts reminders over")

# Free plan: one document a month, no logo.
s, up2 = sender.multipart("/documents", {"title": "second.pdf", "file": PDF})
s, r = sender.call("POST", "/envelopes", {"documentId": up2["publicId"], "signers": [{"name": "C", "email": f"c-{tag}@example.com", "method": "electronic", "boxes": [box()]}]})
ok(s == 402 and r.get("errorCode") == "ENVELOPE_LIMIT", f"Free: second document this month → 402 ({s})")
s, r = sender.multipart("/account/branding", {"companyName": "Công ty An Phát", "logo": base64.b64decode(SIG.split(",")[1])})
ok(s == 402, "Free: company logo needs Pro")

# Pro: minutes linked to the contract, branding, decline and cancel.
adm.call("POST", "/admin/payments", {"user": sender_email, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000})
s, br = sender.multipart("/account/branding", {"companyName": "CÔNG TY AN PHÁT", "logo": base64.b64decode(SIG.split(",")[1])})
ok(s == 200 and br["hasLogo"] and br["companyName"] == "CÔNG TY AN PHÁT", "Pro saves company name and logo")
# API key + webhook (Pro), notifications, drafts, paging.
def api(method, path, key, body=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, method=method,
                                 headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"null")
s, k = sender.call("POST", "/account/api-keys", {"name": "ERP"})
ok(s == 200 and k["key"].startswith("pds_") and len(k["key"]) >= 40, "Pro creates an API key")
s, lst = api("GET", "/envelopes", k["key"]); ok(s == 200 and lst["total"] == 1, "API key lists signed documents")
ok(api("GET", "/account/security", k["key"])[0] == 403 and api("POST", "/account/password", k["key"], {"newPassword": "x" * 10})[0] == 403, "API key cannot touch account settings")
ok(api("GET", "/envelopes", "pds_" + "0" * 40)[0] == 401, "unknown API key refused")
s, info = sender.call("GET", "/account/api"); ok(info["keys"][0]["prefix"] == k["key"][:12] and "key" not in info["keys"][0] and info["keys"][0]["lastUsedAt"], "key list shows prefix and last use, never the key")
ok(sender.call("POST", "/account/webhook", {"url": "ftp://example.com/x"})[0] == 400, "webhook must be http(s)")
s, wh = sender.call("POST", "/account/webhook", {"url": "http://127.0.0.1:9911/hook"}); ok(s == 200 and wh["secret"].startswith("whsec_"), "webhook saved with a signing secret")
s, wt = sender.call("POST", "/account/webhook/test"); ok(s == 200 and wt["ok"] and wt["status"] == 200, "webhook test delivered")
def hooks(event, timeout=8):
    import hashlib, hmac
    end = time.time() + timeout; path = os.path.join(os.environ["MOCK_DIR"], "hooks.jsonl")
    while time.time() < end:
        if os.path.exists(path):
            got = [h for h in (json.loads(l) for l in open(path) if l.strip()) if json.loads(h["body"])["event"] == event]
            if got:
                h = got[-1]; good = "sha256=" + hmac.new(wh["secret"].encode(), f"{h['ts']}.{h['body']}".encode(), hashlib.sha256).hexdigest()
                return json.loads(h["body"]), h["sig"] == good
        time.sleep(0.3)
    return None, False
ev, signed_ok = hooks("webhook.test"); ok(ev is not None and signed_ok, "webhook body is signed with the secret")
s, _ = sender.call("PUT", "/envelope-drafts/dr_test12345", {"title": "Nháp HĐ", "data": {"step": 3, "title": "Nháp HĐ"}})
ok(s == 200 and sender.call("GET", "/envelope-drafts")[1]["drafts"][0]["title"] == "Nháp HĐ", "draft saved and listed")
ok(sender.call("GET", "/envelope-drafts/dr_test12345")[1]["data"]["step"] == 3 and adm.call("GET", "/envelope-drafts/dr_test12345")[0] == 404, "draft read back, private to its owner")
ok(sender.call("DELETE", "/envelope-drafts/dr_test12345")[0] == 200 and sender.call("GET", "/envelope-drafts")[1]["drafts"] == [], "draft deleted")
s, dl = sender.call("GET", "/documents?limit=1"); ok(len(dl["documents"]) == 1 and dl["total"] == 3 and dl["hasMore"], f"documents page by page ({dl.get('total')})")
ok(sender.call("GET", "/documents?q=second")[1]["total"] == 1, "documents search on the server")

# Parallel signing: everyone is invited at once and may sign in any order.
s, up4 = sender.multipart("/documents", {"title": "BB lam viec.pdf", "file": PDF})
g_email, h_email = f"g-{tag}@example.com", f"h-{tag}@example.com"
s, envp = sender.call("POST", "/envelopes", {"documentId": up4["publicId"], "docType": "bb_lam_viec", "signingMode": "parallel", "signers": [
    {"name": "G", "email": g_email, "method": "electronic", "party": "Bên A", "boxes": [box(x=0.06)]},
    {"name": "H", "email": h_email, "method": "electronic", "party": "Bên B", "boxes": [box(x=0.6)]}]})
ok(s == 200 and envp["signingMode"] == "parallel" and [x["status"] for x in envp["signers"]] == ["pending", "pending"], f"parallel: both signers pending at once ({s} {envp})")
tg, th = link_token(mails(g_email, "envelope_invite")[0]), link_token(mails(h_email, "envelope_invite")[0])
def esign(tok, mail):
    anon.call("POST", f"/sign/{tok}/otp")
    c = re.search(r"\b(\d{6})\b", mails(mail, "envelope_otp")[0]["subject"]).group(1)
    anon.call("POST", f"/sign/{tok}/otp/verify", {"code": c})
    return anon.call("POST", f"/sign/{tok}/esign", {"signature": SIG, "agree": True})[0]
ok(esign(th, h_email) == 200, "parallel: the second-listed signer signs first")
ok(sender.call("GET", f"/envelopes/{envp['id']}")[1]["status"] == "in_progress", "parallel: still waiting for the other")
ev, signed_ok = hooks("document.signed"); ok(ev and signed_ok and ev["data"]["signer"]["email"] == h_email, f"webhook document.signed ({ev})")
ok(esign(tg, g_email) == 200 and sender.call("GET", f"/envelopes/{envp['id']}")[1]["status"] == "completed", "parallel: completed when both signed")
s, fin = anon.call("GET", f"/sign/{tg}/file?download=1"); ok(len(sigs_of(fin)) == 2, "parallel: file carries both signatures")
ev, signed_ok = hooks("document.completed"); ok(ev and signed_ok and ev["data"]["id"] == envp["id"], "webhook document.completed")
s, nt = sender.call("GET", "/notifications")
ok(nt["unread"] >= 2 and any(n["kind"] == "document.completed" and n["link"] == f"/van-ban-ky/{envp['id']}" for n in nt["items"]), f"bell lists signed and completed ({nt})")
ok(sender.call("POST", "/notifications/read")[0] == 200 and sender.call("GET", "/notifications")[1]["unread"] == 0, "bell marked read")
d_email = f"d-{tag}@example.com"
s, env2 = sender.call("POST", "/envelopes", {"documentId": up2["publicId"], "docType": "bb_nghiem_thu", "parentId": env_id, "valueVnd": 5,
                                             "signers": [{"name": "D", "email": d_email, "method": "electronic", "boxes": [box()]}]})
ok(s == 200 and env2["docNumber"] == f"BBNT-{year}-0001" and env2["valueVnd"] is None, "biên bản numbered on its own, no contract value")
ok(env2["parent"]["id"] == env_id, "biên bản linked to its contract")
s, d = sender.call("GET", f"/envelopes/{env_id}")
ok([x["id"] for x in d["related"]] == [env2["id"]], "contract lists its bộ hồ sơ")
ok(sender.call("POST", "/envelopes", {"documentId": up2["publicId"], "signers": [{"name": "E", "email": f"e-{tag}@example.com", "method": "electronic", "boxes": [box()]}]})[0] == 400, "same file cannot be in two open documents")
inv_d = mails(d_email, "envelope_invite")[0]
ok("CÔNG TY AN PHÁT" in inv_d["subject"], "invite comes from the company name")
td = link_token(inv_d)
s, v = anon.call("GET", f"/sign/{td}")
ok(v["envelope"]["sender"]["logoUrl"] and anon.call("GET", v["envelope"]["sender"]["logoUrl"].replace("/api/v1", ""))[0] == 200, "signing page shows the company logo")
s, _ = anon.call("POST", f"/sign/{td}/decline", {"reason": "Sai số tiền ở điều 3"})
ok(s == 200, "D declines with a reason")
s, d2 = sender.call("GET", f"/envelopes/{env2['id']}")
ok(d2["status"] == "declined" and d2["signers"][0]["declineReason"] == "Sai số tiền ở điều 3", "document declined, reason kept")
ok(len(mails(sender_email, "envelope_declined")) == 1, "sender told about the decline")

s, up3 = sender.multipart("/documents", {"title": "third.pdf", "file": PDF})
f_email = f"f-{tag}@example.com"
s, env3 = sender.call("POST", "/envelopes", {"documentId": up3["publicId"], "docNumber": "123/2026/BB-AP", "stamp": False,
                                             "signers": [{"name": "F", "email": f_email, "method": "digital", "boxes": [box()]}]})
ok(s == 200 and env3["docNumber"] == "123/2026/BB-AP" and not env3["documents"][0]["stamped"], "manual number, stamp turned off")
tf = link_token(mails(f_email, "envelope_invite")[0])
s, lk = sender.call("GET", f"/envelopes/{env3['id']}/signers/{env3['signers'][0]['id']}/link")
ok(s == 200 and lk["link"].endswith(tf), "sender can copy the signer's link")
s, _ = sender.call("POST", f"/envelopes/{env3['id']}/remind")
ok(s == 429, "remind right after inviting is throttled")
# Wrong address: the sender fixes the signer, the old link dies, a new invite goes out.
f2_email = f"f2-{tag}@example.com"; sid3 = env3["signers"][0]["id"]
ok(sender.call("POST", f"/envelopes/{env3['id']}/signers/{sid3}", {"name": "F", "email": "bad"})[0] == 400, "signer fix: invalid email refused")
s, d = sender.call("POST", f"/envelopes/{env3['id']}/signers/{sid3}", {"name": "Phạm Văn F", "email": f2_email})
ok(s == 200 and d["signers"][0]["email"] == f2_email and d["signers"][0]["name"] == "Phạm Văn F", "sender changes a pending signer's name and email")
ok(anon.call("GET", f"/sign/{tf}")[0] == 404, "old signing link stops working")
tf = link_token(mails(f2_email, "envelope_invite")[0]); f_email = f2_email
ok(anon.call("GET", f"/sign/{tf}")[1]["me"]["email"] == f2_email, "new address gets a working invite")
ok(sender.call("POST", f"/envelopes/{env_id}/signers/{env['signers'][0]['id']}", {"email": f"x-{tag}@example.com"})[0] == 400, "a signer who already signed cannot be changed")
s, au3 = sender.call("GET", f"/envelopes/{env3['id']}/audit")
ok(any(e["event"] == "signer_changed" and e["detail"]["to"] == f2_email for e in au3["events"]), "audit records the change")
s, ct = sender.call("GET", "/envelope-contacts")
by = {c["email"]: c for c in ct["contacts"]}
ok(s == 200 and by[b_email]["org"] == "Công ty Bình Minh" and by[b_email]["taxCode"] == MST_B and by[b_email]["method"] == "digital" and f2_email in by, "address book lists past signers with company and tax code")
s, z = sender.call("GET", f"/envelopes/{env_id}/zip")
import io, zipfile
names = zipfile.ZipFile(io.BytesIO(z)).namelist() if s == 200 else []
ok(len(names) == 3 and all("/" in n and n.endswith(".pdf") for n in names) and any(n.startswith(f"HĐ-{year}-0001") for n in names) and any(n.startswith(f"BBNT-{year}-0001") for n in names), f"zip holds the whole bộ hồ sơ, a folder per document ({names})")
ok(zipfile.ZipFile(io.BytesIO(z)).read([n for n in names if "Phu luc" in n][0]) == finals[1], "zipped file is the signed one")
ok(anon.call("GET", f"/envelopes/{env_id}/zip")[0] == 401, "zip needs the sender's account")
s, c = sender.call("POST", f"/envelopes/{env3['id']}/cancel")
ok(s == 200 and c["status"] == "cancelled", "sender cancels")
ok(len(mails(f_email, "envelope_stopped")) == 1, "pending signer told it was cancelled")
s, v = anon.call("GET", f"/sign/{tf}")
ok(v["envelope"]["status"] == "cancelled" and not v["me"]["myTurn"], "link shows the document is cancelled")
ok(anon.call("POST", f"/sign/{tf}/job")[0] == 400, "cannot sign a cancelled document")
s, lst = sender.call("GET", "/envelopes")
ok(len(lst["envelopes"]) == 4 and lst["total"] == 4 and not lst["hasMore"] and lst["plan"] == "pro" and len(lst["docTypes"]) == 8, "register lists 4 documents")
s, pg = sender.call("GET", "/envelopes?limit=2&offset=3")
ok(len(pg["envelopes"]) == 1 and pg["total"] == 4 and pg["envelopes"][0]["id"] == env_id and len(pg["envelopes"][0]["signers"]) == 2 and pg["envelopes"][0]["files"] == 2, "register pages (limit/offset) with signers and file counts")
s, f = sender.call("GET", f"/envelopes/{env_id}/file?doc=1&download=1")
ok(s == 200 and f == finals[1], "sender downloads a finished file")
print("ALL SIGNED DOCUMENT TESTS PASSED")
PY
