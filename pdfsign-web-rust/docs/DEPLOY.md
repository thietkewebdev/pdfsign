# Deploy PDFSign Web on Linux

Single release binary (`pdfsign-web`) serves the API and the built React SPA. SQL migrations run automatically on start.

## Target

- **glibc 2.34+ x86_64** (AlmaLinux / CloudLinux / RHEL 9): `cargo build --release`
- Optional **musl static** build (if you prefer a portable binary):

```bash
rustup target add x86_64-unknown-linux-musl
# needs musl-gcc on the build host
cargo build -p pdfsign-web --release --target x86_64-unknown-linux-musl
```

## Build on the server (or CI)

```bash
# From repo root
cd pdfsign-web-rust/web
npm ci
npm run build

cd ..
cargo build -p pdfsign-web --release
```

Artifacts:

| Path | Role |
|---|---|
| `target/release/pdfsign-web` | Server binary |
| `web/dist/` | SPA static files (`WEB_DIST`) |
| `migrations/` | Auto-applied on start |

Suggested install layout:

```text
/opt/pdfsign/
  bin/pdfsign-web
  web/dist/…
  migrations/…
  storage/
/etc/pdfsign/pdfsign-web.env
```

```bash
sudo mkdir -p /opt/pdfsign/{bin,web,migrations,storage}
sudo cp target/release/pdfsign-web /opt/pdfsign/bin/
sudo cp -a web/dist /opt/pdfsign/web/
sudo cp -a migrations /opt/pdfsign/
sudo cp deploy/pdfsign-web.env.example /etc/pdfsign/pdfsign-web.env
# edit secrets, then:
sudo cp deploy/pdfsign-web.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pdfsign-web
```

Put nginx/caddy in front for TLS; proxy to `LISTEN` (default `127.0.0.1:8080`).

## Environment

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres |
| `PUBLIC_BASE_URL` | yes (prod) | Public site/API base (also accepts `APP_URL`) |
| `JWT_SECRET` | yes (prod) | HS256 for launch/access JWTs (also `HMAC_SECRET`) |
| `STORAGE_DIR` | yes | Local PDF blob root |
| `DOWNLOADS_DIR` | no | Public installer/static files at `/downloads/*` (default `./downloads`) |
| `WEB_DIST` | yes | Path to `index.html` + `assets/` |
| `FILE_RETENTION_HOURS` | no | Default `48` — Free/guest PDFs are deleted after this; Pro PDFs are kept |
| `FREE_MONTHLY_FILES` | no | Default `5` signed files per month on Free (`REGISTERED_TRIAL_FILES` still accepted) |
| `FILE_GRACE_DAYS` | no | Default `30` — days kept PDFs survive after Pro ends (emails at expiry and 7 days before deletion) |
| `ADMIN_TOKEN` | recommended | Bearer / `X-Admin-Token` for plan admin API |
| `COOKIE_SECURE` | prod | `1` behind HTTPS |
| `LISTEN` | no | Default `0.0.0.0:8080` |

## Admin: set user plan

```bash
curl -X POST -H "X-Admin-Token: $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"plan":"business","planPeriod":"yearly"}' \
  https://pdfsign.example.com/api/v1/admin/users/user@email/plan
```

Plans: `free` | `personal` | `business` | `unlimited`.

Or open `/admin` when logged in as a user with `role=ADMIN`.

## Signed documents (văn bản ký, Sổ văn bản)

Senders send contracts, appendices, quotes and minutes for signing (`/van-ban-ky`, old
`/yeu-cau-ky` links redirect); each signer opens `/ky/{link}`; anyone with the code opens the
public verification page `/xm/{CODE}`.

- Each document gets a type, an automatic number per type and year (`HĐ-2026-0001`,
  `BBNT-2026-0001`…) or a manual one, and an 8-character verification code. Unless the sender
  turns it off, every page gets a small footer (number, code, link, page) and the last page a QR
  code **before** anyone signs (files that already carry a signature are left untouched).
- One document can hold up to 10 PDFs. An electronic signer verifies the OTP once and signs all
  their files; a token signer signs file by file in the desktop app.
- A signer can be declared as acting for an organisation (name, tax code, title). For token
  signers with a tax code, the server refuses (422 `CERT_TAX_MISMATCH`) a signature whose
  certificate does not contain that tax code; nothing is stored and the signer can retry with
  the right token.
