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
  };
  signers: (Signer & { ip?: string | null; userAgent?: string | null; otpVerifiedAt?: string | null })[];
  events: { id: number; signer?: string | null; event: string; detail?: Record<string, unknown> | null; ip?: string | null; at: string }[];
};

const EVENT: Record<string, string> = {
  created: "Tạo yêu cầu ký",
  invited: "Gửi email mời ký",
  reminded: "Gửi email nhắc ký",
  viewed: "Mở tài liệu",
  otp_sent: "Gửi mã xác thực email",
  otp_verified: "Xác thực email thành công",
  otp_failed: "Nhập sai mã xác thực",
  job_started: "Mở app PDFSign để ký bằng USB Token",
  signed: "Ký tài liệu",
  declined: "Từ chối ký",
  completed: "Hoàn tất, đủ chữ ký",
  cancelled: "Người gửi hủy yêu cầu",
  expired: "Hết hạn ký",
};

function browser(ua?: string | null): string {
  if (!ua) return "";
  const os = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [br, os].filter(Boolean).join(" trên ") || ua.slice(0, 60);
}

/** Printable audit trail of a signing request ("chứng từ ký"). */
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
  const back = owner ? `/yeu-cau-ky/${e.id}` : `/ky/${token}`;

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
            <p>Mã yêu cầu {e.id}</p>
          </div>
        </header>

        <section>
          <h2>Tài liệu</h2>
          <table className="audit-kv">
            <tbody>
              <tr>
                <th>Tên</th>
                <td>{e.title}</td>
              </tr>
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
              <tr>
                <th>SHA-256 bản gửi đi</th>
                <td className="audit-hash">{e.originalSha256 || "—"}</td>
              </tr>
              {e.finalSha256 && (
                <tr>
                  <th>SHA-256 bản đã ký</th>
                  <td className="audit-hash">{e.finalSha256}</td>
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
                  </td>
                  <td>{ev.signer || (ev.event === "created" || ev.event === "cancelled" ? e.sender.name : "Hệ thống")}</td>
                  <td>{ev.ip || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <footer className="audit-foot">
          Chứng từ do PDFSign (pdfsign.vn) lập từ nhật ký hệ thống. Chữ ký điện tử được gắn vào tài liệu bằng chữ ký số của nền tảng PDFSign kèm email đã xác thực; chữ ký bằng USB Token do chứng thư số của người ký tạo. Kiểm tra tính toàn vẹn của file tại pdfsign.vn/verify.
        </footer>
      </article>
    </div>
  );
}
