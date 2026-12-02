#!/usr/bin/env bash
# Signature templates end to end: create template + seal + handwritten signature → preview →
# job with 2 signature boxes + initials on page 1 → pdfsign web-sign (SoftHSM) → the signed PDF
# has 2 signatures, the initials widget, and the template's images.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SIGNER="$ROOT/pdfsign-signer-rust"
APP_URL="${APP_URL:-http://127.0.0.1:8080}"
COOKIE_JAR="$(mktemp)"
WORKDIR="$(mktemp -d)"
TOKDIR="$(mktemp -d)"
cleanup() { rm -f "$COOKIE_JAR"; rm -rf "$WORKDIR" "$TOKDIR"; }
trap cleanup EXIT

BIN="${PDFSIGN_BIN:-$SIGNER/target/debug/pdfsign}"
[[ -x "$BIN" ]] || (cd "$SIGNER" && cargo build -p pdfsign-cli)

MODULE="${SOFTHSM2_MODULE:-}"
for cand in /usr/lib/softhsm/libsofthsm2.so /usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so; do
  [[ -z "$MODULE" && -f "$cand" ]] && MODULE="$cand"
done
[[ -n "$MODULE" ]] || { echo "SoftHSM2 module not found"; exit 1; }

PKI="$SIGNER/tests/fixtures/pki-ltv"
SAMPLE="$SIGNER/tests/fixtures/sample.pdf" # 2 pages

export SOFTHSM2_CONF="$TOKDIR/softhsm2.conf"
printf 'directories.tokendir = %s\nobjectstore.backend = file\nlog.level = ERROR\n' "$TOKDIR" > "$SOFTHSM2_CONF"
PIN=123456
LABEL="PDFSIGN-TPL-E2E"
softhsm2-util --init-token --free --label "$LABEL" --pin "$PIN" --so-pin 12345678 >/dev/null
softhsm2-util --import "$PKI/signer.key.pem" --token "$LABEL" --label "tpl-e2e" --id 01 --pin "$PIN" >/dev/null
pkcs11-tool --module "$MODULE" --token-label "$LABEL" --login --pin "$PIN" \
  --write-object "$PKI/signer.cert.der" --type cert --id 01 --label "tpl-e2e" >/dev/null

api() { curl -fsS -c "$COOKIE_JAR" -b "$COOKIE_JAR" "$@"; }
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

