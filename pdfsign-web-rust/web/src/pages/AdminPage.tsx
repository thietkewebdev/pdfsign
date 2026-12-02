import { FormEvent, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import Icon from "../components/Icon";
import { formatBytes, formatVnd, planLabel, PLANS } from "../plans";
import { useToast } from "../toast";
import "../admin.css";

// ---------- types ----------
type Overview = {
  users: { total: number; new7d: number; new30d: number; disabled: number; admins: number };
  plans: { id: string; name: string; users: number }[];
  documents: { today: number; last7d: number; last30d: number; live: number };
  signed: { today: number; last7d: number; last30d: number; total: number };
  storageBytes: number;
  revenue: { thisMonth: number; lastMonth: number; total: number; mrrEstimate: number };
  expiringSoon: number;
  integrations: { mail: boolean; google: boolean; mailFrom: string; sepay?: boolean };
  bankAttention?: number;
  series: { date: string; uploads: number; signed: number; newUsers: number }[];
};
type AUser = {
  id: string;
  email: string;
  name?: string | null;
  role: string;
  plan: string;
  planPeriod: string;
  disabled: boolean;
  disabledReason?: string | null;
  trialFilesUsed: number;
  quotaUsed: number;
  planExpiresAt?: string | null;
  createdAt: string;
  lastLoginAt?: string | null;
  documents: number;
  signed: number;
};
type ADoc = {
  id: string;
  publicId: string;
  title?: string | null;
  status: string;
  ownerEmail?: string | null;
  guest: boolean;
  createdAt: string;
  expiresAt?: string | null;
  purgedAt?: string | null;
  versions: number;
  sizeBytes: number;
  signatures: number;
  jobs?: number;
  lastJobStatus?: string | null;
  lastJobError?: string | null;
  appOpenedAt?: string | null;
};
type APay = {
  id: string;
  userEmail: string;
  amountVnd: number;
  plan: string;
  planPeriod: string;
  months: number;
  method: string;
  reference?: string | null;
  note?: string | null;
  paidAt: string;
  createdBy: string;
};
type AAudit = {
  id: number;
  actor: string;
  action: string;
  targetType?: string | null;
  targetLabel?: string | null;
  detail?: Record<string, unknown> | null;
  ip?: string | null;
  at: string;
};
type Paged<K extends string, T> = { [k in K]: T[] } & { total: number; page: number; pageSize: number };

// ---------- helpers ----------
const planName = (id: string) => planLabel(id);
const dt = (s?: string | null) => (s ? new Date(s).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—");
const d = (s?: string | null) => (s ? new Date(s).toLocaleDateString("vi-VN") : "—");
const bytes = (b: number) => (b < 1048576 ? `${Math.round(b / 1024)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`);
const METHODS: Record<string, string> = { bank_transfer: "Chuyển khoản", cash: "Tiền mặt", other: "Khác" };
const ALL_METHODS: Record<string, string> = { ...METHODS, sepay: "VietQR tự động" };
const ACTIONS: Record<string, string> = {
  "user.plan": "Đổi gói",
  "user.limits": "Đổi hạn mức riêng",
  "maintenance.run": "Chạy tác vụ định kỳ",
  "user.disable": "Khóa tài khoản",
  "user.enable": "Mở khóa tài khoản",
  "user.role": "Đổi quyền",
  "user.reset_password": "Đặt lại mật khẩu",
  "document.delete": "Xóa tài liệu",
  "payment.create": "Ghi nhận thanh toán",
  "plan.expired": "Gói hết hạn, về Miễn phí",
  "mail.test": "Gửi mail thử",
  "document.view": "Mở tài liệu của khách",
  "payment.auto": "Thanh toán VietQR tự động",
  "bank_tx.assign": "Gán giao dịch ngân hàng",
  "bank_tx.ignore": "Bỏ qua giao dịch ngân hàng",
};

function priceFor(planId: string, period: string, months: number) {
  const p = PLANS.find((x) => x.id === planId);
  if (!p) return 0;
  return period === "yearly" ? Math.round((p.yearlyVnd * months) / 12) : p.monthlyVnd * months;
}

function useList<T>(path: string, params: Record<string, string | number | undefined>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "") as [string, string][]).toString();
  const load = useCallback(() => {
    setError("");
    api<T>(`${path}${qs ? `?${qs}` : ""}`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [path, qs]);
  useEffect(load, [load]);
  return { data, error, reload: load };
}

function Pager({ page, total, size, onPage }: { page: number; total: number; size: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1) return <p className="tiny adm-count">{total} mục</p>;
  return (
    <div className="adm-pager">
      <span className="tiny">
        {total} mục, trang {page}/{pages}
      </span>
      <button className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Trước
      </button>
      <button className="btn btn-ghost btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Sau
      </button>
    </div>
  );
}

function Confirm({ title, body, confirm, danger, onYes, onNo }: { title: string; body: React.ReactNode; confirm: string; danger?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.target === e.currentTarget && onNo()}>
      <div className="card card-pad modal">
        <h3 className="h3">{title}</h3>
        <div className="adm-confirm-body">{body}</div>
        <div className="adm-actions-row">
          <button className="btn btn-ghost" onClick={onNo}>
            Hủy
          </button>
          <button className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={onYes}>
            {confirm}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- page ----------
const TABS = [
  { id: "overview", label: "Tổng quan", icon: "home" },
  { id: "users", label: "Người dùng", icon: "users" },
  { id: "documents", label: "Tài liệu", icon: "file" },
  { id: "payments", label: "Thanh toán", icon: "crown" },
  { id: "audit", label: "Nhật ký", icon: "clock" },
] as const;

export default function AdminPage() {
  const [sp, setSp] = useSearchParams();
  const tab = TABS.find((t) => t.id === sp.get("tab"))?.id || "overview";
  const go = (id: string, extra: Record<string, string> = {}) => setSp({ tab: id, ...extra });
  return (
    <div className="adm">
      <header className="adm-head">
        <div>
          <h1 className="h1">Quản trị hệ thống</h1>
          <p className="lead">Người dùng, gói, thanh toán và tài liệu trên PDFSign. Mọi thay đổi đều được ghi vào nhật ký.</p>
        </div>
      </header>
      <nav className="adm-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => go(t.id)}>
            <Icon name={t.icon} size={15} /> {t.label}
          </button>
        ))}
      </nav>
      {tab === "overview" && <OverviewTab go={go} />}
      {tab === "users" && <UsersTab initialStatus={sp.get("status") || ""} />}
      {tab === "documents" && <DocumentsTab />}
      {tab === "payments" && <PaymentsTab />}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}

// ---------- overview ----------
function OverviewTab({ go }: { go: (id: string, extra?: Record<string, string>) => void }) {
  const { data: o, error } = useList<Overview>("/admin/overview", {});
  if (error) return <div className="error">{error}</div>;
  if (!o) return <div className="skeleton" style={{ height: 320 }} />;
  const max = Math.max(1, ...o.series.map((s) => Math.max(s.uploads, s.signed)));
  const paid = o.plans.filter((p) => p.id !== "free").reduce((n, p) => n + p.users, 0);
  const revDelta = o.revenue.lastMonth ? Math.round(((o.revenue.thisMonth - o.revenue.lastMonth) / o.revenue.lastMonth) * 100) : null;
  return (
    <div className="adm-stack">
      {(o.bankAttention ?? 0) > 0 && (
        <button className="adm-alert" onClick={() => go("payments")}>
          <Icon name="bank" size={16} /> {o.bankAttention} giao dịch chuyển khoản chưa khớp đơn, cần xử lý. Xem ngay
        </button>
      )}
      {o.expiringSoon > 0 && (
        <button className="adm-alert" onClick={() => go("users", { status: "expiring" })}>
          <Icon name="hourglass" size={16} /> {o.expiringSoon} tài khoản trả phí hết hạn trong 7 ngày tới. Xem danh sách
        </button>
      )}
      <div className="kpis">
        <div className="kpi">
          <span className="kpi-ico tone-ink">
            <Icon name="users" size={18} />
          </span>
          <span className="kpi-label">Người dùng</span>
          <span className="kpi-value">{o.users.total}</span>
          <span className="kpi-hint">
            +{o.users.new7d} trong 7 ngày, {paid} trả phí
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-ico tone-ok">
            <Icon name="check" size={18} />
          </span>
          <span className="kpi-label">Lượt ký 30 ngày</span>
          <span className="kpi-value">{o.signed.last30d}</span>
          <span className="kpi-hint">
            Hôm nay {o.signed.today}, tổng {o.signed.total}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-ico tone-brand">
            <Icon name="crown" size={18} />
          </span>
          <span className="kpi-label">Doanh thu tháng này</span>
          <span className="kpi-value adm-money">{formatVnd(o.revenue.thisMonth)}</span>
          <span className="kpi-hint">
            Tháng trước {formatVnd(o.revenue.lastMonth)}
            {revDelta != null && ` (${revDelta >= 0 ? "+" : ""}${revDelta}%)`}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-ico tone-warn">
            <Icon name="spark" size={18} />
          </span>
          <span className="kpi-label">Doanh thu định kỳ ước tính</span>
          <span className="kpi-value adm-money">{formatVnd(o.revenue.mrrEstimate)}</span>
          <span className="kpi-hint">Mỗi tháng, theo giá niêm yết các gói đang chạy</span>
        </div>
      </div>
      <div className="adm-grid">
        <section className="card card-pad">
          <div className="panel-title">
            <h2 className="h3">Tải lên và ký, 30 ngày</h2>
            <div className="legend">
              <span>
                <i className="dot dot-up" /> Tải lên
              </span>
              <span>
                <i className="dot dot-signed" /> Đã ký
              </span>
            </div>
          </div>
          <div className="adm-chart">
            {o.series.map((s) => (
              <div key={s.date} className="adm-col" title={`${d(s.date)}: ${s.uploads} tải lên, ${s.signed} đã ký, ${s.newUsers} người dùng mới`}>
                <div className="adm-bars">
                  <i className="bar-up" style={{ height: `${(s.uploads / max) * 100}%` }} />
                  <i className="bar-signed" style={{ height: `${(s.signed / max) * 100}%` }} />
                </div>
                <span>{Number(s.date.slice(8))}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="card card-pad">
          <h2 className="h3">Người dùng theo gói</h2>
          <ul className="adm-plans">
            {o.plans.map((p) => (
              <li key={p.id}>
                <span>{p.name}</span>
                <span className="adm-plan-bar">
                  <i style={{ width: `${o.users.total ? (p.users / o.users.total) * 100 : 0}%` }} />
                </span>
                <b>{p.users}</b>
              </li>
            ))}
          </ul>
          <dl className="adm-facts">
            <div>
              <dt>Tài liệu đang lưu</dt>
              <dd>
                {o.documents.live} ({bytes(o.storageBytes)})
              </dd>
            </div>
            <div>
              <dt>Tải lên 7 ngày</dt>
              <dd>{o.documents.last7d}</dd>
            </div>
            <div>
              <dt>Tài khoản bị khóa</dt>
              <dd>{o.users.disabled}</dd>
            </div>
            <div>
              <dt>Quản trị viên</dt>
              <dd>{o.users.admins}</dd>
            </div>
            <div>
              <dt>Tổng doanh thu đã ghi nhận</dt>
              <dd>{formatVnd(o.revenue.total)}</dd>
            </div>
          </dl>
          <Integrations info={o.integrations} />
        </section>
      </div>
    </div>
  );
}

function Integrations({ info }: { info: Overview["integrations"] }) {
  const toast = useToast();
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  async function test() {
    setBusy(true);
    try {
      const r = await api<{ to: string }>("/admin/mail/test", { method: "POST", body: JSON.stringify({ to: to || undefined }) });
      toast.push(`Đã gửi mail thử tới ${r.to}`, "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Lỗi", "err");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="adm-integrations">
      <h3>Kết nối</h3>
      <div className="adm-int-row">
        <span className={`adm-dot ${info.mail ? "on" : ""}`} />
        <span>Gửi mail (DigiMail)</span>
        <b>{info.mail ? info.mailFrom : "Chưa cấu hình"}</b>
      </div>
      <div className="adm-int-row">
        <span className={`adm-dot ${info.google ? "on" : ""}`} />
        <span>Đăng nhập Google</span>
        <b>{info.google ? "Đang bật" : "Chưa cấu hình"}</b>
      </div>
      <div className="adm-int-row">
        <span className={`adm-dot ${info.sepay ? "on" : ""}`} />
        <span>Thanh toán VietQR (SePay)</span>
        <b>{info.sepay ? "Tự động kích hoạt" : "Chưa cấu hình"}</b>
      </div>
      {info.mail && (
        <div className="adm-int-test">
          <input className="input" type="email" placeholder="Email nhận thư thử (mặc định: email của bạn)" value={to} onChange={(e) => setTo(e.target.value)} />
          <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void test()}>
            {busy ? "Đang gửi…" : "Gửi mail thử"}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------- users ----------
function UsersTab({ initialStatus }: { initialStatus: string }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [plan, setPlan] = useState("");
  const [status, setStatus] = useState(initialStatus);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<AUser | null>(null);
  const { data, error, reload } = useList<Paged<"users", AUser>>("/admin/users", { q: query, plan, status, page });
  return (
    <div className="adm-stack">
      <form
        className="adm-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setQuery(q);
        }}
      >
        <input className="input" placeholder="Tìm theo email hoặc tên" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" value={plan} onChange={(e) => (setPlan(e.target.value), setPage(1))} aria-label="Lọc theo gói">
          <option value="">Mọi gói</option>
          {PLANS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select className="input" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} aria-label="Lọc theo trạng thái">
          <option value="">Mọi trạng thái</option>
          <option value="active">Đang hoạt động</option>
          <option value="disabled">Bị khóa</option>
          <option value="admin">Quản trị viên</option>
          <option value="expiring">Sắp hết hạn gói</option>
        </select>
        <button className="btn btn-primary">Tìm</button>
      </form>
      {error && <div className="error">{error}</div>}
      <div className="card adm-table-wrap">
        <table className="table adm-table">
          <thead>
            <tr>
              <th>Người dùng</th>
              <th>Gói</th>
              <th>Đã dùng</th>
              <th>Tài liệu / đã ký</th>
              <th>Đăng nhập gần nhất</th>
              <th>Tạo lúc</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!data ? (
              <tr>
                <td colSpan={7}>
                  <div className="skeleton" style={{ height: 120 }} />
                </td>
              </tr>
            ) : data.users.length === 0 ? (
              <tr>
                <td colSpan={7} className="adm-empty">
                  Không có người dùng khớp bộ lọc.
                </td>
              </tr>
            ) : (
              data.users.map((u) => (
                <tr key={u.id} className={u.disabled ? "is-off" : ""}>
                  <td>
                    <div className="adm-user">
                      <strong>{u.name || u.email.split("@")[0]}</strong>
                      <span>{u.email}</span>
                      <span className="adm-badges">
                        {u.role === "ADMIN" && <span className="badge badge-admin">Quản trị</span>}
                        {u.disabled && <span className="badge badge-bad">Bị khóa</span>}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="adm-user">
                      <strong>{planName(u.plan)}</strong>
                      <span>
                        {u.plan === "free" ? "—" : u.planPeriod === "yearly" ? "Theo năm" : "Theo tháng"}
                        {u.planExpiresAt && `, hết hạn ${d(u.planExpiresAt)}`}
                      </span>
                    </div>
                  </td>
                  <td>{u.quotaUsed} file tháng này</td>
                  <td>
                    {u.documents} / {u.signed}
                  </td>
                  <td>{dt(u.lastLoginAt)}</td>
                  <td>{d(u.createdAt)}</td>
                  <td>
                    <button className="btn btn-ghost btn-sm" onClick={() => setOpen(u)}>
                      Quản lý
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pager page={data.page} total={data.total} size={data.pageSize} onPage={setPage} />}
      {open && (
        <UserPanel
          user={open}
          onClose={() => setOpen(null)}
          onChanged={() => {
            reload();
          }}
        />
      )}
    </div>
  );
}

function UserPanel({ user, onClose, onChanged }: { user: AUser; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [u, setU] = useState(user);
  const [plan, setPlan] = useState("pro");
  const [period, setPeriod] = useState(user.planPeriod || "monthly");
  const [months, setMonths] = useState(user.planPeriod === "yearly" ? 12 : 1);
  const [amount, setAmount] = useState(priceFor("pro", user.planPeriod || "monthly", user.planPeriod === "yearly" ? 12 : 1));
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<null | "disable" | "reset" | "admin" | "unadmin" | "free">(null);
  const [tempPw, setTempPw] = useState("");

  useEffect(() => setAmount(priceFor(plan, period, months)), [plan, period, months]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !confirm && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, confirm]);

  async function run(label: string, fn: () => Promise<unknown>, patch?: Partial<AUser>) {
    setBusy(true);
    try {
      await fn();
      if (patch) setU((x) => ({ ...x, ...patch }));
      toast.push(label, "ok");
      onChanged();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Lỗi", "err");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function pay(e: FormEvent) {
    e.preventDefault();
    await run("Đã ghi nhận thanh toán và gia hạn gói", async () => {
      const r = await api<{ planExpiresAt: string; plan: string }>("/admin/payments", {
        method: "POST",
        body: JSON.stringify({ user: u.id, plan, planPeriod: period, months, amountVnd: amount, method: "bank_transfer", reference }),
      });
      setU((x) => ({ ...x, plan: r.plan, planPeriod: period, planExpiresAt: r.planExpiresAt }));
      setReference("");
    });
  }

  const post = (path: string, body: unknown) => api(`/admin/users/${encodeURIComponent(u.id)}/${path}`, { method: "POST", body: JSON.stringify(body) });

  return (
    <div className="adm-drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="adm-drawer" role="dialog" aria-modal="true" aria-label={`Quản lý ${u.email}`}>
        <div className="adm-drawer-head">
          <div>
            <h2 className="h3">{u.name || u.email}</h2>
            <p className="tiny">
              {u.email}, tạo {d(u.createdAt)}
            </p>
          </div>
          <button className="icon-btn dark" onClick={onClose} aria-label="Đóng">
            ×
          </button>
        </div>

        <dl className="adm-facts">
          <div>
            <dt>Gói hiện tại</dt>
            <dd>
              {planName(u.plan)}
              {u.plan !== "free" && (u.planPeriod === "yearly" ? ", theo năm" : ", theo tháng")}
            </dd>
          </div>
          <div>
            <dt>Hết hạn</dt>
            <dd>{u.plan === "free" ? "—" : u.planExpiresAt ? d(u.planExpiresAt) : "Không thời hạn"}</dd>
          </div>
          <div>
            <dt>Trạng thái</dt>
            <dd>{u.disabled ? `Bị khóa${u.disabledReason ? `: ${u.disabledReason}` : ""}` : "Đang hoạt động"}</dd>
          </div>
          <div>
            <dt>Quyền</dt>
            <dd>{u.role === "ADMIN" ? "Quản trị viên" : "Người dùng"}</dd>
          </div>
        </dl>

        <LimitsSection userId={u.id} />

        <form className="adm-section" onSubmit={pay}>
          <h3>Ghi nhận thanh toán, gia hạn gói</h3>
          <p className="tiny">Gia hạn tiếp từ ngày hết hạn nếu vẫn cùng gói, còn lại tính từ hôm nay. Lượt dùng tháng về 0 khi đổi gói.</p>
          <div className="adm-form-grid">
            <label>
              Gói
              <select className="input" value={plan} onChange={(e) => setPlan(e.target.value)}>
                {PLANS.filter((p) => p.id !== "free").map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Chu kỳ
              <select
                className="input"
                value={period}
                onChange={(e) => {
                  setPeriod(e.target.value);
                  setMonths(e.target.value === "yearly" ? 12 : 1);
                }}
              >
                <option value="monthly">Theo tháng</option>
                <option value="yearly">Theo năm</option>
              </select>
            </label>
            <label>
              Số tháng
              <input className="input" type="number" min={1} max={60} value={months} onChange={(e) => setMonths(Math.max(1, Math.min(60, Number(e.target.value) || 1)))} />
            </label>
            <label>
              Số tiền (đ)
              <input className="input" type="number" min={0} step={1000} value={amount} onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))} />
            </label>
            <label className="span2">
              Mã giao dịch / nội dung chuyển khoản
              <input className="input" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} placeholder="VD: FT2633…, PDFSIGN abc@cty.vn" />
            </label>
          </div>
          <button className="btn btn-primary" disabled={busy}>
            Ghi nhận {formatVnd(amount)}
          </button>
        </form>

        <div className="adm-section">
          <h3>Tài khoản</h3>
          <div className="adm-btn-list">
            {u.plan !== "free" && (
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirm("free")}>
                Chuyển về gói Miễn phí
              </button>
            )}
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirm("reset")}>
              Đặt lại mật khẩu
            </button>
            {u.role === "ADMIN" ? (
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirm("unadmin")}>
                Gỡ quyền quản trị
              </button>
            ) : (
              !u.disabled && (
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirm("admin")}>
                  Cấp quyền quản trị
                </button>
              )
            )}
            {u.disabled ? (
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => run("Đã mở khóa tài khoản", () => post("status", { disabled: false }), { disabled: false, disabledReason: null })}>
                Mở khóa tài khoản
              </button>
            ) : (
              <button className="btn btn-danger-ghost btn-sm" disabled={busy || u.role === "ADMIN"} onClick={() => setConfirm("disable")} title={u.role === "ADMIN" ? "Gỡ quyền quản trị trước" : ""}>
                Khóa tài khoản
              </button>
            )}
          </div>
          {tempPw && (
            <div className="adm-temp-pw">
              <span>Mật khẩu tạm (chỉ hiện một lần, gửi cho khách và nhắc đổi sau khi đăng nhập):</span>
              <code>{tempPw}</code>
              <button className="btn btn-soft btn-sm" onClick={() => void navigator.clipboard.writeText(tempPw).then(() => toast.push("Đã chép mật khẩu tạm", "ok"))}>
                Chép
              </button>
            </div>
          )}
        </div>
      </aside>

      {confirm === "disable" && (
        <Confirm
          title={`Khóa ${u.email}?`}
          danger
          confirm="Khóa tài khoản"
          body={
            <>
              <p>Người này bị đăng xuất khỏi mọi thiết bị và không đăng nhập được cho tới khi mở khóa. Tài liệu được giữ nguyên.</p>
              <input className="input" placeholder="Lý do (không bắt buộc)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            </>
          }
          onNo={() => setConfirm(null)}
          onYes={() => void run("Đã khóa tài khoản", () => post("status", { disabled: true, reason }), { disabled: true, disabledReason: reason || null })}
        />
      )}
      {confirm === "reset" && (
        <Confirm
          title="Đặt lại mật khẩu?"
          confirm="Tạo mật khẩu tạm"
          body={<p>Mật khẩu cũ hết hiệu lực ngay, người dùng bị đăng xuất. Hệ thống tạo mật khẩu tạm 12 ký tự để bạn gửi cho họ.</p>}
          onNo={() => setConfirm(null)}
          onYes={() =>
            void run("Đã đặt lại mật khẩu", async () => {
              const r = await post("reset-password", {});
              setTempPw((r as { temporaryPassword: string }).temporaryPassword);
            })
          }
        />
      )}
      {confirm === "admin" && (
        <Confirm
          title={`Cấp quyền quản trị cho ${u.email}?`}
          confirm="Cấp quyền"
          body={<p>Người này sẽ xem được mọi người dùng, tài liệu, thanh toán và thay đổi được gói, khóa tài khoản.</p>}
          onNo={() => setConfirm(null)}
          onYes={() => void run("Đã cấp quyền quản trị", () => post("role", { role: "ADMIN" }), { role: "ADMIN" })}
        />
      )}
      {confirm === "unadmin" && (
        <Confirm
          title="Gỡ quyền quản trị?"
          confirm="Gỡ quyền"
          body={<p>Người này trở về tài khoản thường, không vào được trang quản trị nữa.</p>}
          onNo={() => setConfirm(null)}
          onYes={() => void run("Đã gỡ quyền quản trị", () => post("role", { role: "USER" }), { role: "USER" })}
        />
      )}
      {confirm === "free" && (
        <Confirm
          title="Chuyển về gói Miễn phí?"
          confirm="Chuyển về Miễn phí"
          danger
          body={<p>Gói trả phí và ngày hết hạn bị bỏ ngay, không hoàn tiền tự động. File khách đang lưu được giữ thêm 30 ngày rồi tự xóa (khách nhận email nhắc).</p>}
          onNo={() => setConfirm(null)}
          onYes={() => void run("Đã chuyển về gói Miễn phí", () => post("plan", { plan: "free", planPeriod: "monthly" }), { plan: "free", planExpiresAt: null })}
        />
      )}
    </div>
  );
}

// ---------- documents ----------
function DocumentsTab() {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("live");
  const [page, setPage] = useState(1);
  const [del, setDel] = useState<ADoc | null>(null);
  const [view, setView] = useState<ADoc | null>(null);
  const { data, error, reload } = useList<Paged<"documents", ADoc>>("/admin/documents", { q: query, status, page });
  return (
    <div className="adm-stack">
      <form
        className="adm-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setQuery(q);
        }}
      >
        <input className="input" placeholder="Tìm theo tên file, mã tài liệu hoặc email chủ" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} aria-label="Lọc tài liệu">
          <option value="live">Đang lưu</option>
          <option value="guest">Của khách (chưa đăng ký)</option>
          <option value="gone">Đã xóa / hết hạn</option>
          <option value="">Tất cả</option>
        </select>
        <button className="btn btn-primary">Tìm</button>
      </form>
      {error && <div className="error">{error}</div>}
      <div className="card adm-table-wrap">
        <table className="table adm-table">
          <thead>
            <tr>
              <th>Tài liệu</th>
              <th>Chủ sở hữu</th>
              <th>Dung lượng</th>
              <th>Phiên bản / chữ ký</th>
              <th>Tải lên</th>
              <th>Tự xóa</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!data ? (
              <tr>
                <td colSpan={7}>
                  <div className="skeleton" style={{ height: 120 }} />
                </td>
              </tr>
            ) : data.documents.length === 0 ? (
              <tr>
                <td colSpan={7} className="adm-empty">
                  Không có tài liệu khớp bộ lọc.
                </td>
              </tr>
            ) : (
              data.documents.map((x) => {
                const gone = !!x.purgedAt || x.status !== "ACTIVE";
                return (
                  <tr key={x.id} className={gone ? "is-off" : ""}>
                    <td>
                      <div className="adm-user">
                        {gone ? (
                          <strong title={x.title || ""}>{x.title || x.publicId}</strong>
                        ) : (
                          <button type="button" className="adm-link" title={x.title || ""} onClick={() => setView(x)}>
                            {x.title || x.publicId}
                          </button>
                        )}
                        <span>{x.publicId}</span>
                      </div>
                    </td>
                    <td>{x.ownerEmail || <span className="muted">Khách</span>}</td>
                    <td>{bytes(x.sizeBytes)}</td>
                    <td>
                      {x.versions} / {x.signatures}
                      {x.signatures === 0 && <span className="adm-sign-state">{signState(x)}</span>}
                    </td>
                    <td>{dt(x.createdAt)}</td>
                    <td>{gone ? (x.status === "PURGED" ? "Đã xóa" : "Đã hết hạn") : dt(x.expiresAt)}</td>
                    <td>
                      {!gone && (
                        <div className="adm-row-actions">
                          <button className="btn btn-ghost btn-sm" onClick={() => setView(x)}>
                            Xem
                          </button>
                          <button className="btn btn-danger-ghost btn-sm" onClick={() => setDel(x)}>
                            Xóa
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {data && <Pager page={data.page} total={data.total} size={data.pageSize} onPage={setPage} />}
      {view && <DocPanel doc={view} onClose={() => setView(null)} />}
      {del && (
        <Confirm
          title="Xóa tài liệu này?"
          danger
          confirm="Xóa vĩnh viễn"
          body={
            <p>
              <b>{del.title || del.publicId}</b> và mọi phiên bản đã ký bị xóa khỏi máy chủ ngay, không khôi phục được. Link tài liệu sẽ báo không tìm thấy.
            </p>
          }
          onNo={() => setDel(null)}
          onYes={() =>
            void api(`/admin/documents/${encodeURIComponent(del.publicId)}`, { method: "DELETE" })
              .then(() => {
                toast.push("Đã xóa tài liệu", "ok");
                reload();
              })
              .catch((e) => toast.push(e.message, "err"))
              .finally(() => setDel(null))
          }
        />
      )}
    </div>
  );
}

type DocVersions = {
  publicId: string;
  title?: string | null;
  ownerEmail?: string | null;
  gone: boolean;
  versions: { version: number; sizeBytes: number; createdAt: string; signed: boolean; signer?: string | null; signedAt?: string | null }[];
};

function DocPanel({ doc, onClose }: { doc: ADoc; onClose: () => void }) {
  const { data, error } = useList<DocVersions>(`/admin/documents/${encodeURIComponent(doc.publicId)}/versions`, {});
  const [sel, setSel] = useState<number | null>(null);
  const latest = data?.versions.at(-1)?.version ?? null;
  const current = sel ?? latest;
  const fileUrl = (v: number, download = false) => `/api/v1/admin/documents/${encodeURIComponent(doc.publicId)}/file?v=${v}${download ? "&download=1" : ""}`;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="adm-drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="adm-drawer adm-drawer-wide" role="dialog" aria-modal="true" aria-label={`Tài liệu ${doc.title || doc.publicId}`}>
        <div className="adm-drawer-head">
          <div>
            <h2 className="h3">{doc.title || doc.publicId}</h2>
            <p className="tiny">
              {doc.ownerEmail || "Khách chưa đăng ký"}, tải lên {dt(doc.createdAt)}, tự xóa {dt(doc.expiresAt)}
            </p>
          </div>
          <button className="icon-btn dark" onClick={onClose} aria-label="Đóng">
            ×
          </button>
        </div>
        <p className="adm-privacy">
          <Icon name="shield" size={14} /> Tài liệu của khách. Mỗi lần mở hoặc tải về được ghi vào nhật ký quản trị.
        </p>
        {error && <div className="error">{error}</div>}
        {!data ? (
          <div className="skeleton" style={{ height: 200 }} />
        ) : (
          <>
            <ul className="adm-versions">
              {data.versions.map((v) => (
                <li key={v.version} className={current === v.version ? "on" : ""}>
                  <button type="button" className="adm-ver-main" onClick={() => setSel(v.version)}>
                    <span className={`adm-ver-ico ${v.signed ? "signed" : ""}`}>
                      <Icon name={v.signed ? "check" : "file"} size={15} />
                    </span>
                    <span className="adm-ver-text">
                      <strong>{v.version === 1 ? "Bản gốc tải lên" : `Bản đã ký${data.versions.length > 2 ? ` lần ${v.version - 1}` : ""}`}</strong>
                      <span>
                        {v.signer ? `${v.signer}, ` : ""}
                        {dt(v.signedAt || v.createdAt)}, {bytes(v.sizeBytes)}
                      </span>
                    </span>
                  </button>
                  <a className="btn btn-ghost btn-sm" href={fileUrl(v.version)} target="_blank" rel="noreferrer">
                    Mở tab mới
                  </a>
                  <a className="btn btn-ghost btn-sm" href={fileUrl(v.version, true)}>
                    <Icon name="download" size={14} /> Tải về
                  </a>
                </li>
              ))}
            </ul>
            {current != null && !data.gone && <iframe key={current} className="adm-pdf" title={`Xem trước phiên bản ${current}`} src={fileUrl(current)} />}
          </>
        )}
      </aside>
    </div>
  );
}

type Limits = {
  customFileQuota: number | null;
  customStorageMb: number | null;
  filesPerMonth: number | null;
  quotaUsed: number;
  storageUsedBytes: number;
  storageLimitBytes: number | null;
  keepsFiles: boolean;
  filesDeleteAfter: string | null;
};

/** Custom limits for customers who need more than Pro (sold by contact). */
function LimitsSection({ userId }: { userId: string }) {
  const toast = useToast();
  const [l, setL] = useState<Limits | null>(null);
  const [files, setFiles] = useState("");
  const [gb, setGb] = useState("");
  const [busy, setBusy] = useState(false);
  const path = `/admin/users/${encodeURIComponent(userId)}/limits`;

  const fill = (x: Limits) => {
    setL(x);
    setFiles(x.customFileQuota == null ? "" : String(x.customFileQuota));
    setGb(x.customStorageMb == null ? "" : String(Math.round((x.customStorageMb / 1024) * 10) / 10));
  };
  useEffect(() => {
    api<Limits>(path).then(fill).catch(() => setL(null));
  }, [path]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        fileQuota: files.trim() === "" ? null : Math.max(0, Math.round(Number(files))),
        storageMb: gb.trim() === "" ? null : Math.max(0, Math.round(Number(gb.replace(",", ".")) * 1024)),
      };
      fill(await api<Limits>(path, { method: "POST", body: JSON.stringify(body) }));
      toast.push("Đã lưu hạn mức riêng", "ok");
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Lỗi", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="adm-section" onSubmit={save}>
      <h3>Hạn mức</h3>
      {l ? (
        <p className="tiny">
          Đang áp dụng: {l.filesPerMonth ?? "—"} file/tháng (đã ký {l.quotaUsed}),{" "}
          {l.storageLimitBytes ? `lưu trữ ${formatBytes(l.storageUsedBytes)} / ${formatBytes(l.storageLimitBytes)}` : `${formatBytes(l.storageUsedBytes)} đang lưu, tự xóa sau 2 ngày`}
          {l.filesDeleteAfter ? `. Gói đã hết hạn, file bị xóa ngày ${d(l.filesDeleteAfter)}` : ""}.
        </p>
      ) : (
        <div className="skeleton" style={{ height: 18 }} />
      )}
      <div className="adm-form-grid">
        <label>
          File mỗi tháng (riêng)
          <input className="input" type="number" min={0} value={files} onChange={(e) => setFiles(e.target.value)} placeholder="Theo gói" />
        </label>
        <label>
          Dung lượng GB (riêng)
          <input className="input" inputMode="decimal" value={gb} onChange={(e) => setGb(e.target.value)} placeholder="Theo gói" />
        </label>
      </div>
      <p className="tiny">Để trống là dùng mặc định của gói. Dung lượng chỉ áp dụng khi khách đang ở gói trả phí.</p>
      <button className="btn btn-ghost btn-sm" disabled={busy}>
        Lưu hạn mức
      </button>
    </form>
  );
}

// ---------- payments ----------
function PaymentsTab() {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const { data, error, reload } = useList<Paged<"payments", APay> & { sumVnd: number }>("/admin/payments", { q: query, page });
  const [f, setF] = useState({ user: "", plan: "pro", planPeriod: "monthly", months: 1, method: "bank_transfer", reference: "", note: "" });
  const [amount, setAmount] = useState(priceFor("pro", "monthly", 1));
  useEffect(() => setAmount(priceFor(f.plan, f.planPeriod, f.months)), [f.plan, f.planPeriod, f.months]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ planExpiresAt: string }>("/admin/payments", { method: "POST", body: JSON.stringify({ ...f, amountVnd: amount }) });
      toast.push(`Đã ghi nhận. Gói hết hạn ${d(r.planExpiresAt)}`, "ok");
      setAdding(false);
      setF((x) => ({ ...x, user: "", reference: "", note: "" }));
      reload();
    } catch (err) {
      toast.push(err instanceof Error ? err.message : "Lỗi", "err");
    }
  }

  return (
    <div className="adm-stack">
      <BankAttention onResolved={reload} />
      <div className="adm-filters">
        <form
          className="adm-filters-inner"
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setQuery(q);
          }}
        >
          <input className="input" placeholder="Tìm theo email hoặc mã giao dịch" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn btn-ghost">Tìm</button>
        </form>
        <button className="btn btn-primary" onClick={() => setAdding((v) => !v)}>
          <Icon name="crown" size={15} /> Ghi nhận thanh toán
        </button>
      </div>
      {adding && (
        <form className="card card-pad adm-section" onSubmit={submit}>
          <h3>Ghi nhận thanh toán mới</h3>
          <div className="adm-form-grid four">
            <label className="span2">
              Email khách
              <input className="input" type="email" required value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} placeholder="ketoan@congty.vn" />
            </label>
            <label>
              Gói
              <select className="input" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>
                {PLANS.filter((p) => p.id !== "free").map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Chu kỳ
              <select className="input" value={f.planPeriod} onChange={(e) => setF({ ...f, planPeriod: e.target.value, months: e.target.value === "yearly" ? 12 : 1 })}>
                <option value="monthly">Theo tháng</option>
                <option value="yearly">Theo năm</option>
              </select>
            </label>
            <label>
              Số tháng
              <input className="input" type="number" min={1} max={60} value={f.months} onChange={(e) => setF({ ...f, months: Math.max(1, Math.min(60, Number(e.target.value) || 1)) })} />
            </label>
            <label>
              Số tiền (đ)
              <input className="input" type="number" min={0} step={1000} value={amount} onChange={(e) => setAmount(Math.max(0, Number(e.target.value) || 0))} />
            </label>
            <label>
              Hình thức
              <select className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
                {Object.entries(METHODS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Mã giao dịch
              <input className="input" value={f.reference} maxLength={120} onChange={(e) => setF({ ...f, reference: e.target.value })} />
            </label>
            <label className="span4">
              Ghi chú
              <input className="input" value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="VD: xuất hóa đơn cho công ty ABC" />
            </label>
          </div>
          <div className="adm-actions-row">
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>
              Hủy
            </button>
            <button className="btn btn-primary">Ghi nhận {formatVnd(amount)} và gia hạn gói</button>
          </div>
        </form>
      )}
      {error && <div className="error">{error}</div>}
      {data && (
        <p className="adm-sum">
          Tổng cộng <b>{formatVnd(data.sumVnd)}</b> từ {data.total} giao dịch{query && " khớp tìm kiếm"}.
        </p>
      )}
      <div className="card adm-table-wrap">
        <table className="table adm-table">
          <thead>
            <tr>
              <th>Ngày</th>
              <th>Khách</th>
              <th>Gói</th>
              <th className="num">Số tiền</th>
              <th>Hình thức</th>
              <th>Mã giao dịch / ghi chú</th>
              <th>Người ghi</th>
            </tr>
          </thead>
          <tbody>
            {!data ? (
              <tr>
                <td colSpan={7}>
                  <div className="skeleton" style={{ height: 120 }} />
                </td>
              </tr>
            ) : data.payments.length === 0 ? (
              <tr>
                <td colSpan={7} className="adm-empty">
                  Chưa có thanh toán nào được ghi nhận.
                </td>
              </tr>
            ) : (
              data.payments.map((p) => (
                <tr key={p.id}>
                  <td>{dt(p.paidAt)}</td>
                  <td>{p.userEmail}</td>
                  <td>
                    {planName(p.plan)}, {p.months} tháng
                  </td>
                  <td className="num">{formatVnd(p.amountVnd)}</td>
                  <td>{ALL_METHODS[p.method] || p.method}</td>
                  <td>
                    <div className="adm-user">
                      <span>{p.reference || "—"}</span>
                      {p.note && <span>{p.note}</span>}
                    </div>
                  </td>
                  <td>{p.createdBy}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pager page={data.page} total={data.total} size={data.pageSize} onPage={setPage} />}
    </div>
  );
}

type BankTx = {
  id: number;
  sepayId: string;
  gateway?: string | null;
  accountNumber?: string | null;
  amountVnd: number;
  content?: string | null;
  code?: string | null;
  referenceCode?: string | null;
  transactionDate?: string | null;
  status: string;
  orderId?: string | null;
  note?: string | null;
  receivedAt: string;
  orderUserEmail?: string | null;
};

const JOB_ERRORS: Record<string, string> = {
  APP_OUTDATED: "app cũ, cần cập nhật",
  JOB_EXPIRED: "phiên ký hết hạn",
  PLAN_QUOTA_REACHED: "hết lượt ký của gói",
  STORAGE_FULL: "hết dung lượng",
  FILE_TOO_LARGE: "file ký quá lớn",
  COMPLETE_FAILED: "server không nhận file đã ký",
};

/** Why a document has no signed copy yet, from its last signing attempt. */
function signState(x: { jobs?: number; lastJobStatus?: string | null; lastJobError?: string | null; appOpenedAt?: string | null }) {
  if (!x.jobs) return "Chưa bấm Ký";
  if (x.lastJobError) return `Lỗi: ${JOB_ERRORS[x.lastJobError] || x.lastJobError}`;
  if (!x.appOpenedAt) return x.lastJobStatus === "EXPIRED" ? "App không mở, phiên hết hạn" : "Đã bấm Ký, app chưa mở";
  return "App đã mở, chưa ký xong";
}

const TX_STATUS: Record<string, string> = {
  unmatched: "Không có mã đơn",
  foreign: "Không phải của PDFSign",
  underpaid: "Chuyển thiếu",
  duplicate_order: "Đơn đã thanh toán",
  wrong_account: "Sai tài khoản nhận",
};

/** Bank transfers SePay reported that could not activate a plan on their own. */
function BankAttention({ onResolved }: { onResolved: () => void }) {
  const toast = useToast();
  const { data, reload } = useList<{ transactions: BankTx[]; total: number }>("/admin/bank-transactions", { status: "attention" });
  const [open, setOpen] = useState<BankTx | null>(null);
  const [f, setF] = useState({ user: "", plan: "pro", planPeriod: "monthly", months: 1, note: "" });
  const [busy, setBusy] = useState(false);
  if (!data || data.total === 0) return null;

  function start(t: BankTx) {
    setOpen(t);
    setF({ user: t.orderUserEmail || "", plan: "pro", planPeriod: "monthly", months: 1, note: "" });
  }

  async function resolve(action: "assign" | "ignore") {
    if (!open) return;
    setBusy(true);
    try {
      const body = action === "assign" ? { action, ...f } : { action, note: f.note || undefined };
      const r = await api<{ planExpiresAt?: string }>(`/admin/bank-transactions/${open.id}/resolve`, { method: "POST", body: JSON.stringify(body) });
      toast.push(action === "assign" ? `Đã gán, gói hết hạn ${d(r.planExpiresAt)}` : "Đã bỏ qua giao dịch", "ok");
      setOpen(null);
      reload();
      onResolved();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Lỗi", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card card-pad adm-section adm-bank">
      <h3>
        <Icon name="bank" size={16} /> Giao dịch ngân hàng cần xử lý ({data.total})
      </h3>
      <p className="tiny">Tiền đã vào tài khoản nhưng hệ thống chưa tự bật gói. Gán cho đúng khách hoặc bỏ qua nếu đã hoàn tiền.</p>
      <div className="adm-table-wrap">
        <table className="table adm-table">
          <thead>
            <tr>
              <th>Thời gian</th>
              <th className="num">Số tiền</th>
              <th>Nội dung chuyển khoản</th>
              <th>Lý do</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.transactions.map((t) => (
              <tr key={t.id}>
                <td>{t.transactionDate || dt(t.receivedAt)}</td>
                <td className="num">{formatVnd(t.amountVnd)}</td>
                <td>
                  <div className="adm-user">
                    <span>{t.content || "—"}</span>
                    <span>
                      {t.gateway}{t.referenceCode ? `, mã ${t.referenceCode}` : ""}
                    </span>
                  </div>
                </td>
                <td>
                  <div className="adm-user">
                    <span>{TX_STATUS[t.status] || t.status}</span>
                    {t.note && <span>{t.note}</span>}
                  </div>
                </td>
                <td>
                  <button className="btn btn-ghost btn-sm" onClick={() => start(t)}>
                    Xử lý
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Xử lý giao dịch" onMouseDown={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div className="card card-pad modal" style={{ width: "min(520px, 100%)" }}>
            <h3 className="h3">Xử lý giao dịch {formatVnd(open.amountVnd)}</h3>
            <p className="tiny" style={{ margin: "6px 0 14px" }}>
              Nội dung: {open.content || "—"}
            </p>
            <div className="adm-form-grid">
              <label className="span2">
                Gán cho khách (email)
                <input className="input" type="email" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} placeholder="khach@congty.vn" />
              </label>
              <label>
                Gói
                <select className="input" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>
                  {PLANS.filter((p) => p.id !== "free").map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Số tháng
                <input className="input" type="number" min={1} max={60} value={f.months} onChange={(e) => setF({ ...f, months: Math.max(1, Math.min(60, Number(e.target.value) || 1)), planPeriod: Number(e.target.value) >= 12 ? "yearly" : "monthly" })} />
              </label>
              <label className="span2">
                Ghi chú
                <input className="input" value={f.note} maxLength={300} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="VD: khách gọi xác nhận, đã hoàn tiền…" />
              </label>
            </div>
            <div className="adm-actions-row">
              <button className="btn btn-ghost" disabled={busy} onClick={() => void resolve("ignore")}>
                Bỏ qua
              </button>
              <button className="btn btn-primary" disabled={busy || !f.user} onClick={() => void resolve("assign")}>
                Gán và gia hạn gói
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------- audit ----------
function describe(a: AAudit) {
  const x = a.detail || {};
  switch (a.action) {
    case "user.plan":
    case "plan.expired":
      return `${planName(String(x.from ?? ""))} → ${planName(String(x.to ?? ""))}${x.expiresAt ? `, hết hạn ${d(String(x.expiresAt))}` : ""}`;
    case "user.role":
      return `${x.from === "ADMIN" ? "Quản trị" : "Người dùng"} → ${x.to === "ADMIN" ? "Quản trị" : "Người dùng"}`;
    case "user.disable":
      return x.reason ? `Lý do: ${x.reason}` : "";
    case "document.view":
      return `Phiên bản ${x.version}${x.download ? ", tải về" : ""}`;
    case "payment.create":
      return `${formatVnd(Number(x.amountVnd || 0))}, ${planName(String(x.plan ?? ""))} ${x.months} tháng, hết hạn ${d(String(x.expiresAt ?? ""))}`;
    default:
      return "";
  }
}

function AuditTab() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const { data, error } = useList<Paged<"entries", AAudit>>("/admin/audit", { q: query, page });
  return (
    <div className="adm-stack">
      <form
        className="adm-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          setQuery(q);
        }}
      >
        <input className="input" placeholder="Tìm theo người thực hiện hoặc đối tượng" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary">Tìm</button>
      </form>
      {error && <div className="error">{error}</div>}
      <div className="card adm-table-wrap">
        <table className="table adm-table">
          <thead>
            <tr>
              <th>Thời điểm</th>
              <th>Người thực hiện</th>
              <th>Thao tác</th>
              <th>Đối tượng</th>
              <th>Chi tiết</th>
            </tr>
          </thead>
          <tbody>
            {!data ? (
              <tr>
                <td colSpan={5}>
                  <div className="skeleton" style={{ height: 120 }} />
                </td>
              </tr>
            ) : data.entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="adm-empty">
                  Chưa có thao tác quản trị nào.
                </td>
              </tr>
            ) : (
              data.entries.map((a) => (
                <tr key={a.id}>
                  <td>{dt(a.at)}</td>
                  <td>
                    <div className="adm-user">
                      <span>{a.actor === "system" ? "Hệ thống" : a.actor === "admin-token" ? "Script (ADMIN_TOKEN)" : a.actor}</span>
                      {a.ip && <span>{a.ip}</span>}
                    </div>
                  </td>
                  <td>{ACTIONS[a.action] || a.action}</td>
                  <td>{a.targetLabel || "—"}</td>
                  <td className="adm-detail">{describe(a)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {data && <Pager page={data.page} total={data.total} size={data.pageSize} onPage={setPage} />}
    </div>
  );
}
