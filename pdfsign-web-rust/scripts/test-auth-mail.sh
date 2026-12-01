#!/usr/bin/env bash
# Email (DigiMail) + password reset + Google sign-in, against local mocks.
# Server env: DIGIMAIL_API_URL=http://127.0.0.1:9911 DIGIMAIL_API_KEY=test-digimail-key
#   GOOGLE_CLIENT_ID=test-google-client GOOGLE_CLIENT_SECRET=test-google-secret
#   GOOGLE_AUTH_URL=http://127.0.0.1:9912/auth GOOGLE_TOKEN_URL=http://127.0.0.1:9912/token
#   GOOGLE_USERINFO_URL=http://127.0.0.1:9912/userinfo  (+ ADMIN_EMAILS with $ADMIN_EMAIL)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export APP_URL="${APP_URL:-http://127.0.0.1:8080}" ADMIN_EMAIL="${ADMIN_EMAIL:-ci-admin@pdfsign.local}"
export MOCK_DIR="$(mktemp -d)"
python3 "$HERE/mock-mail-google.py" > "$MOCK_DIR/mock.log" 2>&1 &
MOCK_PID=$!
trap 'kill $MOCK_PID 2>/dev/null || true; rm -rf "$MOCK_DIR"' EXIT
for i in $(seq 1 30); do grep -q "mocks up" "$MOCK_DIR/mock.log" 2>/dev/null && break; sleep 0.2; done
export SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
python3 - <<'PY'
import http.cookiejar, json, os, re, time, urllib.parse, urllib.request, urllib.error, uuid

APP = os.environ["APP_URL"]; BASE = APP + "/api/v1"; MAIL = os.path.join(os.environ["MOCK_DIR"], "mail.jsonl")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k): return None

class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar), NoRedirect)
    def raw(self, method, url, body=None):
        h = {"X-Pdfsign-Fingerprint": "fp-auth-test"}
        data = None
        if body is not None: h["Content-Type"] = "application/json"; data = json.dumps(body).encode()
        req = urllib.request.Request(url, data=data, method=method, headers=h)
        try:
            r = self.op.open(req); return r.status, r.headers, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read().decode()
    def call(self, method, path, body=None):
        s, _, t = self.raw(method, BASE + path, body)
        try: return s, json.loads(t) if t else None
        except Exception: return s, {"raw": t}

def ok(c, m):
    if not c: raise SystemExit("FAIL: " + m)
    print("ok -", m)

def mails(to, kind=None, timeout=5):
    end = time.time() + timeout
    while time.time() < end:
        if os.path.exists(MAIL):
            rows = [json.loads(l) for l in open(MAIL) if l.strip()]
            got = [m for m in rows if m["to"] == to and (kind is None or m["tags"].get("type") == kind)]
            if got: return got
        time.sleep(0.2)
    return []

def set_profile(**p):
    req = urllib.request.Request("http://127.0.0.1:9912/_profile", data=json.dumps(p).encode(), method="POST", headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req).read()

def google_login(c, next_path="/documents", expect_ok=True):
    s, h, _ = c.raw("GET", BASE + "/auth/google/start?" + urllib.parse.urlencode({"next": next_path}))
    ok(s in (302, 303, 307), f"google start redirects ({s})")
    loc = h["Location"]; q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(loc).query))
    ok(q.get("code_challenge_method") == "S256" and q.get("state") and q.get("redirect_uri", "").endswith("/api/v1/auth/google/callback"), "google auth URL has PKCE, state, callback")
    s, h, _ = c.raw("GET", loc)  # "Google" sends the browser back with a code
    cb = h["Location"]
    s, h, _ = c.raw("GET", cb)
    return s, h.get("Location")

s, cfg = Client().call("GET", "/auth/config")
ok(cfg == {"google": True, "passwordReset": True}, f"auth config reports google + reset ({cfg})")

# --- welcome email on sign-up
email = f"mail-{uuid.uuid4().hex[:8]}@pdfsign.local"; pw = "first-pass-123"
u = Client(); ok(u.call("POST", "/auth/register", {"email": email, "password": pw, "name": "Lan <b>"})[0] == 200, "register")
w = mails(email, "welcome"); ok(len(w) == 1, "welcome email sent through DigiMail")
ok(w[0]["from"] == "no-reply@pdfsign.vn" and w[0]["stream"] == "transactional" and "Lan &lt;b&gt;" in w[0]["html"], "welcome: sender, stream, name escaped")

