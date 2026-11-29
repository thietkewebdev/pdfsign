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

## Signing requests (yêu cầu ký)

Senders invite signers by email (`/yeu-cau-ky`); each signer opens `/ky/{link}`.
Token signers sign through the PDFSign desktop app; electronic signers confirm an email OTP
and draw their signature, which the server seals with the **platform e-signature key**:

- Default: a self-signed RSA key "PDFSign E-Signature" is generated on first use in
  `STORAGE_DIR/keys/esign.key.pem` + `esign.cert.pem` (key file mode 600). **Back up this folder**
  together with `documents/`; losing it only affects future signatures, not existing PDFs.
- Optional: `ESIGN_KEY_FILE` / `ESIGN_CERT_FILE` (PEM, PKCS#8 key) to use an organisation
  certificate issued by a CA, so Adobe shows the seal as trusted.
- Needs DigiMail (invites, OTP, reminders). Reminders every 48 h (max 3) and expiry run hourly.
- Plans: Pro uses one monthly file per request; Free can send 1 request a month.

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
