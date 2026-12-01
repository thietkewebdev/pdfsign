#!/usr/bin/env bash
# System admin: access control, payments + plan extension, lock/unlock, password reset,
# roles (last-admin + ADMIN_EMAILS guards), document delete, audit log.
# Needs the server started with ADMIN_EMAILS containing $ADMIN_EMAIL.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export APP_URL="${APP_URL:-http://127.0.0.1:8080}"
export ADMIN_EMAIL="${ADMIN_EMAIL:-ci-admin@pdfsign.local}"
export SAMPLE="${SAMPLE:-$ROOT/pdfsign-signer-rust/tests/fixtures/sample.pdf}"
export SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
python3 - <<'PY'
import http.cookiejar, json, os, time, urllib.request, urllib.error, uuid

BASE = os.environ["APP_URL"] + "/api/v1"
ADMIN = os.environ["ADMIN_EMAIL"]
PASS = "admin-test-pass-12"

class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
    def call(self, method, path, body=None, headers=None, raw=None, ctype=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        h = {"X-Pdfsign-Fingerprint": "fp-admin-test"}
        if body is not None: h["Content-Type"] = "application/json"
        if ctype: h["Content-Type"] = ctype
        h.update(headers or {})
        req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
        try:
            with self.op.open(req) as r:
                t = r.read().decode(); return r.status, (json.loads(t) if t else None)
        except urllib.error.HTTPError as e:
            t = e.read().decode()
            try: return e.code, json.loads(t)
            except Exception: return e.code, {"raw": t}

def ok(cond, msg):
    if not cond: raise SystemExit("FAIL: " + msg)
    print("ok -", msg)

def auth(c, email, password=PASS, name="T"):
    s, d = c.call("POST", "/auth/register", {"email": email, "password": password, "name": name})
    if s == 409:
        s, d = c.call("POST", "/auth/login", {"email": email, "password": password})
    return s, d

admin = Client()
s, _ = auth(admin, ADMIN, name="Admin")
ok(s == 200, f"admin signs in ({s})")
import sys; sys.path.insert(0, os.environ.get("SCRIPTS_DIR", ".")); from verify_email import verify_email
verify_email(admin)  # ADMIN_EMAILS applies once the address is verified
s, me = admin.call("GET", "/auth/me")
ok(me["role"] == "ADMIN", "ADMIN_EMAILS email has role ADMIN")

u_email = f"adm-user-{uuid.uuid4().hex[:8]}@pdfsign.local"
user = Client()
ok(auth(user, u_email)[0] == 200, "regular user registers")
for path in ["/admin/overview", "/admin/users", "/admin/documents", "/admin/payments", "/admin/audit"]:
    ok(user.call("GET", path)[0] == 403, f"regular user blocked from {path}")
ok(Client().call("GET", "/admin/overview")[0] == 403, "anonymous blocked")

s, o = admin.call("GET", "/admin/overview")
ok(s == 200 and len(o["series"]) == 30 and "mrrEstimate" in o["revenue"], "overview has 30-day series + revenue")
s, lst = admin.call("GET", f"/admin/users?q={u_email}")
ok(s == 200 and lst["total"] == 1 and lst["users"][0]["email"] == u_email, "user search")
uid = lst["users"][0]["id"]

# Payments: first payment starts today, a second one on the same plan extends from the expiry.
s, p1 = admin.call("POST", "/admin/payments", {"user": u_email, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000, "reference": "FT-TEST-1"})
ok(s == 200 and p1["plan"] == "pro", f"payment recorded ({s} {p1})")
s, p2 = admin.call("POST", "/admin/payments", {"user": uid, "plan": "pro", "planPeriod": "monthly", "months": 2, "amountVnd": 200000})
from datetime import datetime
e1 = datetime.fromisoformat(p1["planExpiresAt"]); e2 = datetime.fromisoformat(p2["planExpiresAt"])
ok(55 <= (e2 - e1).days <= 62, f"second payment extends from previous expiry ({(e2-e1).days} days)")
ok(admin.call("POST", "/admin/payments", {"user": uid, "plan": "free", "planPeriod": "monthly", "months": 1, "amountVnd": 0})[0] == 400, "payment for free plan refused")
s, q = user.call("GET", "/billing/quota")
ok(q["plan"] == "pro" and q["monthlyFileQuota"] == 100, "user now on Pro plan")
s, pays = admin.call("GET", "/admin/payments?q=FT-TEST-1")
ok(pays["total"] >= 1 and pays["sumVnd"] >= 100000, "payment searchable by reference")

# Lock: sessions die, login says locked; unlock restores.
ok(admin.call("POST", f"/admin/users/{uid}/status", {"disabled": True, "reason": "test"})[0] == 200, "lock user")
ok(user.call("GET", "/auth/me")[0] == 401, "locked user's session is revoked")
s, d = Client().call("POST", "/auth/login", {"email": u_email, "password": PASS})
ok(s == 403 and "khóa" in d.get("error", ""), "locked user gets a clear lock message")
s, d = Client().call("POST", "/auth/login", {"email": u_email, "password": "wrong-password-1"})
ok(s == 401, "wrong password on a locked account still says wrong password")
ok(admin.call("POST", f"/admin/users/{uid}/status", {"disabled": False})[0] == 200, "unlock user")
ok(user.call("POST", "/auth/login", {"email": u_email, "password": PASS})[0] == 200, "unlocked user signs in")

# Password reset.
s, r = admin.call("POST", f"/admin/users/{uid}/reset-password")
temp = r["temporaryPassword"]
ok(s == 200 and len(temp) == 12, "temporary password issued")
ok(Client().call("POST", "/auth/login", {"email": u_email, "password": PASS})[0] == 401, "old password no longer works")
ok(user.call("POST", "/auth/login", {"email": u_email, "password": temp})[0] == 200, "temporary password works")

# Roles.
s, me = admin.call("GET", "/auth/me"); admin_id = me["id"]
ok(admin.call("POST", f"/admin/users/{admin_id}/status", {"disabled": True})[0] == 400, "admin cannot lock self")
ok(admin.call("POST", f"/admin/users/{admin_id}/role", {"role": "USER"})[0] == 400, "ADMIN_EMAILS admin cannot be demoted here")
ok(admin.call("POST", f"/admin/users/{uid}/role", {"role": "ADMIN"})[0] == 200, "grant admin")
ok(user.call("GET", "/admin/overview")[0] == 200, "new admin can open admin API")
ok(admin.call("POST", f"/admin/users/{uid}/status", {"disabled": True})[0] == 400, "cannot lock an admin")
ok(admin.call("POST", f"/admin/users/{uid}/role", {"role": "USER"})[0] == 200, "revoke admin")
ok(user.call("GET", "/admin/overview")[0] == 403, "revoked admin is blocked again")

# Document delete.
boundary = uuid.uuid4().hex
pdf = open(os.environ["SAMPLE"], "rb").read()
body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nadmin-del.pdf\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"\r\nContent-Type: application/pdf\r\n\r\n").encode() + pdf + f"\r\n--{boundary}--\r\n".encode()
s, up = user.call("POST", "/documents", raw=body, ctype=f"multipart/form-data; boundary={boundary}")
ok(s == 200, f"user uploads a document ({s})")
pid = up["publicId"]
s, docs = admin.call("GET", f"/admin/documents?q={pid}")
ok(docs["total"] == 1 and docs["documents"][0]["ownerEmail"] == u_email, "admin finds the document")
s, vers = admin.call("GET", f"/admin/documents/{pid}/versions")
ok(s == 200 and len(vers["versions"]) == 1 and vers["versions"][0]["version"] == 1 and vers["ownerEmail"] == u_email, "admin lists document versions")
def raw_get(client, path):
    req = urllib.request.Request(BASE + path, headers={"X-Pdfsign-Fingerprint": "fp-admin-test"})
    try:
        with client.op.open(req) as r: return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e: return e.code, e.headers, e.read()
