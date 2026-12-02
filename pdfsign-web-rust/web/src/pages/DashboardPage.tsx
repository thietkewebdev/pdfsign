import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError, Doc, documentStatusLabel, formatRemaining, uploadPdf, User } from "../api";
import Icon from "../components/Icon";
import StampPreview from "../components/StampPreview";
import { WINDOWS_APP_VERSION, WINDOWS_INSTALLER_URL } from "../homeContent";
import { planLabel } from "../plans";
import { listTemplates, TemplateList } from "../stamp";
import { useToast } from "../toast";

type Quota = {
  plan: string;
  monthlyFileQuota: number | null;
  quotaUsed: number;
  remaining: number | null;
  trialFilesUsed: number;
  trialFilesLimit: number;
  trialRemaining: number;
  canSign: boolean;
  upgradeRequired: boolean;
};

const DAY = 86_400_000;
export const APP_OK_KEY = "pdfsign_app_ok";

const isSigned = (d: Doc) => (d.status || "").toUpperCase() === "SIGNED" || (d.version || 1) > 1;
const isGone = (d: Doc) => ["EXPIRED", "PURGED"].includes((d.status || "").toUpperCase());

function greeting() {
  const h = new Date().getHours();
  if (h < 11) return "Chào buổi sáng";
  if (h < 14) return "Chào buổi trưa";
  if (h < 18) return "Chào buổi chiều";
  return "Chào buổi tối";
}

