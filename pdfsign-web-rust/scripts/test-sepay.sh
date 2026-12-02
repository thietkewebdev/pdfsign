#!/usr/bin/env bash
# Automatic payment (SePay): checkout → webhook → plan activated; plus the
# cases that must NOT activate (bad key, wrong account, short payment, no code)
# and admin resolution. Simulates SePay by POSTing webhooks the way SePay does.
# Server env: SEPAY_WEBHOOK_KEY=test-sepay-key SEPAY_HMAC_SECRET=test-sepay-hmac
#   SEPAY_BANK_ACCOUNT=0123456789 SEPAY_BANK_CODE=MBBank SEPAY_ACCOUNT_NAME="CONG TY DIGITECH"
#   (+ ADMIN_EMAILS with $ADMIN_EMAIL; DigiMail mock optional for receipt check)
set -euo pipefail
export APP_URL="${APP_URL:-http://127.0.0.1:8080}" ADMIN_EMAIL="${ADMIN_EMAIL:-ci-admin@pdfsign.local}"
export SEPAY_KEY="${SEPAY_KEY:-test-sepay-key}" SEPAY_HMAC="${SEPAY_HMAC:-test-sepay-hmac}" SEPAY_ACC="${SEPAY_ACC:-0123456789}"
export SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
python3 - <<'PY'
import hashlib, hmac, http.cookiejar, json, os, random, time, urllib.request, urllib.error, uuid

APP = os.environ["APP_URL"]; BASE = APP + "/api/v1"
KEY = os.environ["SEPAY_KEY"]; SECRET = os.environ["SEPAY_HMAC"]; ACC = os.environ["SEPAY_ACC"]

