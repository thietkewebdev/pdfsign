import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { BrandLockup } from "../components/Brand";
import Icon from "../components/Icon";
import { ENV_STATUS, EnvStatus, METHOD_LABEL, Signer, SIGNER_STATUS, vnDateTime } from "../envelopes";
import "../envelopes.css";

type Audit = {
  envelope: {
    id: string;
    title: string;
    status: EnvStatus;
    documentTitle?: string | null;
    createdAt: string;
    completedAt?: string | null;
    expiresAt: string;
    originalSha256?: string | null;
    finalSha256?: string | null;
    sender: { name: string; email: string };
    docTypeLabel?: string;
    docNumber?: string | null;
    counterparty?: string | null;
    verifyCode?: string | null;
    verifyUrl?: string | null;
  };
  documents?: { position: number; title?: string | null; stamped?: boolean; originalSha256?: string | null; finalSha256?: string | null }[];
  cc?: { name: string; email: string }[];
  signers: (Signer & { ip?: string | null; userAgent?: string | null; otpVerifiedAt?: string | null })[];
  events: { id: number; signer?: string | null; event: string; detail?: Record<string, unknown> | null; ip?: string | null; at: string }[];
};

const EVENT: Record<string, string> = {
  created: "Gửi văn bản ký",
  invited: "Gửi email mời ký",
  reminded: "Gửi email nhắc ký",
  viewed: "Mở tài liệu",
  otp_sent: "Gửi mã xác thực email",
  otp_verified: "Xác thực email thành công",
  otp_failed: "Nhập sai mã xác thực",
  job_started: "Mở app PDFSign để ký bằng USB Token",
  signed: "Ký văn bản",
  signer_changed: "Người gửi đổi người ký",
  signed_file: "Ký một file bằng USB Token",
  cert_rejected: "Từ chối chữ ký: chứng thư không đúng MST",
  expiry_notice: "Nhắc hợp đồng sắp hết hạn",
  declined: "Từ chối ký",
  completed: "Hoàn tất, đủ chữ ký",
  cancelled: "Người gửi hủy văn bản",
  expired: "Hết hạn ký",
};

function browser(ua?: string | null): string {
  if (!ua) return "";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [br, os].filter(Boolean).join(" trên ") || ua.slice(0, 60);
}