s, h, data = raw_get(admin, f"/admin/documents/{pid}/file?v=1")
ok(s == 200 and h["Content-Type"] == "application/pdf" and data[:5] == b"%PDF-" and data == pdf, "admin opens the member's file (exact bytes)")
ok(h["Content-Disposition"].startswith("inline;") and "no-store" in h["Cache-Control"], "file served inline, not cached")
s, h, _ = raw_get(admin, f"/admin/documents/{pid}/file?v=1&download=1")
ok(s == 200 and h["Content-Disposition"].startswith("attachment;") and "filename*=UTF-8''admin-del.pdf" in h["Content-Disposition"], "download gives an attachment with the title as file name")
ok(raw_get(user, f"/admin/documents/{pid}/file?v=1")[0] == 403, "regular user cannot use the admin file route")
ok(raw_get(admin, f"/admin/documents/{pid}/file?v=9")[0] == 404, "missing version is 404")
s, a = admin.call("GET", "/admin/audit?q=admin-del.pdf")
ok(sum(1 for e in a["entries"] if e["action"] == "document.view") >= 2, "every open is in the audit log")
ok(admin.call("DELETE", f"/admin/documents/{pid}")[0] == 200, "admin deletes the document")
ok(raw_get(admin, f"/admin/documents/{pid}/file?v=1")[0] == 410, "deleted file is gone for admins too")
s, _ = user.call("GET", f"/documents/{pid}/file")
ok(s in (404, 410), f"deleted document file is gone ({s})")
ok(admin.call("DELETE", f"/admin/documents/{pid}")[0] == 400, "second delete refused")

# Back to free clears the expiry.
s, r = admin.call("POST", f"/admin/users/{uid}/plan", {"plan": "free", "planPeriod": "monthly"})
ok(s == 200 and r["planExpiresAt"] is None, "plan back to free clears expiry")

# Audit log.
s, a = admin.call("GET", f"/admin/audit?q={u_email}")
acts = {e["action"] for e in a["entries"]}
need = {"payment.create", "user.disable", "user.enable", "user.reset_password", "user.role", "user.plan"}
ok(need <= acts, f"audit log records every action ({sorted(acts)})")
ok(all("temporaryPassword" not in json.dumps(e) for e in a["entries"]), "temporary password never written to the audit log")
print("ALL ADMIN TESTS PASSED")
PY