function dayKey(t: number) {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export default function DashboardPage({ user }: { user: User }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [templates, setTemplates] = useState<TemplateList | null>(null);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const toast = useToast();

  useEffect(() => {
    api<{ documents: Doc[] }>("/documents")
      .then((d) => setDocs(d.documents || []))
      .catch((e) => setError(e.message));
    api<Quota>("/billing/quota").then(setQuota).catch(() => undefined);
    listTemplates().then(setTemplates).catch(() => undefined);
  }, []);

  async function onFile(file: File) {
    setError("");
    setProgress(0);
    try {
      const res = await uploadPdf(file, setProgress);
      nav(`/d/${res.publicId}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Tải lên lỗi";
      setError(msg);
      toast.push(msg, "err");
      if (e instanceof ApiError && e.code === "PLAN_QUOTA_REACHED") nav("/settings");
    } finally {
      setProgress(null);
    }
  }

  const stats = useMemo(() => {
    const list = docs || [];
    const now = Date.now();
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
    const live = list.filter((d) => !isGone(d));
    const signed = list.filter(isSigned);
    return {
      signedMonth: signed.filter((d) => d.createdAt && new Date(d.createdAt).getTime() >= monthStart).length,
      signedAll: signed.length,
      pending: live.filter((d) => !isSigned(d)).length,
      expiring: live.filter((d) => d.remainingSeconds != null && d.remainingSeconds < 12 * 3600).length,
      days: Array.from({ length: 14 }, (_, i) => {
        const t = now - (13 - i) * DAY;
        const k = dayKey(t);
        const ofDay = list.filter((d) => d.createdAt && dayKey(new Date(d.createdAt).getTime()) === k);
        return { t, uploads: ofDay.length, signed: ofDay.filter(isSigned).length };
      }),
    };
  }, [docs]);

  const defaultTpl = templates?.templates.find((t) => t.isDefault) || null;
  const appOk = (() => {
    try {
      return localStorage.getItem(APP_OK_KEY) === "1";
    } catch {
      return false;
    }
  })();
  const steps = [
    { done: !!templates?.templates.length, label: "Tạo mẫu chữ ký có con dấu", to: "/templates" },
    { done: appOk || stats.signedAll > 0, label: `Cài app PDFSign ${WINDOWS_APP_VERSION} cho Windows`, href: WINDOWS_INSTALLER_URL },
    { done: stats.signedAll > 0, label: "Ký tài liệu đầu tiên", action: () => inputRef.current?.click() },
  ];
  const doneSteps = steps.filter((s) => s.done).length;
  const planName = planLabel(quota?.plan || user.plan);
  const firstName = (user.name || user.email.split("@")[0]).trim().split(/\s+/).slice(-1)[0];
  const recent = (docs || []).slice(0, 6);

  return (
    <div className="dash">
      <header className="dash-head">
        <div>
          <h1 className="h1">
            {greeting()}, {firstName}
          </h1>
          <p className="lead">
            {new Date().toLocaleDateString("vi-VN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
          </p>
        </div>
        <div className="dash-head-actions">
          <Link className="btn btn-ghost" to="/verify">
            <Icon name="shield" size={16} /> Xác minh chữ ký
          </Link>
          <button className="btn btn-primary" onClick={() => inputRef.current?.click()} disabled={progress != null}>
            <Icon name="pen" size={16} /> Ký tài liệu mới
          </button>
        </div>
      </header>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      <div className="dash-hero">
        <div
          className={`dash-drop ${drag ? "over" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => progress == null && inputRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void onFile(f);
          }}
        >
          <div className="dash-drop-icon">
            <Icon name="upload" size={26} />
          </div>
          {progress != null ? (
            <div className="dash-drop-text">
              <strong>Đang tải lên… {Math.round(progress * 100)}%</strong>
              <div className="progress">
                <i style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            </div>
          ) : (
            <div className="dash-drop-text">
              <strong>Kéo PDF vào đây để ký</strong>
              <span>Hoặc bấm để chọn file, tối đa 50MB</span>
            </div>
          )}
          <span className="btn btn-primary btn-sm dash-drop-btn">Chọn file</span>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void onFile(f);
            }}
          />
        </div>

        <QuotaCard quota={quota} planName={planName} />
      </div>

      <div className="kpis">
        <Kpi icon="check" tone="ok" label="Đã ký tháng này" value={docs ? stats.signedMonth : null} hint={`${stats.signedAll} file từ trước đến nay`} />
        <Kpi icon="clock" tone="brand" label="Chờ ký" value={docs ? stats.pending : null} hint="Đã tải lên, chưa ký" to="/documents" />
        <Kpi icon="hourglass" tone="warn" label="Sắp tự xóa" value={docs ? stats.expiring : null} hint="Còn dưới 12 giờ, nhớ tải về" to="/documents" />
        <Kpi
          icon="stamp"
          tone="ink"
          label="Mẫu chữ ký"
          value={templates ? templates.templates.length : null}
          hint={defaultTpl ? `Mặc định: ${defaultTpl.name}` : "Chưa có mẫu riêng"}
          to="/templates"
        />
      </div>

      <div className="dash-grid">
        <div className="dash-main">
        <section className="card card-pad dash-activity">
          <div className="panel-title">
            <h2 className="h3">Hoạt động 14 ngày</h2>
            <div className="legend">
              <span>
                <i className="dot dot-up" /> Tải lên
              </span>
              <span>
                <i className="dot dot-signed" /> Đã ký
              </span>
            </div>
          </div>
          <ActivityChart days={stats.days} loading={!docs} />
        </section>
        <section className="card dash-recent">
          <div className="panel-title card-pad" style={{ paddingBottom: 12 }}>
            <h2 className="h3">Tài liệu gần đây</h2>
            <Link className="linkish tiny" to="/documents">
              Xem tất cả <Icon name="arrow" size={12} />
            </Link>
          </div>
          {docs === null ? (
            <div className="card-pad" style={{ paddingTop: 0 }}>
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton" style={{ height: 44, marginBottom: 8 }} />
              ))}
            </div>
          ) : recent.length === 0 ? (
            <div className="dash-empty">
              <Icon name="file" size={28} />
              <strong>Chưa có tài liệu nào</strong>
              <span className="muted">Tải PDF đầu tiên lên để ký trong chưa đầy một phút.</span>
            </div>
          ) : (
            <ul className="doc-rows">
              {recent.map((d) => {
                const signed = isSigned(d);
                const gone = isGone(d);
                return (
                  <li key={d.id}>
                    <span className={`doc-ico ${signed ? "signed" : ""}`}>
                      <Icon name={signed ? "check" : "file"} size={16} />
                    </span>
                    <div className="doc-main">
                      <Link to={`/d/${d.publicId}`} className="doc-title">
                        {d.title || d.publicId}
                      </Link>
                      <span className="tiny">
                        {d.createdAt ? new Date(d.createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : ""}
                        {!gone && d.remainingSeconds != null && ` · ${formatRemaining(d.remainingSeconds)}`}
                      </span>
                    </div>
                    <span className={`badge ${gone ? "" : signed ? "badge-ok" : "badge-warn"}`}>
                      {d.statusLabel || documentStatusLabel(d.status, d.version)}
                    </span>
                    {!gone && (
                      <Link className="btn btn-ghost btn-sm" to={`/d/${d.publicId}`}>
                        {signed ? "Mở" : "Ký"}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        </div>

        <aside className="dash-side">
          {doneSteps < steps.length && (
            <section className="card card-pad">
              <div className="panel-title">
                <h2 className="h3">Bắt đầu nhanh</h2>
                <span className="tiny">
                  {doneSteps}/{steps.length}
                </span>
              </div>
              <div className="progress" style={{ marginTop: 0, marginBottom: 12 }}>
                <i style={{ width: `${(doneSteps / steps.length) * 100}%` }} />
              </div>
              <ul className="checklist">
                {steps.map((s) => (
                  <li key={s.label} className={s.done ? "done" : ""}>
                    <span className="check-dot">{s.done && <Icon name="check" size={13} />}</span>
                    {s.done ? (
                      <span>{s.label}</span>
                    ) : s.to ? (
                      <Link to={s.to}>{s.label}</Link>
                    ) : s.href ? (
                      <a href={s.href}>{s.label}</a>
                    ) : (
                      <button type="button" className="linkish" onClick={s.action}>
                        {s.label}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card card-pad dash-tpl">
            <div className="panel-title">
              <h2 className="h3">Mẫu chữ ký mặc định</h2>
              <Link className="linkish tiny" to="/templates">
                {defaultTpl ? "Sửa" : "Tạo mẫu"}
              </Link>
            </div>
            <div className="dash-tpl-paper">
              <StampPreview
                req={{ templateId: defaultTpl?.id || "default", width: 220, height: 66 }}
                cacheBust={defaultTpl?.updatedAt}
                className="panel-preview-img"
              />
            </div>
          </section>

          <section className="dash-app">
            <Icon name="windows" size={22} />
            <div>
              <strong>App PDFSign {WINDOWS_APP_VERSION}</strong>
              <span>Nhận lệnh ký từ trình duyệt, chỉ cần nhập PIN.</span>
            </div>
            <a className="btn btn-sm dash-app-btn" href={WINDOWS_INSTALLER_URL}>
              <Icon name="download" size={14} /> Tải
            </a>
          </section>
        </aside>
      </div>

    </div>
  );
}

function Kpi({
  icon,
  tone,
  label,
  value,
  hint,
  to,
}: {
  icon: string;
  tone: "ok" | "brand" | "warn" | "ink";
  label: string;
  value: number | null;
  hint: string;
  to?: string;
}) {
  const body = (
    <>
      <span className={`kpi-ico tone-${tone}`}>
        <Icon name={icon} size={18} />
      </span>
      <span className="kpi-label">{label}</span>
      {value == null ? <span className="skeleton" style={{ height: 30, width: 48 }} /> : <span className="kpi-value">{value}</span>}
      <span className="kpi-hint">{hint}</span>
    </>
  );
  return to ? (
    <Link className="kpi kpi-link" to={to}>
      {body}
    </Link>
  ) : (
    <div className="kpi">{body}</div>
  );
}

function QuotaCard({ quota, planName }: { quota: Quota | null; planName: string }) {
  if (!quota) return <div className="card card-pad dash-quota"><div className="skeleton" style={{ height: 110 }} /></div>;
  const monthly = quota.monthlyFileQuota;
  const trial = quota.plan === "free";
  const used = quota.quotaUsed;
  const limit = monthly ?? (trial ? quota.trialFilesLimit : null);
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div className="card card-pad dash-quota">
      <div className="dash-quota-top">
        <span className="plan-chip">
          <Icon name="crown" size={14} /> Gói {planName}
        </span>
        <Link className="linkish tiny" to="/settings">
          Chi tiết
        </Link>
      </div>
      {limit ? (
        <>
          <div className="dash-quota-num">
            <strong>{Math.max(0, limit - used)}</strong> / {limit} file còn lại tháng này
          </div>
          <div className={`progress ${pct >= 90 ? "progress-warn" : ""}`}>
            <i style={{ width: `${pct}%` }} />
          </div>
        </>
      ) : (
        <div className="dash-quota-num">
          <strong>Không giới hạn</strong> lượt ký
        </div>
      )}
      <p className="tiny" style={{ margin: "10px 0 0" }}>
        {quota.upgradeRequired
          ? trial
            ? "Đã hết file miễn phí tháng này. Nâng cấp Pro để ký tiếp."
            : "Đã hết file tháng này. Liên hệ để nâng hạn mức."
          : trial
            ? "File tự xóa sau 2 ngày. Pro: 100 file/tháng, lưu file lâu dài."
            : "File của bạn được lưu lâu dài."}
      </p>
      {(quota.upgradeRequired || trial) && (
        <Link className="btn btn-soft btn-sm" to="/settings" style={{ marginTop: 12 }}>
          {trial ? "Nâng cấp Pro" : "Xem gói"}
        </Link>
      )}
    </div>
  );
}

function ActivityChart({ days, loading }: { days: { t: number; uploads: number; signed: number }[]; loading: boolean }) {
  if (loading) return <div className="skeleton" style={{ height: 180 }} />;
  const max = Math.max(1, ...days.map((d) => d.uploads));
  const total = days.reduce((s, d) => s + d.uploads, 0);
  return (
    <div className="chart">
      <div className="chart-bars">
        {days.map((d) => (
          <div key={d.t} className="chart-col" title={`${new Date(d.t).toLocaleDateString("vi-VN")}: ${d.uploads} tải lên, ${d.signed} đã ký`}>
            <div className="chart-stack" style={{ height: `${(d.uploads / max) * 100}%` }}>
              <i className="bar-up" style={{ flex: Math.max(0, d.uploads - d.signed) }} />
              <i className="bar-signed" style={{ flex: d.signed }} />
            </div>
            <span className="chart-x">{new Date(d.t).getDate()}</span>
          </div>
        ))}
      </div>
      {total === 0 && <div className="chart-empty tiny">Chưa có hoạt động trong 14 ngày qua</div>}
    </div>
  );
}
