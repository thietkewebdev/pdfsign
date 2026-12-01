import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useToast } from "../toast";

type Key = { id: string; name: string; prefix: string; lastUsedAt?: string | null; createdAt: string };
type Delivery = { event: string; status?: number | null; error?: string | null; attempts: number; at: string };
type Info = { pro: boolean; baseUrl: string; keys: Key[]; webhook: { url?: string | null; secret?: string | null }; deliveries: Delivery[] };

const when = (s?: string | null) => (s ? new Date(s).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "");

/** Settings: API keys and the webhook that tells the customer's own software what happened. */
export default function ApiCard() {
  const toast = useToast();
  const [info, setInfo] = useState<Info | null>(null);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = () =>
    api<Info>("/account/api")
      .then((r) => {
        setInfo(r);
        setUrl(r.webhook.url || "");
      })
      .catch(() => undefined);
  useEffect(() => void load(), []);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setError("");
    try {
      const msg = await fn();
      if (msg) toast.push(msg, "ok");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không thực hiện được");
    } finally {
      setBusy(false);
    }
  }
  const copy = (text: string, msg: string) => void navigator.clipboard.writeText(text).then(() => toast.push(msg, "ok"));

  if (!info) return null;
  return (
    <section className="card card-pad bill-sec bill-api" aria-labelledby="bill-api">
      <p className="bill-eyebrow" id="bill-api">
        Kết nối phần mềm (API)
      </p>
      {!info.pro ? (
        <p className="bill-api-lead">
          Gói Pro cho phép phần mềm kế toán, ERP hoặc website của bạn tự gửi văn bản đi ký và nhận kết quả ngay khi có người ký.{" "}
          <Link to="/settings#bill-upgrade" className="linkish">
            Xem gói Pro
          </Link>
        </p>
      ) : (
        <>
          <p className="bill-api-lead">
            Dùng khóa API để phần mềm của bạn gửi văn bản đi ký và tải bản đã ký. Địa chỉ gọi: <code>{info.baseUrl}</code>.{" "}
          </p>

          <details className="bill-api-log bill-api-ex">
            <summary>Ví dụ gọi API và kiểm tra webhook</summary>
            <pre>{`# Tải file PDF lên
curl -H "Authorization: Bearer pds_..." -F "title=Hop dong.pdf" -F "file=@hopdong.pdf" ${info.baseUrl}/documents

# Gửi đi ký (publicId lấy từ bước trên)
curl -H "Authorization: Bearer pds_..." -H "Content-Type: application/json" ${info.baseUrl}/envelopes -d '{
  "documentId": "PUBLIC_ID", "docType": "hop_dong", "signingMode": "parallel",
  "signers": [{ "name": "Nguyễn Văn A", "email": "a@congty.vn", "method": "electronic", "party": "Bên A",
    "boxes": [{ "doc": 0, "page": "LAST", "rectPct": { "x": 0.1, "y": 0.08, "w": 0.3, "h": 0.09 } }] }] }'

# Xem trạng thái, tải bản đã ký
curl -H "Authorization: Bearer pds_..." ${info.baseUrl}/envelopes/ID
curl -H "Authorization: Bearer pds_..." -o da-ky.pdf "${info.baseUrl}/envelopes/ID/file?download=1"

# Webhook: PDFSign gửi POST JSON { id, event, createdAt, data } kèm 2 header
#   X-PDFSign-Timestamp: <ts>
#   X-PDFSign-Signature: sha256=HMAC_SHA256(khóa ký, "<ts>.<nội dung>")
# Sự kiện: document.signed, document.completed, document.declined, document.expired, document.cancelled`}</pre>
          </details>

          <h3 className="bill-api-h">Khóa API</h3>
          {info.keys.length > 0 && (
            <ul className="bill-api-keys">
              {info.keys.map((k) => (
                <li key={k.id}>
                  <div>
                    <strong>{k.name}</strong> <code>{k.prefix}…</code>
                    <span className="tiny">
                      Tạo {when(k.createdAt)}
                      {k.lastUsedAt ? `, dùng gần nhất ${when(k.lastUsedAt)}` : ", chưa dùng"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="linkish doc-del"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Thu hồi khóa “${k.name}”? Phần mềm đang dùng khóa này sẽ ngừng kết nối ngay.`))
                        void run(async () => {
                          await api(`/account/api-keys/${k.id}`, { method: "DELETE" });
                          return "Đã thu hồi khóa";
                        });
                    }}
                  >
                    Thu hồi
                  </button>
                </li>
              ))}
            </ul>
          )}
          {fresh && (
            <div className="bill-api-fresh" role="status">
              <p>
                <b>Chép khóa này ngay.</b> PDFSign chỉ hiện khóa một lần.
              </p>
              <code>{fresh}</code>
              <div className="bill-sec-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(fresh, "Đã chép khóa API")}>
                  Chép khóa
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setFresh(null)}>
                  Tôi đã lưu
                </button>
              </div>
            </div>
          )}
          {info.keys.length < 5 && (
            <form
              className="bill-api-row"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const r = await api<{ key: string }>("/account/api-keys", { method: "POST", body: JSON.stringify({ name: name.trim() }) });
                  setFresh(r.key);
                  setName("");
                });
              }}
            >
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên khóa, ví dụ: Phần mềm kế toán" aria-label="Tên khóa API" maxLength={60} required />
              <button type="submit" className="btn btn-ghost" disabled={busy || !name.trim()}>
                Tạo khóa
              </button>
            </form>
          )}

          <h3 className="bill-api-h">Webhook</h3>
          <p className="tiny">PDFSign gọi địa chỉ này mỗi khi có người ký, từ chối, văn bản hoàn tất, hết hạn hoặc bị hủy.</p>
          <form
            className="bill-api-row"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await api("/account/webhook", { method: "POST", body: JSON.stringify({ url: url.trim() }) });
                return url.trim() ? "Đã lưu webhook" : "Đã tắt webhook";
              });
            }}
          >
            <input className="input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://phanmem.congty.vn/pdfsign-webhook" aria-label="Địa chỉ webhook" />
            <button type="submit" className="btn btn-ghost" disabled={busy || url.trim() === (info.webhook.url || "")}>
              Lưu
            </button>
          </form>
          {info.webhook.url && (
            <div className="bill-api-hook">
              <span className="tiny">
                Khóa ký: <code>{showSecret ? info.webhook.secret : "whsec_••••••••"}</code>
              </span>
              <button type="button" className="linkish tiny" onClick={() => setShowSecret((v) => !v)}>
                {showSecret ? "Ẩn" : "Hiện"}
              </button>
              <button type="button" className="linkish tiny" onClick={() => copy(info.webhook.secret || "", "Đã chép khóa ký")}>
                Chép
              </button>
              <button
                type="button"
                className="linkish tiny"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await api<{ ok: boolean; status?: number; error?: string }>("/account/webhook/test", { method: "POST" });
                    if (!r.ok) throw new Error(`Gửi thử không thành công: ${r.error || `máy chủ của bạn trả về ${r.status}`}`);
                    return "Đã gửi thử, máy chủ của bạn trả về " + r.status;
                  })
                }
              >
                Gửi thử
              </button>
            </div>
          )}
          {info.deliveries.length > 0 && (
            <details className="bill-api-log">
              <summary>10 lần gửi gần nhất</summary>
              <ul>
                {info.deliveries.map((d, i) => (
                  <li key={i}>
                    <span className={`badge ${d.status && d.status < 300 ? "badge-ok" : "badge-warn"}`}>{d.status || "Lỗi"}</span>
                    <code>{d.event}</code>
                    <span className="tiny">
                      {when(d.at)}
                      {d.attempts > 1 ? `, thử ${d.attempts} lần` : ""}
                      {d.error ? `, ${d.error}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {error && (
        <p className="env-err" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