- Electronic signatures are sealed with the **platform e-signature key** and timestamped:
  - Default key: self-signed RSA "PDFSign E-Signature", generated on first use in
    `STORAGE_DIR/keys/esign.key.pem` + `esign.cert.pem` (mode 600). **Back up this folder**
    together with `documents/` and `branding/`.
  - Optional `ESIGN_KEY_FILE` / `ESIGN_CERT_FILE` (PEM, PKCS#8 key): an organisation certificate
    issued by a CA, so Adobe shows the seal as trusted.
  - Timestamp authority: `TSA_URL` if set, else `http://timestamp.digicert.com`. When the
    document is complete every file also gets a document timestamp. If the TSA cannot be
    reached, signing still works without a timestamp. `ESIGN_TIMESTAMP=0` turns this off.
- Copy recipients (CC) get the finished files by email. Contracts with an expiry date get
  reminders to the sender 30 and 7 days before (hourly job).
- Pro: company logo shown on the signing and verification pages (`branding/` in storage).
- Plans: each file counts as one monthly file; Free can send 1 document a month and finished
  files stay 30 days; Pro keeps them.
- Needs DigiMail (invites, OTP, reminders, CC). Signer reminders every 48 h (max 3).

## Automatic payment (SePay)

Users pay by VietQR bank transfer; SePay notifies the server and the plan turns on by itself.

1. On my.sepay.vn, link the receiving bank account (e.g. MB Bank).
2. Webhooks → Add: URL `https://pdfsign.vn/api/v1/billing/sepay/webhook`, event "Có tiền vào" (incoming),
   authentication **API Key** (or HMAC). Copy the key/secret.
3. Set on the server (see `deploy/pdfsign-web.env.example`): `SEPAY_WEBHOOK_KEY` (and/or `SEPAY_HMAC_SECRET`),
   `SEPAY_BANK_ACCOUNT`, `SEPAY_BANK_CODE` (short name from qr.sepay.vn/banks.json), `SEPAY_ACCOUNT_NAME`. Restart.
4. Optional: in SePay "Cấu trúc mã thanh toán", set prefix `PDS` so SePay fills its `code` field too
   (the server also finds the code in the transfer content without it).
5. Check: admin → Tổng quan → Kết nối shows "Thanh toán VietQR (SePay): Tự động kích hoạt".
   Use SePay's "Gửi thử webhook" / test mode to send a transfer; it should appear as processed.

How it works: checkout creates an order with a code like `PDS7K3QXA` (valid 24 h; a later transfer with the
code is still honoured). The webhook stores every transfer (deduplicated on SePay's id), checks the receiving
account, finds the code and the amount, records the payment (method `sepay`), extends the plan (from the current
expiry if the same plan is running) and emails a receipt — in one DB transaction. Transfers without a code,
short payments, a second payment to a paid order or the wrong account are kept in
admin → Thanh toán → "Giao dịch ngân hàng cần xử lý" to assign to a user or ignore.

Reconciliation: compare that list and the payments list with the bank statement / SePay transaction list
weekly. If the server was down, SePay retries failed webhooks; any transfer still missing can be recorded
from admin → Thanh toán → "Ghi nhận thanh toán".

## Health

`GET /api/v1/health` → `{ "ok": true, "protocol": 1, ... }`

## Backup and monitoring

- **Backup**: `deploy/backup.sh` writes a verified `pg_dump` and copies `documents/`,
  `templates/`, `keys/`, `branding/` into `BACKUP_DIR` (keep it on another disk or a remote
  mount). Run it nightly from cron; the header of the script has the line. `KEEP_DAYS`
  (default 14) database dumps are kept; files are never deleted from the backup.
- **Uptime check**: point a monitor (UptimeRobot, Better Stack…) at
  `https://pdfsign.vn/api/v1/health/ready`. It answers 200 only when the database responds
  and the storage directory is writable, 503 otherwise.
- `RATE_LIMIT_PER_MINUTE` (default 300): requests per client IP per minute.
- Migration 013 (two-step sign-in, drafts, notifications, API keys, webhooks) runs by itself at startup.
- `WEBHOOK_ALLOW_PRIVATE`: leave unset in production. Tests set it to `1` so webhooks may reach 127.0.0.1; without it only public `https://` addresses are accepted. API reference: `docs/API.md`.
- `COOKIE_SECURE=1` must be set in production (Secure cookies and the HSTS header).