# --- email verification (link in the welcome email) and account security
ok(u.call("GET", "/auth/me")[1]["emailVerified"] is False, "new password account starts unverified")
vt = re.search(r"/xac-minh-email\?t=([A-Za-z0-9_.]+)", w[0]["text"])
ok(vt is not None and "Xác minh email" in w[0]["html"], "welcome email carries the verification link")
anon = Client()
ok(anon.call("POST", "/auth/verify-email", {"token": vt.group(1)[:-1] + ("0" if vt.group(1)[-1] != "0" else "1")})[0] == 400, "tampered verification token refused")
ok(anon.call("POST", "/auth/verify-email", {"token": vt.group(1)})[0] == 200, "verification link works without being signed in")
ok(u.call("GET", "/auth/me")[1]["emailVerified"] is True, "account now verified")
ok(u.call("POST", "/auth/verify-email/resend")[1].get("alreadyVerified"), "resend says already verified")
u2 = Client(); e2 = f"mail-{uuid.uuid4().hex[:8]}@pdfsign.local"; u2.call("POST", "/auth/register", {"email": e2, "password": pw})
ok(u2.call("POST", "/auth/verify-email/resend")[0] == 200 and len(mails(e2, "verify_email")) == 1, "resend sends a verification email")
ok(u2.call("POST", "/auth/verify-email/resend")[0] == 429, "resend throttled")
s, sec = u.call("GET", "/account/security"); ok(s == 200 and sec["hasPassword"] and sec["otherSessions"] == 0, "security info")
other = Client(); other.call("POST", "/auth/login", {"email": email, "password": pw})
ok(u.call("GET", "/account/security")[1]["otherSessions"] == 1, "second device counted")
ok(u.call("POST", "/account/password", {"current": "wrong-pass-000", "newPassword": "changed-pass-456"})[0] == 400, "change password needs the current one")
s, d = u.call("POST", "/account/password", {"current": pw, "newPassword": "changed-pass-456"})
ok(s == 200 and d["signedOut"] == 1, "password changed, other device signed out")
ok(other.call("GET", "/auth/me")[0] == 401 and u.call("GET", "/auth/me")[0] == 200, "only this device stays signed in")
ok(len(mails(email, "password_changed")) == 1, "password change notice emailed")
pw = "changed-pass-456"

