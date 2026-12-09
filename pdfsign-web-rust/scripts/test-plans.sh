#!/usr/bin/env bash
# Two plans: Free (monthly files, PDFs auto-deleted) vs Pro (PDFs kept, storage
# cap), per-user limits, owner delete, and the grace period after Pro ends.
# Needs the server started with ADMIN_EMAILS containing $ADMIN_EMAIL.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export APP_URL="${APP_URL:-http://127.0.0.1:8080}" ADMIN_EMAIL="${ADMIN_EMAIL:-ci-admin@pdfsign.local}"
export SAMPLE="${SAMPLE:-$ROOT/pdfsign-signer-rust/tests/fixtures/sample.pdf}"
export SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
python3 - <<'PY'
import datetime, http.cookiejar, json, os, urllib.request, urllib.error, uuid

APP = os.environ["APP_URL"]; BASE = APP + "/api/v1"
PDF = open(os.environ["SAMPLE"], "rb").read()

class Client:
    def __init__(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def call(self, method, path, body=None, raw=None, ctype=None):
        h = {"X-Pdfsign-Fingerprint": "fp-plans-test"}
        data = raw
        if body is not None: h["Content-Type"] = "application/json"; data = json.dumps(body).encode()
        if ctype: h["Content-Type"] = ctype
        req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
        try:
            r = self.op.open(req); t = r.read().decode(); s = r.status
        except urllib.error.HTTPError as e:
            t = e.read().decode(); s = e.code
        try: return s, json.loads(t) if t else None
        except Exception: return s, {"raw": t}
    def upload(self, title="t.pdf"):
        b = "----pdfsign" + uuid.uuid4().hex
        body = (f"--{b}\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\n{title}\r\n"
                f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{title}\"\r\nContent-Type: application/pdf\r\n\r\n").encode() + PDF + f"\r\n--{b}--\r\n".encode()
        return self.call("POST", "/documents", raw=body, ctype=f"multipart/form-data; boundary={b}")

def ok(c, m):
    if not c: raise SystemExit("FAIL: " + m)
    print("ok -", m)

s, plans = Client().call("GET", "/billing/plans")
ids = [p["id"] for p in plans["plans"]]
ok(ids == ["free", "pro"], f"two plans on sale {ids}")
pro = plans["plans"][1]
ok(pro["monthlyVnd"] == 100000 and pro["yearlyVnd"] == 1000000 and pro["monthlyFileQuota"] == 100 and pro["storageMb"] == 1024 and pro["keepsFiles"], "Pro: 100.000đ, 100 files, 1GB, keeps files")
ok(plans["freeMonthlyFiles"] == 5, "Free: 5 files a month")

adm = Client()
s, _ = adm.call("POST", "/auth/register", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
if s != 200: s, _ = adm.call("POST", "/auth/login", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
import sys; sys.path.insert(0, os.environ.get("SCRIPTS_DIR", ".")); from verify_email import verify_email
verify_email(adm)
ok(s == 200, "admin signs in")

email = f"plans-{uuid.uuid4().hex[:8]}@example.com"
u = Client(); s, me = u.call("POST", "/auth/register", {"email": email, "password": "plans-pass-123"})
uid = me["id"]
s, q = u.call("GET", "/billing/quota")
ok(q["plan"] == "free" and q["monthlyFileQuota"] == 5 and q["remaining"] == 5 and not q["keepsFiles"], "new account: Free, 5 files left this month")

s, d1 = u.upload("free.pdf")
ok(s == 200, "free upload works")
s, doc = u.call("GET", f"/documents/{d1['publicId']}")
ok(doc.get("expiresAt"), "free document has an auto-delete time")

# Pro via admin payment → files kept, storage counted.
s, p = adm.call("POST", "/admin/payments", {"user": uid, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000})
ok(s == 200, "admin records a Pro payment")
s, doc = u.call("GET", f"/documents/{d1['publicId']}")
ok(doc.get("expiresAt") is None, "upgrading keeps the earlier free document")
s, d2 = u.upload("pro.pdf")
s, doc = u.call("GET", f"/documents/{d2['publicId']}")
ok(s == 200 and doc.get("expiresAt") is None, "Pro upload has no auto-delete")
s, q = u.call("GET", "/billing/quota")
ok(q["keepsFiles"] and q["storageLimitBytes"] == 1024 * 1024 * 1024 and q["storageUsedBytes"] >= 2 * len(PDF), "quota shows 1GB storage and bytes used")
s, lst = u.call("GET", "/documents")
ok(lst["keepsFiles"] and "lâu dài" in lst["retentionLabel"], "documents list says files are kept")

# Per-user limits (customers who contact for more).
ok(u.call("GET", f"/admin/users/{uid}/limits")[0] == 403, "members cannot read limits")
s, l = adm.call("POST", f"/admin/users/{uid}/limits", {"fileQuota": 300, "storageMb": 0})
ok(s == 200 and l["filesPerMonth"] == 300 and l["storageLimitBytes"] == 0, "admin sets 300 files/month and 0MB storage")
s, r = u.upload("too-big.pdf")
ok(s == 413 and r.get("errorCode") == "STORAGE_FULL", f"over storage → 413 STORAGE_FULL ({s})")
s, _ = u.call("GET", f"/documents/{d1['publicId']}")
ok(s == 200, "existing files are not deleted for being over storage")
s, l = adm.call("POST", f"/admin/users/{uid}/limits", {"fileQuota": None, "storageMb": None})
ok(l["filesPerMonth"] == 100 and l["storageLimitBytes"] == 1024 * 1024 * 1024, "clearing limits restores Pro defaults")

# Owner deletes a document; a stranger cannot.
other = Client(); other.call("POST", "/auth/register", {"email": f"o-{uuid.uuid4().hex[:8]}@example.com", "password": "other-pass-123"})
ok(other.call("DELETE", f"/documents/{d2['publicId']}")[0] == 404, "another user cannot delete it")
s, _ = u.call("DELETE", f"/documents/{d2['publicId']}")
ok(s == 200, "owner deletes a document")
ok(u.call("GET", f"/documents/{d2['publicId']}")[0] in (404, 410), "deleted document is gone")

# Pro ends (expiry in the past) → Free + grace, files still there.
past = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)).isoformat()
s, _ = adm.call("POST", f"/admin/users/{uid}/plan", {"plan": "pro", "planPeriod": "monthly", "expiresAt": past})
s, run = adm.call("POST", "/admin/maintenance/run")
ok(s == 200 and run["plansExpired"] >= 1, f"maintenance expires the plan ({run})")
s, q = u.call("GET", "/billing/quota")
ok(q["plan"] == "free" and q["filesDeleteAfter"], "user back on Free, deletion date set")
days = (datetime.datetime.fromisoformat(q["filesDeleteAfter"]) - datetime.datetime.now(datetime.timezone.utc)).days
ok(29 <= days <= 30, f"kept files get 30 days ({days})")
s, doc = u.call("GET", f"/documents/{d1['publicId']}")
ok(s == 200 and doc.get("expiresAt"), "file still available during grace, with its deletion time")
s, l = adm.call("GET", f"/admin/users/{uid}/limits")
ok(l["filesDeleteAfter"], "admin sees the pending deletion")

# Renewing during grace keeps everything again.
s, _ = adm.call("POST", "/admin/payments", {"user": uid, "plan": "pro", "planPeriod": "monthly", "months": 1, "amountVnd": 100000})
s, q = u.call("GET", "/billing/quota")
ok(q["plan"] == "pro" and not q["filesDeleteAfter"], "renewal cancels the deletion")
s, doc = u.call("GET", f"/documents/{d1['publicId']}")
ok(doc.get("expiresAt") is None, "file kept again after renewal")

# Admin moves the user to Free directly → grace as well.
s, _ = adm.call("POST", f"/admin/users/{uid}/plan", {"plan": "free"})
s, q = u.call("GET", "/billing/quota")
ok(q["plan"] == "free" and q["filesDeleteAfter"], "admin downgrade also starts the grace period")

s, au = adm.call("GET", "/admin/audit")
acts = [a["action"] for a in au["entries"]]
ok("user.limits" in acts and "plan.expired" in acts, "audit has limits change and plan expiry")
print("ALL PLAN TESTS PASSED")
PY
