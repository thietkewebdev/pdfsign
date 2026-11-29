import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import Icon from "../components/Icon";
import PdfPages, { PageBox } from "../components/PdfPages";
import { Envelope, ENV_STATUS, METHOD_LABEL, SIGNER_COLORS, SIGNER_STATUS, vnDate, vnDateTime } from "../envelopes";
import { useToast } from "../toast";
import "../envelopes.css";

type ListResp = { envelopes: Envelope[]; plan: string; freeMonthlyLimit: number; usedThisMonth: number };

const TABS = [
  { id: "all", label: "Tất cả" },
  { id: "in_progress", label: "Đang chờ ký" },
  { id: "completed", label: "Đã ký xong" },
  { id: "other", label: "Từ chối, hủy, hết hạn" },
] as const;

export default function EnvelopesPage() {
  const { id } = useParams();
  return id ? <EnvelopeDetail id={id} /> : <EnvelopeList />;
}

function EnvelopeList() {
  const [data, setData] = useState<ListResp | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("all");

  useEffect(() => {
    api<ListResp>("/envelopes")
      .then(setData)
      .catch((e) => setError(e.message));
  }, []);

  const list = useMemo(() => {
    const all = data?.envelopes ?? [];
    if (tab === "all") return all;
    if (tab === "other") return all.filter((e) => ["declined", "cancelled", "expired"].includes(e.status));
    return all.filter((e) => e.status === tab);
  }, [data, tab]);

  const free = data?.plan === "free";
  const freeLeft = data ? Math.max(0, data.freeMonthlyLimit - data.usedThisMonth) : 0;

  return (
    <div className="env">
      <div className="env-head">
        <div>
          <h1 className="h1">Yêu cầu ký</h1>
          <p className="lead">Gửi hợp đồng cho đối tác ký qua email. Người có USB Token ký số, người không có ký điện tử bằng mã OTP.</p>
        </div>
        <Link className="btn btn-primary" to="/yeu-cau-ky/moi">
          <Icon name="pen" size={16} /> Gửi yêu cầu ký
        </Link>
      </div>
      {free && (
        <p className="env-plan-note">
          Gói Miễn phí gửi được {data?.freeMonthlyLimit} yêu cầu ký mỗi tháng, tháng này còn {freeLeft}.{" "}
          <Link to="/settings">Nâng cấp Pro</Link> để gửi theo số file của gói.
        </p>
      )}
      {error && <div className="error">{error}</div>}

      {data && data.envelopes.length === 0 ? (
        <EmptyState />
      ) : (
        <>
          <div className="env-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <div className="env-list">
            {!data ? (
              [0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 76, marginBottom: 10 }} />)
            ) : list.length === 0 ? (
              <p className="muted env-none">Không có yêu cầu nào ở mục này.</p>
            ) : (
              list.map((e) => <EnvelopeRow key={e.id} env={e} />)
            )}
          </div>
        </>
      )}
    </div>
  );
}

function EnvelopeRow({ env }: { env: Envelope }) {
  const st = ENV_STATUS[env.status];
  const waitingOn = env.status === "in_progress" ? env.signers.find((s) => s.status === "pending") : null;
  return (
    <Link to={`/yeu-cau-ky/${env.id}`} className="env-row">
      <div className="env-row-main">
        <strong>{env.title}</strong>
        <span className="muted">
          Gửi {vnDate(env.createdAt)}
          {waitingOn ? `, đang chờ ${waitingOn.name}` : env.completedAt ? `, xong ${vnDate(env.completedAt)}` : ""}
        </span>
      </div>
      <div className="env-row-signers" aria-label={`${env.signedCount}/${env.signers.length} người đã ký`}>
        {env.signers.map((s) => (
          <span
            key={s.id}
            className={`env-dot is-${s.status}`}
            style={{ ["--c" as string]: SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length] }}
            title={`${s.name}: ${SIGNER_STATUS[s.status]}`}
          >
            {s.status === "signed" ? <Icon name="check" size={12} /> : s.order}
          </span>
        ))}
        <span className="env-count">
          {env.signedCount}/{env.signers.length}
        </span>
      </div>
      <span className={`badge badge-${st.tone}`}>{st.label}</span>
    </Link>
  );
}

function EmptyState() {
  return (
    <div className="card env-empty">
      <h2 className="h3">Ký hợp đồng với đối tác, không cần gặp mặt</h2>
      <ol>
        <li>
          <b>Chọn file PDF</b> và thêm người ký theo thứ tự: tên, email, cách ký.
        </li>
        <li>
          <b>Đặt ô chữ ký</b> cho từng người trên tài liệu.
        </li>
        <li>
          <b>PDFSign gửi email mời ký</b> lần lượt từng người, nhắc khi chậm, và gửi bản đã ký kèm chứng từ ký cho tất cả khi xong.
        </li>
      </ol>
      <Link className="btn btn-primary" to="/yeu-cau-ky/moi">
        Gửi yêu cầu ký đầu tiên
      </Link>
    </div>
  );
}