/** Printable audit trail of a signed document ("chứng từ ký"). */
export default function AuditPage({ owner }: { owner: boolean }) {
  const { id = "", token = "" } = useParams();
  const [a, setA] = useState<Audit | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api<Audit>(owner ? `/envelopes/${id}/audit` : `/sign/${token}/audit`)
      .then(setA)
      .catch((e) => setError(e.message));
  }, [owner, id, token]);

  if (error) return <div className="error">{error}</div>;
  if (!a) return <div className="skeleton" style={{ height: 400, maxWidth: 860, margin: "24px auto" }} />;
  const e = a.envelope;
  const back = owner ? `/van-ban-ky/${e.id}` : `/ky/${token}`;
  const docs = a.documents ?? [];

  return (
    <div className="audit">
      <div className="audit-tools no-print">
        <Link to={back}>← Quay lại</Link>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => window.print()}>
          <Icon name="download" size={14} /> In hoặc lưu PDF
        </button>
      </div>
      <article className="audit-doc">
        <header className="audit-head">
          <BrandLockup />
          <div>
            <h1>Chứng từ ký</h1>
            <p>
              {e.docNumber ? `${e.docTypeLabel} số ${e.docNumber}. ` : ""}
              {e.verifyCode ? `Mã xác minh ${e.verifyCode}` : `Mã ${e.id}`}
            </p>
          </div>
        </header>

        <section>
          <h2>Văn bản</h2>
          <table className="audit-kv">
            <tbody>
              <tr>
                <th>Tên</th>
                <td>{e.title}</td>
              </tr>
              {e.counterparty && (
                <tr>
                  <th>Đối tác</th>
                  <td>{e.counterparty}</td>
                </tr>
              )}
              <tr>
                <th>Người gửi</th>
                <td>
                  {e.sender.name}
                  {e.sender.email && e.sender.email !== e.sender.name ? ` (${e.sender.email})` : ""}
                </td>
              </tr>
              <tr>
                <th>Trạng thái</th>
                <td>{ENV_STATUS[e.status].label}</td>
              </tr>
              <tr>
                <th>Tạo lúc</th>
                <td>{vnDateTime(e.createdAt)}</td>
              </tr>
              {e.completedAt && (
                <tr>
                  <th>Hoàn tất lúc</th>
                  <td>{vnDateTime(e.completedAt)}</td>
                </tr>
              )}
              {e.verifyUrl && (
                <tr>
                  <th>Trang xác minh</th>
                  <td>{e.verifyUrl}</td>
                </tr>
              )}
              {(docs.length ? docs : [{ position: 0, title: null, originalSha256: e.originalSha256, finalSha256: e.finalSha256 }]).map((d) => (
                <tr key={d.position}>
                  <th>{docs.length > 1 ? `File ${d.position + 1}: ${d.title}` : "SHA-256"}</th>
                  <td className="audit-hash">
                    Bản gửi đi: {d.originalSha256 || "—"}
                    {d.finalSha256 && (
                      <>
                        <br />
                        Bản đã ký: {d.finalSha256}
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!!a.cc?.length && (
                <tr>
                  <th>Nhận bản sao</th>
                  <td>{a.cc.map((c) => (c.name && c.name !== c.email ? `${c.name} (${c.email})` : c.email)).join(", ")}</td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <section>
          <h2>Người ký</h2>
          {a.signers.map((s) => (
            <div key={s.id} className="audit-signer">
              <h3>
                {s.order}. {s.name} <span>{SIGNER_STATUS[s.status]}</span>
              </h3>
              <table className="audit-kv">
                <tbody>
                  <tr>
                    <th>Email</th>
                    <td>{s.email}</td>
                  </tr>
                  {s.party && (
                    <tr>
                      <th>Ký cho</th>
                      <td>{s.party}</td>
                    </tr>
                  )}
                  {(s.org || s.jobTitle) && (
                    <tr>
                      <th>Đại diện</th>
                      <td>
                        {[s.jobTitle, s.org].filter(Boolean).join(", ")}
                        {s.taxCode ? `, MST ${s.taxCode}` : ""}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <th>Cách ký</th>
                    <td>{METHOD_LABEL[s.method]}</td>
                  </tr>
                  {s.method === "electronic" && s.otpVerifiedAt && (
                    <tr>
                      <th>Xác thực email</th>
                      <td>Mã OTP gửi tới {s.email}, xác thực lúc {vnDateTime(s.otpVerifiedAt)}</td>
                    </tr>
                  )}
                  {s.cert && (s.cert.cn || s.cert.org) && (
                    <tr>
                      <th>Chứng thư số</th>
                      <td>
                        {[s.cert.cn, s.cert.org].filter(Boolean).join(", ")}
                        {s.cert.issuer ? `. Cấp bởi ${s.cert.issuer}` : ""}
                        {s.cert.serial ? `. Số hiệu ${s.cert.serial}` : ""}
                      </td>
                    </tr>
                  )}
                  {s.signedAt && (
                    <tr>
                      <th>Ký lúc</th>
                      <td>{vnDateTime(s.signedAt)}</td>
                    </tr>
                  )}
                  {s.declinedAt && (
                    <tr>
                      <th>Từ chối lúc</th>
                      <td>
                        {vnDateTime(s.declinedAt)}
                        {s.declineReason ? `. Lý do: ${s.declineReason}` : ""}
                      </td>
                    </tr>
                  )}
                  {(s.ip || s.userAgent) && (
                    <tr>
                      <th>Thiết bị</th>
                      <td>
                        {s.ip ? `IP ${s.ip}` : ""}
                        {s.ip && s.userAgent ? ", " : ""}
                        {browser(s.userAgent)}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ))}
        </section>

        <section>
          <h2>Nhật ký</h2>
          <table className="audit-log">
            <thead>
              <tr>
                <th>Thời gian</th>
                <th>Sự kiện</th>
                <th>Người</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {a.events.map((ev) => (
                <tr key={ev.id}>
                  <td>{vnDateTime(ev.at)}</td>
                  <td>
                    {EVENT[ev.event] || ev.event}
                    {ev.event === "signed" && ev.detail?.method ? (ev.detail.method === "digital" ? " (USB Token)" : " (điện tử)") : ""}
                    {ev.event === "signed_file" && typeof ev.detail?.file === "number" ? ` ${ev.detail.file + 1}` : ""}
                    {ev.event === "signer_changed" && ev.detail?.to ? `: ${ev.detail.from} → ${ev.detail.to}` : ""}
                  </td>
                  <td>{ev.signer || (ev.event === "created" || ev.event === "cancelled" ? e.sender.name : "Hệ thống")}</td>
                  <td>{ev.ip || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <footer className="audit-foot">
          Chứng từ do PDFSign (pdfsign.vn) lập từ nhật ký hệ thống. Chữ ký điện tử được gắn vào văn bản bằng chữ ký số của nền tảng PDFSign kèm email đã xác thực và dấu thời gian; chữ ký bằng USB Token do chứng thư số của người ký tạo. Kiểm tra văn bản tại trang xác minh ở trên hoặc kiểm tra chữ ký tại pdfsign.vn/verify.
        </footer>
      </article>
    </div>
  );
}