# --- two-step sign-in (TOTP)
import base64, hashlib, hmac, struct
def totp(secret, step_offset=0):
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    h = hmac.new(key, struct.pack(">Q", int(time.time()) // 30 + step_offset), hashlib.sha1).digest()
    o = h[19] & 15
    return "%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7fffffff) % 1000000)
s, st = u.call("POST", "/account/2fa/setup"); ok(s == 200 and st["otpauthUrl"].startswith("otpauth://totp/PDFSign:") and "<svg" in st["qrSvg"], "2FA setup returns secret and QR")
ok(u.call("POST", "/account/2fa/enable", {"code": "000000"})[0] == 400, "2FA needs a right code to turn on")
code = totp(st["secret"])
s, en = u.call("POST", "/account/2fa/enable", {"code": code}); ok(s == 200 and len(en["recoveryCodes"]) == 10, "2FA on, 10 recovery codes")
ok(u.call("GET", "/account/security")[1]["twoStep"] is True, "security shows 2FA on")
t = Client(); s, d = t.call("POST", "/auth/login", {"email": email, "password": pw})
ok(s == 401 and d.get("errorCode") == "TOTP_REQUIRED", "login with password alone asks for the code")
s, d = t.call("POST", "/auth/login", {"email": email, "password": pw, "code": code})
ok(s == 401 and d.get("errorCode") == "TOTP_INVALID", "a code already used is refused (no replay)")
ok(t.call("POST", "/auth/login", {"email": email, "password": pw, "code": totp(st["secret"], 1)})[0] == 200, "login with a fresh code")
t2 = Client(); rc = en["recoveryCodes"][0]
ok(t2.call("POST", "/auth/login", {"email": email, "password": pw, "code": rc})[0] == 200, "login with a recovery code")
ok(Client().call("POST", "/auth/login", {"email": email, "password": pw, "code": rc})[1].get("errorCode") == "TOTP_INVALID", "recovery code works once")
ok(u.call("POST", "/account/2fa/disable", {"code": "111111"})[0] == 400, "turning 2FA off needs a code")
ok(u.call("POST", "/account/2fa/disable", {"code": en["recoveryCodes"][1]})[0] == 200 and u.call("GET", "/account/security")[1]["twoStep"] is False, "2FA off with a recovery code")
ok(Client().call("POST", "/auth/login", {"email": email, "password": pw})[0] == 200, "password alone works again")

bf = Client(); codes = [bf.call("POST", "/auth/login", {"email": e2, "password": f"guess-{i}-xxxx"})[0] for i in range(9)]
ok(codes[:8] == [401] * 8 and codes[8] == 429, f"login locks after 8 wrong passwords ({codes})")
ok(bf.call("POST", "/auth/login", {"email": e2, "password": pw})[0] == 429, "even the right password waits out the lock")
h = urllib.request.urlopen(APP + "/").headers
ok(h.get("X-Frame-Options") == "SAMEORIGIN" and h.get("X-Content-Type-Options") == "nosniff" and "frame-ancestors" in (h.get("Content-Security-Policy") or "") and h.get("Referrer-Policy"), "security headers on pages")

# --- forgot / reset
ok(Client().call("POST", "/auth/forgot", {"email": "nobody-" + email})[0] == 200, "forgot for unknown email answers the same")
ok(not mails("nobody-" + email, timeout=1), "no email for unknown address")
ok(Client().call("POST", "/auth/forgot", {"email": email.upper()})[0] == 200, "forgot (case-insensitive)")
r = mails(email, "password_reset"); ok(len(r) == 1, "reset email sent")
link = re.search(r"https?://\S+/reset-password\?token=([A-Za-z0-9_\-]+)", r[0]["text"]); ok(link, "reset link in email text")
token = link.group(1)
Client().call("POST", "/auth/forgot", {"email": email}); time.sleep(1)
ok(len(mails(email, "password_reset")) == 1, "second request within a minute sends nothing")
c2 = Client()
ok(c2.call("POST", "/auth/reset", {"token": token, "password": "short"})[0] == 400, "weak password refused")
ok(c2.call("POST", "/auth/reset", {"token": "bogus", "password": "new-pass-1234"})[0] == 400, "bogus token refused")
s, d = c2.call("POST", "/auth/reset", {"token": token, "password": "new-pass-1234"})
ok(s == 200 and d["email"] == email, "reset with valid token signs in")
ok(c2.call("GET", "/auth/me")[1]["email"] == email, "session after reset")
ok(u.call("GET", "/auth/me")[0] == 401, "other sessions signed out after reset")
ok(Client().call("POST", "/auth/login", {"email": email, "password": pw})[0] == 401, "old password no longer works")
ok(Client().call("POST", "/auth/login", {"email": email, "password": "new-pass-1234"})[0] == 200, "new password works")
ok(Client().call("POST", "/auth/reset", {"token": token, "password": "again-pass-1234"})[0] == 400, "reset link is single-use")

# --- Google: new account
gmail = f"g-{uuid.uuid4().hex[:8]}@gmail.com"
set_profile(sub="sub-" + gmail, email=gmail, email_verified=True, name="Google User")
g = Client(); s, loc = google_login(g, "/documents")
ok(s in (302, 303, 307) and loc == "/documents", f"google callback signs in and goes to next ({s} {loc})")
ok(g.call("GET", "/auth/me")[1]["email"] == gmail, "google account created + session")
ok(len(mails(gmail, "welcome")) == 1, "welcome email for new google account")
g2 = Client(); s, loc = google_login(g2, "//evil.example")
ok(loc == "/dashboard", "open redirect blocked (next=//evil → /dashboard)")
ok(g2.call("GET", "/auth/me")[1]["email"] == gmail, "same google account signs in again (no duplicate)")

# --- Google links to an existing UNVERIFIED password account and kills its password
victim = f"victim-{uuid.uuid4().hex[:8]}@gmail.com"
attacker = Client(); ok(attacker.call("POST", "/auth/register", {"email": victim, "password": "attacker-pass-1"})[0] == 200, "someone pre-registers an address with a password")
set_profile(sub="sub-" + victim, email=victim, email_verified=True, name="Real Owner")
owner = Client(); s, loc = google_login(owner)
ok(owner.call("GET", "/auth/me")[1]["email"] == victim, "real owner signs in with google (account linked)")
ok(attacker.call("GET", "/auth/me")[0] == 401, "pre-registered sessions revoked on link")
ok(Client().call("POST", "/auth/login", {"email": victim, "password": "attacker-pass-1"})[0] == 401, "pre-registered password no longer works")

# --- Google: verified password account keeps its password when linked
s, loc = google_login(Client()) if False else (None, None)
set_profile(sub="sub2-" + email, email=email, email_verified=True, name="Lan")
k = Client(); s, loc = google_login(k)
ok(k.call("GET", "/auth/me")[1]["email"] == email, "google links to verified password account")
ok(Client().call("POST", "/auth/login", {"email": email, "password": "new-pass-1234"})[0] == 200, "verified account keeps its password")

# --- Google failures
set_profile(sub="sub-unv", email=f"unv-{uuid.uuid4().hex[:6]}@gmail.com", email_verified=False, name="U")
s, loc = google_login(Client()); ok(loc == "/login?error=google_unverified", "unverified google email refused")
c = Client(); s, h, _ = c.raw("GET", BASE + "/auth/google/start"); loc = h["Location"]
s, h, _ = c.raw("GET", loc); cb = h["Location"].replace("state=", "state=tampered")
s, h, _ = c.raw("GET", cb); ok(h.get("Location") == "/login?error=google_failed", "tampered state refused")
s, h, _ = Client().raw("GET", BASE + "/auth/google/callback?code=x&state=y"); ok(h.get("Location") == "/login?error=google_expired", "callback without the state cookie refused")

# --- admin test mail + payment receipt
admin = Client(); a = admin.call("POST", "/auth/login", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
if a[0] != 200: admin.call("POST", "/auth/register", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
import sys; sys.path.insert(0, os.environ.get("SCRIPTS_DIR", ".")); from verify_email import verify_email
verify_email(admin)
s, d = admin.call("POST", "/admin/mail/test", {"to": email}); ok(s == 200 and d["ok"], "admin test mail")
ok(len(mails(email, "test")) == 1, "test mail delivered to DigiMail")
s, d = admin.call("GET", "/admin/overview"); ok(d["integrations"]["mail"] and d["integrations"]["google"], "overview shows mail + google on")
s, p = admin.call("POST", "/admin/payments", {"user": email, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000})
ok(s == 200, "payment recorded")
pm = mails(email, "payment_confirmed"); ok(len(pm) == 1 and "100.000đ" in pm[0]["html"] and pm[0]["_idem"] == f"pdfsign-payment-{p['id']}", "payment receipt email (amount, idempotency key)")
# Pro ends → "files kept until …" email (needs a kept file).
email2 = f"grace-{uuid.uuid4().hex[:8]}@pdfsign.local"
v = Client(); s, me = v.call("POST", "/auth/register", {"email": email2, "password": "grace-pass-123"})
admin.call("POST", "/admin/payments", {"user": email2, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000})
b = "----x" + uuid.uuid4().hex
pdf = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"k.pdf\"\r\nContent-Type: application/pdf\r\n\r\n").encode() + pdf + f"\r\n--{b}--\r\n".encode()
req = urllib.request.Request(BASE + "/documents", data=body, method="POST", headers={"Content-Type": f"multipart/form-data; boundary={b}", "X-Pdfsign-Fingerprint": "fp-auth-test"})
ok(v.op.open(req).status == 200, "Pro user keeps a file")
import datetime
past = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)).isoformat()
admin.call("POST", f"/admin/users/{me['id']}/plan", {"plan": "pro", "planPeriod": "monthly", "expiresAt": past})
s, r = admin.call("POST", "/admin/maintenance/run"); ok(s == 200 and r["plansExpired"] >= 1 and r["graceNotices"] >= 1, f"plan expired + grace notice sent ({r})")
pe = mails(email2, "plan_ended"); ok(len(pe) == 1 and "giữ đến" in pe[0]["subject"], "plan-ended email says until when files are kept")
print("ALL AUTH + MAIL TESTS PASSED")
PY