function EnvelopeDetail({ id }: { id: string }) {
  const toast = useToast();
  const [env, setEnv] = useState<Envelope | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const load = useCallback(() => {
    api<Envelope>(`/envelopes/${id}`)
      .then(setEnv)
      .catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);
  // Keep the page fresh while someone is signing.
  useEffect(() => {
    if (env?.status !== "in_progress") return;
    const t = window.setInterval(() => !document.hidden && load(), 15000);
    return () => window.clearInterval(t);
  }, [env?.status, load]);

  const boxes: PageBox[] = useMemo(
    () =>
      (env?.signers ?? []).flatMap((s) =>
        s.boxes.map((b, i) => ({
          key: `${s.id}-${i}`,
          page: b.page,
          rect: b.rectPct,
          color: SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length],
          label: s.name,
        })),
      ),
    [env],
  );

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      toast.push(label, "ok");
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Lỗi", "err");
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(signerId: string) {
    try {
      const r = await api<{ link: string }>(`/envelopes/${id}/signers/${signerId}/link`);
      await navigator.clipboard.writeText(r.link);
      toast.push("Đã sao chép link ký. Gửi qua Zalo hoặc tin nhắn cho đúng người này.", "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Không sao chép được", "err");
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!env) return <div className="skeleton" style={{ height: 360 }} />;
  const st = ENV_STATUS[env.status];
  const fileUrl = env.document ? `/api/v1/documents/${env.document.publicId}/file` : null;

  return (
    <div className="env env-detail">
      <Link to="/yeu-cau-ky" className="env-back">
        ← Yêu cầu ký
      </Link>
      <div className="env-head">
        <div>
          <h1 className="h1">{env.title}</h1>
          <p className="lead">
            <span className={`badge badge-${st.tone}`}>{st.label}</span> Gửi {vnDateTime(env.createdAt)}
            {env.status === "in_progress" && `, hạn ký ${vnDate(env.expiresAt)}`}
            {env.completedAt && `, ký xong ${vnDateTime(env.completedAt)}`}
          </p>
        </div>
        <div className="env-actions">
          {fileUrl && (
            <a className="btn btn-ghost" href={`${fileUrl}`} download={`${env.title}.pdf`}>
              <Icon name="download" size={15} /> Tải file
            </a>
          )}
          <Link className="btn btn-ghost" to={`/yeu-cau-ky/${env.id}/chung-tu`}>
            <Icon name="shield" size={15} /> Chứng từ ký
          </Link>
          {env.status === "in_progress" && (
            <>
              <button className="btn btn-ghost" disabled={busy} onClick={() => void act("Đã gửi lại email nhắc ký", () => api(`/envelopes/${env.id}/remind`, { method: "POST" }))}>
                Nhắc ký
              </button>
              <button className="btn btn-danger-ghost" disabled={busy} onClick={() => setConfirmCancel(true)}>
                Hủy yêu cầu
              </button>
            </>
          )}
        </div>
      </div>
      {env.message && <p className="env-message">{env.message}</p>}

      <div className="env-detail-grid">
        <section className="card card-pad env-timeline" aria-label="Người ký">
          <h2 className="h3">Người ký, theo thứ tự</h2>
          <ol>
            {env.signers.map((s) => {
              const color = SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length];
              return (
                <li key={s.id} className={`is-${s.status}`} style={{ ["--c" as string]: color }}>
                  <span className="env-step">{s.status === "signed" ? <Icon name="check" size={14} /> : s.order}</span>
                  <div className="env-step-body">
                    <div className="env-step-top">
                      <strong>{s.name}</strong>
                      <span className={`env-chip is-${s.status}`}>{SIGNER_STATUS[s.status]}</span>
                    </div>
                    <span className="muted">{s.email}</span>
                    <span className="env-step-meta">{METHOD_LABEL[s.method]}</span>
                    {s.status === "signed" && (
                      <span className="env-step-meta">
                        Ký lúc {vnDateTime(s.signedAt)}
                        {s.cert?.cn ? `, chứng thư ${s.cert.org || s.cert.cn}` : ""}
                      </span>
                    )}
                    {s.status === "pending" && (
                      <span className="env-step-meta">
                        Mời lúc {vnDateTime(s.invitedAt)}
                        {s.viewedAt ? `, đã mở lúc ${vnDateTime(s.viewedAt)}` : ", chưa mở email"}
                      </span>
                    )}
                    {s.status === "declined" && <span className="env-step-meta">Lý do: {s.declineReason || "không ghi"}</span>}
                    {s.status === "pending" && env.status === "in_progress" && (
                      <button type="button" className="linkish env-copy" onClick={() => void copyLink(s.id)}>
                        Sao chép link ký để gửi Zalo
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
        <section className="env-doc" aria-label="Tài liệu">
          {fileUrl ? <PdfPages url={fileUrl} boxes={boxes} maxWidth={720} /> : <p className="muted">Tài liệu không còn trên máy chủ.</p>}
        </section>
      </div>

      {confirmCancel && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Hủy yêu cầu ký" onMouseDown={(e) => e.target === e.currentTarget && setConfirmCancel(false)}>
          <div className="card card-pad modal">
            <h3 className="h3">Hủy yêu cầu ký này?</h3>
            <p className="muted" style={{ fontSize: 14, margin: "8px 0 16px" }}>
              Người đang chờ ký sẽ nhận email báo hủy và link ký không dùng được nữa. Chữ ký đã có vẫn còn trên file.
            </p>
            <div className="toolbar" style={{ justifyContent: "flex-end", marginBottom: 0 }}>
              <button className="btn btn-ghost" onClick={() => setConfirmCancel(false)}>
                Không
              </button>
              <button
                className="btn btn-danger"
                disabled={busy}
                onClick={() => {
                  setConfirmCancel(false);
                  void act("Đã hủy yêu cầu ký", () => api(`/envelopes/${env.id}/cancel`, { method: "POST" }));
                }}
              >
                Hủy yêu cầu
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
