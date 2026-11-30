import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api";
import { BrandLockup } from "../../components/Brand";
import Icon from "../../components/Icon";
import { ENV_STATUS, EnvStatus, METHOD_LABEL, SignMethod, vnDate, vnDateTime } from "../../envelopes";
import "../../envelopes.css";

type Info = {
  code: string;
  title: string;
  docTypeLabel: string;
  docNumber?: string | null;
  status: EnvStatus;
  createdAt: string;
  completedAt?: string | null;
  effectiveDate?: string | null;
  expiryDate?: string | null;
  sender: { name: string; logoUrl?: string | null };
  documents: { position: number; title?: string | null; originalSha256?: string | null; finalSha256?: string | null }[];
  signers: { order: number; name: string; party?: string | null; org?: string | null; taxCode?: string | null; method: SignMethod; status: string; signedAt?: string | null; email: string }[];
  parent?: { docNumber?: string | null; title: string; docTypeLabel: string } | null;
  related: { docNumber?: string | null; title: string; docTypeLabel: string; status: EnvStatus }[];
};

type Check = { result: "final" | "original" | "intermediate" | "none"; file?: string | null; sha256: string };

const RESULT: Record<Check["result"], { tone: string; title: string; body: string }> = {
  final: { tone: "ok", title: "Đúng là bản đã ký", body: "File của bạn trùng khớp từng byte với bản cuối cùng có đủ chữ ký trên PDFSign." },
  original: { tone: "warn", title: "Đây là bản trước khi ký", body: "File trùng với bản gửi đi ký, chưa có chữ ký nào. Hãy xin bản đã ký đầy đủ." },
  intermediate: { tone: "warn", title: "Đây là bản chưa đủ chữ ký", body: "File thuộc văn bản này nhưng là một bước giữa chừng, chưa phải bản cuối cùng." },
  none: { tone: "bad", title: "Không khớp", body: "File không trùng với bất kỳ phiên bản nào của văn bản này. Có thể file đã bị sửa, hoặc là văn bản khác." },
};