# Small solid PNGs for the seal and the handwritten signature.
python3 - "$WORKDIR" <<'PY'
import sys, zlib, struct
def png(path, rgb):
    w = h = 24
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    def chunk(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                           + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
png(sys.argv[1] + "/seal.png", (220, 38, 38))
png(sys.argv[1] + "/sig.png", (30, 64, 175))
PY

EMAIL="tpl-$(date +%s)@pdfsign.local"
api -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"e2e-pass-12\",\"name\":\"E2E\"}" \
  "$APP_URL/api/v1/auth/register" >/dev/null

echo "== template CRUD =="
TPL=$(api -H 'Content-Type: application/json' -d '{
  "name":"Mẫu có dấu",
  "config":{"layout":"imageLeft","lines":["Ký bởi: {name}","Thời gian: {date}"],
            "accentColor":"#1d4ed8","textColor":"#111827","dateFormat":"%Q-bad","showBorder":true}
}' "$APP_URL/api/v1/templates")
TPL_ID=$(json 'd["id"]' <<<"$TPL")
# Invalid date format is replaced server side (it would crash chrono in the signer).
[[ "$(json 'd["config"]["dateFormat"]' <<<"$TPL")" == "%d/%m/%Y %H:%M:%S" ]]
[[ "$(json 'd["isDefault"]' <<<"$TPL")" == "True" ]]
api -X PUT -F "file=@$WORKDIR/seal.png;type=image/png" "$APP_URL/api/v1/templates/$TPL_ID/image/seal" >/dev/null
TPL=$(api -X PUT -F "file=@$WORKDIR/sig.png;type=image/png" "$APP_URL/api/v1/templates/$TPL_ID/image/signature")
[[ "$(json 'd["hasSeal"] and d["hasSignature"]' <<<"$TPL")" == "True" ]]
# Non-image upload refused.
code=$(curl -s -o /dev/null -w '%{http_code}' -c "$COOKIE_JAR" -b "$COOKIE_JAR" -X PUT \
  -F "file=@$SAMPLE;type=image/png" "$APP_URL/api/v1/templates/$TPL_ID/image/seal")
[[ "$code" == "400" ]] || { echo "expected 400 for non-image, got $code"; exit 1; }
# Images are private: storage keys are never exposed and need a signed URL.
api "$APP_URL/api/v1/templates/$TPL_ID/image/seal" -o "$WORKDIR/seal-back.png"
cmp -s "$WORKDIR/seal.png" "$WORKDIR/seal-back.png"
code=$(curl -s -o /dev/null -w '%{http_code}' "$APP_URL/api/v1/templates/$TPL_ID/image/seal")
[[ "$code" == "401" ]] || { echo "expected 401 for anonymous image, got $code"; exit 1; }

echo "== preview =="
api -H 'Content-Type: application/json' -d "{\"templateId\":\"$TPL_ID\",\"width\":240,\"height\":80}" \
  "$APP_URL/api/v1/templates/preview" -o "$WORKDIR/preview.pdf"
head -c 5 "$WORKDIR/preview.pdf" | grep -q '%PDF-'
api -H 'Content-Type: application/json' -d "{\"templateId\":\"$TPL_ID\",\"initials\":true,\"width\":90,\"height\":30}" \
  "$APP_URL/api/v1/templates/preview" -o "$WORKDIR/preview-initials.pdf"
head -c 5 "$WORKDIR/preview-initials.pdf" | grep -q '%PDF-'

echo "== job with 2 boxes + initials =="
DOC_ID=$(api -F "file=@${SAMPLE};type=application/pdf" -F "title=tpl.pdf" "$APP_URL/api/v1/documents" | json 'd["documentId"]')
JOB=$(api -H 'Content-Type: application/json' -d "{
  \"documentId\":\"$DOC_ID\",\"templateId\":\"$TPL_ID\",
  \"signatures\":[{\"page\":2,\"rectPct\":{\"x\":0.55,\"y\":0.06,\"w\":0.4,\"h\":0.1}},
                  {\"page\":2,\"rectPct\":{\"x\":0.05,\"y\":0.06,\"w\":0.4,\"h\":0.1}}],
  \"initials\":[{\"page\":1,\"rectPct\":{\"x\":0.8,\"y\":0.03,\"w\":0.15,\"h\":0.05}}]
}" "$APP_URL/api/v1/jobs")
JOB_ID=$(json 'd["jobId"]' <<<"$JOB")
DEEP=$(json 'd["deepLink"]' <<<"$JOB")
echo "$PIN" | "$BIN" web-sign --deep-link "$DEEP" --module "$MODULE" --pin-stdin --level B-B

STATUS=$(api "$APP_URL/api/v1/jobs/$JOB_ID/status")
[[ "$(json 'd["status"]' <<<"$STATUS")" == "COMPLETED" ]]
api "$(json 'd["signedDownloadUrl"]' <<<"$STATUS")" -o "$WORKDIR/signed.pdf"

echo "== signed PDF checks =="
"$BIN" verify "$WORKDIR/signed.pdf" || true
python3 - "$WORKDIR/signed.pdf" <<'PY'
import re, sys, zlib
d = open(sys.argv[1], "rb").read()
sigs = len(re.findall(rb"/Type\s*/Sig\b", d))
assert sigs == 2, f"expected 2 signatures, got {sigs}"
assert re.search(rb"/Kids\s*\[", d), "initials widget (field /Kids) missing"
assert len(re.findall(rb"/Subtype\s*/Image", d)) >= 2, "template images not embedded"
print(f"signatures={sigs} initials=ok images=ok")
PY
echo "E2E WEB TEMPLATE OK"