class Client:
    def __init__(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def call(self, method, path, body=None, headers=None, raw=None):
        h = {"X-Pdfsign-Fingerprint": "fp-sepay-test"}; h.update(headers or {})
        data = raw
        if body is not None: h["Content-Type"] = "application/json"; data = json.dumps(body).encode()
        req = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
        try:
            r = self.op.open(req); t = r.read().decode(); s = r.status
        except urllib.error.HTTPError as e:
            t = e.read().decode(); s = e.code
        try: return s, json.loads(t) if t else None
        except Exception: return s, {"raw": t}

def ok(c, m):
    if not c: raise SystemExit("FAIL: " + m)
    print("ok -", m)

anon = Client()
def hook(tx, auth="key", key=None):
    raw = json.dumps(tx).encode()
    h = {"Content-Type": "application/json"}
    if auth == "key": h["Authorization"] = "Apikey " + (key or KEY)
    elif auth == "hmac":
        ts = str(int(time.time()))
        sig = hmac.new(SECRET.encode(), ts.encode() + b"." + raw, hashlib.sha256).hexdigest()
        h["X-SePay-Timestamp"] = ts; h["X-SePay-Signature"] = "sha256=" + sig
    elif auth == "stale":
        ts = str(int(time.time()) - 3600)
        sig = hmac.new(SECRET.encode(), ts.encode() + b"." + raw, hashlib.sha256).hexdigest()
        h["X-SePay-Timestamp"] = ts; h["X-SePay-Signature"] = "sha256=" + sig
    return anon.call("POST", "/billing/sepay/webhook", headers=h, raw=raw)

def tx(amount, content, code=None, acc=ACC, kind="in"):
    return {"id": random.randint(10**8, 10**9), "gateway": "MBBank", "transactionDate": time.strftime("%Y-%m-%d %H:%M:%S"),
            "accountNumber": acc, "subAccount": None, "code": code, "content": content, "transferType": kind,
            "description": "BankAPINotify " + content, "transferAmount": amount, "accumulated": 0,
            "referenceCode": "FT" + str(random.randint(10**9, 10**10))}

s, plans = anon.call("GET", "/billing/plans")
ok(s == 200 and plans.get("checkout") is True, "plans report automatic checkout on")
ok(anon.call("POST", "/billing/checkout", {"plan": "pro", "planPeriod": "monthly"})[0] == 401, "checkout needs sign-in")

email = f"sepay-{uuid.uuid4().hex[:8]}@example.com"
u = Client(); ok(u.call("POST", "/auth/register", {"email": email, "password": "sepay-pass-123"})[0] == 200, "register buyer")
ok(u.call("POST", "/billing/checkout", {"plan": "free", "planPeriod": "monthly"})[0] == 400, "free plan cannot be bought")
ok(u.call("POST", "/billing/checkout", {"plan": "pro", "planPeriod": "weekly"})[0] == 400, "unknown period refused")

s, r = u.call("POST", "/billing/checkout", {"plan": "pro", "planPeriod": "monthly"})
ok(s == 200, "checkout creates an order")
o = r["order"]; code = o["code"]
ok(o["amountVnd"] == 100000 and o["months"] == 1 and o["status"] == "pending", "order: 100.000đ, 1 month, pending")
ok(code.startswith("PDS") and len(code) == 9, f"payment code {code}")
ok(f"acc={ACC}" in o["qrUrl"] and "bank=MBBank" in o["qrUrl"] and f"des={code}" in o["qrUrl"] and "amount=100000" in o["qrUrl"], "VietQR url carries account, bank, amount, code")
s, r2 = u.call("POST", "/billing/checkout", {"plan": "pro", "planPeriod": "monthly"})
ok(r2["order"]["code"] == code, "re-opening checkout reuses the open order")
other = Client(); other.call("POST", "/auth/register", {"email": f"o-{uuid.uuid4().hex[:8]}@example.com", "password": "other-pass-123"})
ok(other.call("GET", f"/billing/orders/{o['id']}")[0] == 404, "another user cannot read the order")

# --- must not activate ---
t = tx(100000, f"{code} thanh toan")
ok(hook(t, auth="none")[0] == 401, "webhook without credentials → 401")
ok(hook(t, key="wrong-key")[0] == 401, "webhook with wrong Apikey → 401")
ok(hook(t, auth="stale")[0] == 401, "HMAC with stale timestamp → 401")
ok(u.call("GET", f"/billing/orders/{o['id']}")[1]["order"]["status"] == "pending", "order still pending after rejected hooks")
s, b = hook(tx(100000, f"{code} sai tai khoan", acc="999888777"))
ok(s == 200 and b == {"success": True}, "wrong receiving account acknowledged…")
s, b = hook(tx(50000, f"MBVCB.{code.lower()}.thieu tien"))
ok(s == 200 and b == {"success": True}, "underpaid transfer acknowledged…")
s, b = hook(tx(100000, "chuyen tien khong co ma"))
ok(s == 200 and b == {"success": True}, "transfer without code acknowledged…")
ok(hook(tx(100000, f"{code}", kind="out"))[0] == 200, "outgoing transfer acknowledged…")
ok(u.call("GET", f"/billing/orders/{o['id']}")[1]["order"]["status"] == "pending", "…and none of them activated the plan")

# --- correct payment, HMAC, code glued inside bank content ---
paid = tx(100000, f"IBFT {code.lower()}GD 123")
s, b = hook(paid, auth="hmac")
ok(s == 200 and b == {"success": True}, "valid HMAC webhook → {success: true}")
s, r = u.call("GET", f"/billing/orders/{o['id']}")
ok(r["order"]["status"] == "paid" and r["order"]["planExpiresAt"], "order paid, plan expiry returned")
s, q = u.call("GET", "/billing/quota")
ok(q.get("plan") == "pro", "user is now on Pro")
exp1 = r["order"]["planExpiresAt"]
s, b = hook(paid, auth="key")
ok(s == 200 and b == {"success": True}, "SePay retry of the same id → success, no-op")
ok(u.call("GET", f"/billing/orders/{o['id']}")[1]["order"]["planExpiresAt"] == exp1, "retry did not extend twice")
# Other businesses share the bank account: SePay reports their transfers too.
foreign = tx(50000, "DH34433 I2U2UMRW/806185")
ok(hook(foreign)[0] == 200, "transfer of another shop acknowledged")
forgot = tx(100000, "chuyen tien goi pro")
ok(hook(forgot)[0] == 200, "PDFSign price without a code acknowledged")
s, b = hook(tx(100000, f"{code} chuyen lan 2"))
ok(s == 200, "second transfer to a paid order acknowledged (kept for admin)")

# --- yearly order, overpaid, extends from current expiry ---
s, r = u.call("POST", "/billing/checkout", {"plan": "pro", "planPeriod": "yearly"})
oy = r["order"]; ok(oy["amountVnd"] == 1000000 and oy["months"] == 12, "yearly order: 1.000.000đ for 12 months")
ok(hook(tx(1000500, oy["code"], code=oy["code"]))[0] == 200, "yearly paid via SePay code field (overpaid)")
s, r = u.call("GET", f"/billing/orders/{oy['id']}")
ok(r["order"]["status"] == "paid" and r["order"]["planExpiresAt"] > exp1, "yearly extends from the current expiry")

# --- admin side ---
adm = Client()
s, _ = adm.call("POST", "/auth/register", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
if s != 200: s, _ = adm.call("POST", "/auth/login", {"email": os.environ["ADMIN_EMAIL"], "password": "admin-test-pass-12"})
import sys; sys.path.insert(0, os.environ.get("SCRIPTS_DIR", ".")); from verify_email import verify_email
verify_email(adm)
ok(s == 200, f"admin signs in ({s})")
ok(u.call("GET", "/admin/bank-transactions")[0] == 403, "members cannot list bank transactions")
s, r = adm.call("GET", "/admin/bank-transactions")
ok(s == 200, "admin lists transfers needing attention")
mine = [t for t in r["transactions"] if (t["content"] or "").find(code) >= 0 or (t["content"] or "").lower().find(code.lower()) >= 0]
kinds = sorted({t["status"] for t in mine})
ok({"underpaid", "duplicate_order", "wrong_account"} <= set(kinds), f"attention list has {kinds}")
contents = [t["content"] for t in r["transactions"]]
ok("DH34433 I2U2UMRW/806185" not in contents, "another shop's transfer stays out of the admin queue")
ok("chuyen tien goi pro" in contents, "a PDFSign price without a code waits for the admin")
s, al = adm.call("GET", "/admin/bank-transactions?status=all")
ok(any(t["content"] == "DH34433 I2U2UMRW/806185" and t["status"] == "foreign" for t in al["transactions"]), "it is still stored, marked as not PDFSign")
under = next(t for t in mine if t["status"] == "underpaid")
s, r = adm.call("POST", f"/admin/bank-transactions/{under['id']}/resolve", {"action": "assign", "user": email, "plan": "pro", "planPeriod": "monthly", "months": 1, "note": "khách bù sau"})
ok(s == 200 and r["status"] == "resolved", "admin credits the underpaid transfer to the user")
ok(adm.call("POST", f"/admin/bank-transactions/{under['id']}/resolve", {"action": "ignore"})[0] == 400, "a resolved transfer cannot be handled twice")
dup = next(t for t in mine if t["status"] == "duplicate_order")
ok(adm.call("POST", f"/admin/bank-transactions/{dup['id']}/resolve", {"action": "ignore", "note": "đã hoàn tiền"})[1]["status"] == "ignored", "admin ignores the duplicate (refunded)")
s, r = adm.call("GET", "/admin/payments?q=" + email)
methods = [p["method"] for p in r["payments"]]
ok(methods.count("sepay") == 3, "payments list shows the 3 SePay payments")
s, ov = adm.call("GET", "/admin/overview")
ok(ov["integrations"]["sepay"] is True and "bankAttention" in ov, "overview reports SePay on + attention count")
s, au = adm.call("GET", "/admin/audit")
acts = [a["action"] for a in au["entries"]]
ok("payment.auto" in acts and "bank_tx.assign" in acts, "audit log has automatic + manual entries")
print("ALL SEPAY TESTS PASSED")
PY