export default function VerifyDocPage() {
  const { code = "" } = useParams();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<Info>(`/xm/${encodeURIComponent(code)}`)
      .then(setInfo)
      .catch((e) => setError(e instanceof Error ? e.message : "Không tìm thấy văn bản"));
  }, [code]);

  async function compare(f?: File) {
    if (!f) return;
    setChecking(true);
    setCheck(null);
    try {
      const fd = new FormData();
      fd.append("file", f);
      setCheck(await api<Check>(`/xm/${encodeURIComponent(code)}/check`, { method: "POST", body: fd }));
    } catch (e) {
      setCheck({ result: "none", sha256: e instanceof Error ? e.message : "" });
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="xm">
      <header className="xm-top">
        <Link to="/" className="sr-brand">
          <BrandLockup />
        </Link>
        <span className="tiny">Trang xác minh văn bản</span>
      </header>
      {error ? (
        <div className="card card-pad xm-card">
          <h1 className="h3">Không tìm thấy văn bản</h1>
          <p className="muted">
            Mã <b>{code.toUpperCase()}</b> không có trên PDFSign. Kiểm tra lại mã in ở chân trang, hoặc quét lại mã QR ở trang cuối của văn bản.
          </p>
        </div>
      ) : !info ? (
        <div className="skeleton xm-card" style={{ height: 320 }} />
      ) : (
        <>
          <section className="card xm-card xm-hero">
            <div className={`xm-seal is-${ENV_STATUS[info.status].tone}`} aria-hidden>
              <Icon name={info.status === "completed" ? "check" : "clock"} size={26} />
            </div>
            <div className="xm-hero-body">
              <p className="env-kicker">
                {info.docTypeLabel}
                {info.docNumber ? ` số ${info.docNumber}` : ""}
              </p>
              <h1 className="h2">{info.title}</h1>
              <p className="xm-status">
                {info.status === "completed" ? (
                  <>
                    Đã ký đầy đủ lúc <b>{vnDateTime(info.completedAt)}</b>
                  </>
                ) : (
                  <span className={`badge badge-${ENV_STATUS[info.status].tone}`}>{ENV_STATUS[info.status].label}</span>
                )}
              </p>
              <div className="xm-from">
                {info.sender.logoUrl && <img src={info.sender.logoUrl} alt="" />}
                <span>
                  Phát hành bởi <b>{info.sender.name}</b>, gửi ký ngày {vnDate(info.createdAt)}
                </span>
              </div>
            </div>
            <div className="xm-code">
              <span className="tiny">Mã xác minh</span>
              <strong>{info.code}</strong>
            </div>
          </section>

          <div className="xm-grid">
            <section className="card card-pad">
              <h2 className="h3">{info.status === "completed" ? "Các bên đã ký" : "Các bên ký"}</h2>
              <ol className="xm-signers">
                {info.signers.map((s) => (
                  <li key={s.order} className={`is-${s.status}`}>
                    <span className="xm-signer-mark">{s.status === "signed" ? <Icon name="check" size={13} /> : s.order}</span>
                    <div>
                      <strong>
                        {s.party && <span className="env-party-tag">{s.party}</span>}
                        {s.name}
                      </strong>
                      {s.org && (
                        <span className="xm-org">
                          {s.org}
                          {s.taxCode ? `, MST ${s.taxCode}` : ""}
                        </span>
                      )}
                      <span className="tiny">
                        {METHOD_LABEL[s.method]}, {s.email}
                      </span>
                      <span className="tiny">{s.status === "signed" ? `Ký lúc ${vnDateTime(s.signedAt)}` : s.status === "declined" ? "Đã từ chối" : "Chưa ký"}</span>
                    </div>
                  </li>
                ))}
              </ol>
              {(info.effectiveDate || info.expiryDate) && (
                <dl className="xm-dates">
                  {info.effectiveDate && (
                    <div>
                      <dt>Hiệu lực từ</dt>
                      <dd>{vnDate(info.effectiveDate)}</dd>
                    </div>
                  )}
                  {info.expiryDate && (
                    <div>
                      <dt>Hết hạn</dt>
                      <dd>{vnDate(info.expiryDate)}</dd>
                    </div>
                  )}
                </dl>
              )}
              {(info.parent || info.related.length > 0) && (
                <>
                  <h3 className="env-sub">Cùng bộ hồ sơ</h3>
                  <ul className="xm-kit">
                    {info.parent && (
                      <li>
                        {info.parent.docTypeLabel} {info.parent.docNumber}: {info.parent.title}
                      </li>
                    )}
                    {info.related.map((r, i) => (
                      <li key={i}>
                        {r.docTypeLabel} {r.docNumber}: {r.title}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>

            <section className="card card-pad">
              <h2 className="h3">Đối chiếu file bạn đang có</h2>
              <p className="tiny">Chọn file PDF nhận được để kiểm tra có đúng bản đã ký không. File chỉ dùng để so dấu vân tay SHA-256, không lưu lại.</p>
              <div
                className="env-drop"
                role="button"
                tabIndex={0}
                onClick={() => input.current?.click()}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void compare(e.dataTransfer.files?.[0]);
                }}
              >
                <Icon name="upload" size={20} />
                <strong>{checking ? "Đang đối chiếu…" : "Chọn file PDF"}</strong>
                <input ref={input} type="file" accept="application/pdf" hidden onChange={(e) => void compare(e.target.files?.[0])} />
              </div>
              {check && (
                <div className={`xm-result is-${RESULT[check.result].tone}`} role="status">
                  <strong>{RESULT[check.result].title}</strong>
                  <span>{RESULT[check.result].body}</span>
                  {check.file && <span className="tiny">File: {check.file}</span>}
                </div>
              )}
              <h3 className="env-sub">Dấu vân tay các file</h3>
              <ul className="xm-hashes">
                {info.documents.map((d) => (
                  <li key={d.position}>
                    <span>{d.title}</span>
                    <code>{d.finalSha256 || d.originalSha256}</code>
                    <span className="tiny">{d.finalSha256 ? "Bản đã ký" : "Bản gửi đi ký"}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <p className="tiny xm-foot">
            Trang này do PDFSign tạo khi văn bản được gửi ký. Chữ ký số trong file vẫn kiểm tra được độc lập bằng Adobe Acrobat hoặc <Link to="/verify">công cụ xác minh chữ ký</Link>.
          </p>
        </>
      )}
    </div>
  );
}
