import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import Icon from "../components/Icon";
import PdfPages, { PageBox } from "../components/PdfPages";
import {
  daysUntil,
  DOC_TYPES,
  Envelope,
  ENV_STATUS,
  isContract,
  METHOD_LABEL,
  SIGN_BASE,
  SIGNER_COLORS,
  SIGNER_STATUS,
  vnd,
  withParty,
  vnDate,
  vnDateTime,
} from "../envelopes";
import { useToast } from "../toast";
import "../envelopes.css";

type ListResp = { envelopes: Envelope[]; total: number; hasMore: boolean; plan: string; freeMonthlyLimit: number; usedThisMonth: number };
const PAGE = 50;

const TABS = [
  { id: "all", label: "Tất cả" },
  { id: "in_progress", label: "Đang chờ ký" },
  { id: "completed", label: "Đã ký xong" },
  { id: "expiring", label: "Sắp hết hiệu lực" },
  { id: "other", label: "Từ chối, hủy, hết hạn ký" },
] as const;

export default function EnvelopesPage() {
  const { id } = useParams();
  return id ? <EnvelopeDetail id={id} /> : <Register />;
}

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv(list: Envelope[]) {
  const head = ["Số", "Loại", "Tên văn bản", "Đối tác", "Giá trị (đ)", "Ngày hiệu lực", "Hiệu lực đến", "Trạng thái", "Người ký", "Ngày gửi", "Ngày ký xong", "Mã xác minh"];
  const rows = list.map((e) => [
    e.docNumber,
    e.docTypeLabel,
    e.title,
    e.counterparty,
    e.valueVnd,
    vnDate(e.effectiveDate),
    vnDate(e.expiryDate),
    ENV_STATUS[e.status].label,
    e.signers.map((s) => withParty(s.org ? `${s.name} (${s.org})` : s.name, s.party)).join("; "),
    vnDate(e.createdAt),
    vnDate(e.completedAt),
    e.verifyCode,
  ]);
  // BOM so Excel reads UTF-8 Vietnamese correctly.
  const csv = "﻿" + [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `so-van-ban-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Register() {
  const [data, setData] = useState<ListResp | null>(null);
  const [drafts, setDrafts] = useState<{ id: string; title: string; updatedAt: string }[]>([]);
  useEffect(() => {
    api<{ drafts: { id: string; title: string; updatedAt: string }[] }>("/envelope-drafts")
      .then((r) => setDrafts(r.drafts))
      .catch(() => undefined);
  }, []);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("all");
  const [type, setType] = useState("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const t = window.setTimeout(() => setQuery(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  const [more, setMore] = useState(false);
  const toast = useToast();

  function params(limit: number, offset: number) {
    const p = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (tab !== "all") p.set("status", tab);
    if (type) p.set("type", type);
    if (query) p.set("q", query);
    return p;
  }

  useEffect(() => {
    api<ListResp>(`/envelopes?${params(PAGE, 0)}`)
      .then(setData)
      .catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, type, query]);

  async function toggleMute(env: Envelope, muted: boolean) {
    try {
      await api(`/envelopes/${env.id}/reminder`, { method: "PATCH", body: JSON.stringify({ muted }) });
      setData((d) => (d ? { ...d, envelopes: d.envelopes.map((x) => (x.id === env.id ? { ...x, reminderMuted: muted } : x)) } : d));
      toast.push(muted ? "Đã tắt nhắc" : "Đã bật nhắc", "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Lỗi", "err");
    }
  }

  async function loadMore() {
    if (!data) return;
    setMore(true);
    try {
      const next = await api<ListResp>(`/envelopes?${params(PAGE, data.envelopes.length)}`);
      setData({ ...next, envelopes: [...data.envelopes, ...next.envelopes.filter((e) => !data.envelopes.some((x) => x.id === e.id))] });
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Không tải thêm được", "err");
    } finally {
      setMore(false);
    }
  }

  /** Excel gets everything that matches the filters, not just the rows on screen. */
  async function exportAll() {
    try {
      const all = data && !data.hasMore ? data : await api<ListResp>(`/envelopes?${params(500, 0)}`);
      exportCsv(all.envelopes);
      if (all.hasMore) toast.push("File Excel chứa 500 văn bản mới nhất. Lọc theo loại hoặc tìm kiếm để xuất phần còn lại.", "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Không xuất được", "err");
    }
  }

  const filtered = tab !== "all" || type || query;
  const free = data?.plan === "free";
  const freeLeft = data ? Math.max(0, data.freeMonthlyLimit - data.usedThisMonth) : 0;
  const list = data?.envelopes ?? [];

  return (
    <div className="env">
      <div className="env-head">
        <div>
          <h1 className="h1">Sổ văn bản</h1>
          <p className="lead">Hợp đồng, phụ lục, báo giá và biên bản gửi đối tác ký. Mỗi văn bản có số, mã QR xác minh và chứng từ ký.</p>
        </div>
        <Link className="btn btn-primary" to={`${SIGN_BASE}/moi`}>
          <Icon name="send" size={16} /> Gửi văn bản ký
        </Link>
      </div>
      {free && (
        <p className="env-plan-note">
          Gói Miễn phí gửi được {data?.freeMonthlyLimit} văn bản ký mỗi tháng, tháng này còn {freeLeft}. File đã ký được giữ 30 ngày. <Link to="/settings">Nâng cấp Pro</Link> để gửi theo số file của gói và lưu lâu dài.
        </p>
      )}
      {error && <div className="error">{error}</div>}

      {drafts.length > 0 && (
        <section className="env-drafts" aria-label="Bản nháp">
          <h2>Bản nháp đang soạn</h2>
          <ul>
            {drafts.map((d) => (
              <li key={d.id}>
                <Link to={`${SIGN_BASE}/moi?draft=${d.id}`}>
                  <strong>{d.title || "Văn bản chưa đặt tên"}</strong>
                  <span>Sửa lần cuối {new Date(d.updatedAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}</span>
                </Link>
                <Link className="btn btn-ghost btn-sm" to={`${SIGN_BASE}/moi?draft=${d.id}`}>
                  Soạn tiếp
                </Link>
                <button
                  type="button"
                  className="linkish doc-del"
                  onClick={() =>
                    api(`/envelope-drafts/${d.id}`, { method: "DELETE" })
                      .then(() => setDrafts((l) => l.filter((x) => x.id !== d.id)))
                      .catch((e) => toast.push(e instanceof Error ? e.message : "Không xóa được", "err"))
                  }
                >
                  Xóa nháp
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data && list.length === 0 && !filtered ? (
        <EmptyState />
      ) : (
        <>
          <div className="env-filters">
            <div className="env-tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
            <div className="env-filter-row">
              <input className="input" type="search" aria-label="Tìm văn bản" placeholder="Tìm theo số, tên, đối tác" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input" aria-label="Loại văn bản" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">Mọi loại</option>
                {DOC_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost" disabled={!list.length} onClick={() => void exportAll()}>
                <Icon name="download" size={15} /> Xuất Excel
              </button>
            </div>
          </div>
          <div className="env-list">
            {!data ? (
              [0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 76, marginBottom: 10 }} />)
            ) : list.length === 0 ? (
              <p className="muted env-none">Không có văn bản nào khớp.</p>
            ) : (
              list.map((e) => <EnvelopeRow key={e.id} env={e} onMute={(muted) => void toggleMute(e, muted)} />)
            )}
          </div>
          {data && list.length > 0 && (
            <div className="env-more">
              <span className="muted">
                Đang hiện {list.length}/{data.total} văn bản
              </span>
              {data.hasMore && (
                <button type="button" className="btn btn-ghost" disabled={more} onClick={() => void loadMore()}>
                  {more ? "Đang tải…" : "Xem thêm"}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ExpiryTag({ date, onlyNear, muted }: { date?: string | null; onlyNear?: boolean; muted?: boolean }) {
  const d = daysUntil(date);
  if (d == null) return null;
  if (d < 0) return <span className="env-exp is-past">{onlyNear ? "Đã hết hiệu lực" : `Hết hiệu lực ${vnDate(date)}`}</span>;
  if (d <= 30) return <span className={`env-exp ${muted ? "is-muted" : "is-soon"}`}>Còn {d} ngày</span>;
  return onlyNear ? null : <span className="env-exp">Hiệu lực đến {vnDate(date)}</span>;
}

/** Small bell on a "Còn N ngày" row: switches the expiry reminder off/on. */
function MuteBell({ muted, onToggle }: { muted: boolean; onToggle: () => void }) {
  const label = muted ? "Bật nhắc" : "Tắt nhắc";
  return (
    <button
      type="button"
      className={`env-bell${muted ? " is-off" : ""}`}
      aria-label={label}
      aria-pressed={muted}
      title={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon name={muted ? "bellOff" : "bell"} size={14} />
    </button>
  );
}

function EnvelopeRow({ env, onMute }: { env: Envelope; onMute: (muted: boolean) => void }) {
  const left = daysUntil(env.expiryDate);
  const near = env.status === "completed" && left != null && left >= 0 && left <= 30;
  const st = ENV_STATUS[env.status];
  const waitingOn = env.status === "in_progress" ? env.signers.find((s) => s.status === "pending") : null;
  return (
    <Link to={`${SIGN_BASE}/${env.id}`} className="env-row">
      <div className="env-row-main">
        <span className="env-row-num">
          {env.docNumber || env.docTypeLabel}
          {env.docNumber && <small>{env.docTypeLabel}</small>}
        </span>
        <strong>{env.title}</strong>
        <span className="muted">
          {env.counterparty ? `${env.counterparty}, ` : ""}gửi {vnDate(env.createdAt)}
          {waitingOn ? `, đang chờ ${waitingOn.name}` : env.completedAt ? `, xong ${vnDate(env.completedAt)}` : ""}
          {(env.files ?? 1) > 1 ? `, ${env.files} file` : ""}
        </span>
      </div>
      <div className="env-row-side">
        {isContract(env.docType) && env.valueVnd != null && <span className="env-row-val">{vnd(env.valueVnd)}</span>}
        {env.status === "completed" &&
          (near ? (
            <span className="env-exp-row">
              <ExpiryTag date={env.expiryDate} muted={env.reminderMuted} />
              <MuteBell muted={!!env.reminderMuted} onToggle={() => onMute(!env.reminderMuted)} />
            </span>
          ) : (
            <ExpiryTag date={env.expiryDate} />
          ))}
      </div>
      <div className="env-row-signers" aria-label={`${env.signedCount}/${env.signers.length} người đã ký`}>
        {env.signers.map((s) => (
          <span
            key={s.id}
            className={`env-dot is-${s.status}`}
            style={{ ["--c" as string]: SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length] }}
            title={`${withParty(s.name, s.party)}${s.org ? ` (${s.org})` : ""}: ${SIGNER_STATUS[s.status]}`}
          >
            {s.status === "signed" ? <Icon name="check" size={12} /> : s.order}
          </span>
        ))}
      </div>
      <span className={`badge badge-${st.tone}`}>{st.label}</span>
    </Link>
  );
}

function EmptyState() {
  return (
    <div className="card env-empty">
      <h2 className="h3">Ký hợp đồng và biên bản với đối tác, không cần gặp mặt</h2>
      <ol>
        <li>
          <b>Tải file PDF</b> của bạn lên, chọn loại văn bản. PDFSign tự đánh số và in mã QR xác minh lên file.
        </li>
        <li>
          <b>Thêm người ký</b> lần lượt hoặc cùng lúc, ký thay mặt công ty nào, và đặt ô chữ ký cho từng người.
        </li>
        <li>
          <b>PDFSign gửi email mời ký</b> lần lượt, nhắc khi chậm, gửi bản đã ký kèm chứng từ ký cho tất cả khi xong, và nhắc bạn trước khi hợp đồng hết hạn.
        </li>
      </ol>
      <Link className="btn btn-primary" to={`${SIGN_BASE}/moi`}>
        Gửi văn bản ký đầu tiên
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
  const [fileIdx, setFileIdx] = useState(0);
  const [editing, setEditing] = useState<{ id: string; name: string; email: string } | null>(null);
  const [editExpiry, setEditExpiry] = useState(false);
  const [expiryDraft, setExpiryDraft] = useState("");

  const load = useCallback(() => {
    api<Envelope>(`/envelopes/${id}`)
      .then(setEnv)
      .catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => setFileIdx(0), [id]);
  // Keep the page fresh while someone is signing.
  useEffect(() => {
    if (env?.status !== "in_progress") return;
    const t = window.setInterval(() => !document.hidden && load(), 15000);
    return () => window.clearInterval(t);
  }, [env?.status, load]);

  const files = env?.documents ?? [];
  const file = files[fileIdx];
  const boxes: PageBox[] = useMemo(
    () =>
      (env?.signers ?? []).flatMap((s) =>
        s.boxes
          .filter((b) => (b.doc ?? 0) === fileIdx)
          .map((b, i) => ({
            key: `${s.id}-${i}`,
            page: b.page,
            rect: b.rectPct,
            color: SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length],
            label: withParty(s.name, s.party),
          })),
      ),
    [env, fileIdx],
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

  async function saveExpiry(date: string | null) {
    await act(date ? "Đã lưu ngày hiệu lực" : "Đã xóa ngày hiệu lực", () =>
      api(`/envelopes/${id}/expiry`, { method: "PATCH", body: JSON.stringify({ expiryDate: date }) }),
    );
    setEditExpiry(false);
  }

  async function copy(text: string, msg: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.push(msg, "ok");
    } catch {
      toast.push("Không sao chép được", "err");
    }
  }

  async function copyLink(signerId: string) {
    try {
      const r = await api<{ link: string }>(`/envelopes/${id}/signers/${signerId}/link`);
      await copy(r.link, "Đã sao chép link ký. Gửi qua Zalo hoặc tin nhắn cho đúng người này.");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Không sao chép được", "err");
    }
  }

  if (error) return <div className="error">{error}</div>;
  if (!env) return <div className="skeleton" style={{ height: 360 }} />;
  const st = ENV_STATUS[env.status];
  const fileUrl = file?.publicId ? `/api/v1/envelopes/${env.id}/file?doc=${file.position}&v=${file.version}` : null;
  const contract = isContract(env.docType);
  const root = env.parent ?? (env.related?.length ? { id: env.id, title: env.title, docNumber: env.docNumber, docTypeLabel: env.docTypeLabel, status: env.status, createdAt: env.createdAt } : null);
  const kit = root ? [root, ...(env.related ?? []).filter((r) => r.id !== root.id)] : [];

  return (
    <div className="env env-detail">
      <Link to={SIGN_BASE} className="env-back">
        ← Sổ văn bản
      </Link>
      <div className="env-head">
        <div>
          <p className="env-kicker">
            {env.docTypeLabel}
            {env.docNumber ? ` số ${env.docNumber}` : ""}
          </p>
          <h1 className="h1">{env.title}</h1>
          <p className="lead">
            <span className={`badge badge-${st.tone}`}>{st.label}</span> Gửi {vnDateTime(env.createdAt)}
            {env.status === "in_progress" && `, hạn ký ${vnDate(env.expiresAt)}`}
            {env.completedAt && `, ký xong ${vnDateTime(env.completedAt)}`}
          </p>
        </div>
        <div className="env-actions">
          {fileUrl && (
            <a className="btn btn-ghost" href={`/api/v1/envelopes/${env.id}/file?doc=${file.position}&download=1`}>
              <Icon name="download" size={15} /> Tải file
            </a>
          )}
          {(files.length > 1 || kit.length > 1) && (
            <a className="btn btn-ghost" href={`/api/v1/envelopes/${env.id}/zip`}>
              <Icon name="download" size={15} /> {kit.length > 1 ? "Tải cả bộ hồ sơ (.zip)" : "Tải tất cả (.zip)"}
            </a>
          )}
          <Link className="btn btn-ghost" to={`${SIGN_BASE}/${env.id}/chung-tu`}>
            <Icon name="shield" size={15} /> Chứng từ ký
          </Link>
          {env.status === "in_progress" && (
            <>
              <button className="btn btn-ghost" disabled={busy} onClick={() => void act("Đã gửi lại email nhắc ký", () => api(`/envelopes/${env.id}/remind`, { method: "POST" }))}>
                Nhắc ký
              </button>
              <button className="btn btn-danger-ghost" disabled={busy} onClick={() => setConfirmCancel(true)}>
                Hủy văn bản
              </button>
            </>
          )}
        </div>
      </div>
      {env.message && <p className="env-message">{env.message}</p>}

      <div className="env-detail-grid">
        <div className="env-side">
          <section className="card card-pad env-facts" aria-label="Thông tin văn bản">
            <dl>
              {env.counterparty && (
                <div>
                  <dt>Đối tác</dt>
                  <dd>{env.counterparty}</dd>
                </div>
              )}
              {contract && env.valueVnd != null && (
                <div>
                  <dt>Giá trị</dt>
                  <dd>{vnd(env.valueVnd)}</dd>
                </div>
              )}
              {env.effectiveDate && (
                <div>
                  <dt>Hiệu lực từ</dt>
                  <dd>{vnDate(env.effectiveDate)}</dd>
                </div>
              )}
              {contract && (
                <div>
                  <dt>Hiệu lực đến</dt>
                  <dd>
                    {editExpiry ? (
                      <span className="env-exp-edit">
                        <input
                          type="date"
                          className="input"
                          aria-label="Hiệu lực đến"
                          value={expiryDraft}
                          min={env.effectiveDate ?? undefined}
                          disabled={busy}
                          onChange={(e) => setExpiryDraft(e.target.value)}
                        />
                        <button type="button" className="linkish tiny" disabled={busy || !expiryDraft} onClick={() => void saveExpiry(expiryDraft)}>
                          Lưu
                        </button>
                        <button type="button" className="linkish tiny" onClick={() => setEditExpiry(false)}>
                          Hủy
                        </button>
                      </span>
                    ) : env.expiryDate ? (
                      <>
                        {vnDate(env.expiryDate)} <ExpiryTag date={env.expiryDate} onlyNear muted={env.reminderMuted} />
                        <button
                          type="button"
                          className="linkish tiny"
                          disabled={busy}
                          onClick={() => {
                            setExpiryDraft(env.expiryDate ?? "");
                            setEditExpiry(true);
                          }}
                        >
                          Sửa
                        </button>
                        <button type="button" className="linkish tiny" disabled={busy} onClick={() => void saveExpiry(null)}>
                          Xóa
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="linkish tiny"
                        disabled={busy}
                        onClick={() => {
                          setExpiryDraft("");
                          setEditExpiry(true);
                        }}
                      >
                        Thêm ngày
                      </button>
                    )}
                  </dd>
                </div>
              )}
              {contract && env.expiryDate && (
                <div>
                  <label className="env-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      checked={!env.reminderMuted}
                      disabled={busy}
                      onChange={(e) =>
                        void act(e.target.checked ? "Đã bật nhắc" : "Đã tắt nhắc", () =>
                          api(`/envelopes/${env.id}/reminder`, { method: "PATCH", body: JSON.stringify({ muted: !e.target.checked }) }),
                        )
                      }
                    />
                    <span>Nhắc trước khi hết hiệu lực</span>
                  </label>
                </div>
              )}
              {env.verifyUrl && (
                <div>
                  <dt>Mã xác minh</dt>
                  <dd>
                    <a href={env.verifyUrl} target="_blank" rel="noreferrer">
                      {env.verifyCode}
                    </a>{" "}
                    <button type="button" className="linkish tiny" onClick={() => void copy(env.verifyUrl!, "Đã sao chép link xác minh")}>
                      Sao chép link
                    </button>
                  </dd>
                </div>
              )}
            </dl>
          </section>

          <section className="card card-pad env-timeline" aria-label="Người ký">
            <h2 className="h3">{env.signingMode === "parallel" ? "Người ký, ký cùng lúc" : "Người ký, theo thứ tự"}</h2>
            <ol>
              {env.signers.map((s) => {
                const color = SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length];
                return (
                  <li key={s.id} className={`is-${s.status}`} style={{ ["--c" as string]: color }}>
                    <span className="env-step">{s.status === "signed" ? <Icon name="check" size={14} /> : s.order}</span>
                    <div className="env-step-body">
                      <div className="env-step-top">
                        <strong>
                          {s.party && <span className="env-party-tag">{s.party}</span>}
                          {s.name}
                        </strong>
                        <span className={`env-chip is-${s.status}`}>{SIGNER_STATUS[s.status]}</span>
                      </div>
                      {(s.org || s.jobTitle) && (
                        <span className="env-step-org">
                          {[s.jobTitle, s.org].filter(Boolean).join(", ")}
                          {s.taxCode ? `, MST ${s.taxCode}` : ""}
                        </span>
                      )}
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
                      {(s.status === "pending" || s.status === "waiting") && env.status === "in_progress" && (
                        <button type="button" className="linkish env-copy" onClick={() => setEditing({ id: s.id, name: s.name, email: s.email })}>
                          Sửa tên, email người ký
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            {!!env.cc?.length && (
              <p className="tiny env-cc-list">
                Nhận bản sao khi ký xong: {env.cc.map((c) => (c.name && c.name !== c.email ? `${c.name} (${c.email})` : c.email)).join(", ")}
              </p>
            )}
          </section>

          <section className="card card-pad env-kit" aria-label="Bộ hồ sơ">
            <h2 className="h3">Bộ hồ sơ</h2>
            {kit.length ? (
              <ul>
                {kit.map((k) => (
                  <li key={k.id} className={k.id === env.id ? "is-here" : ""}>
                    {k.id === env.id ? (
                      <span>
                        <b>{k.docNumber || k.docTypeLabel}</b> {k.title}
                      </span>
                    ) : (
                      <Link to={`${SIGN_BASE}/${k.id}`}>
                        <b>{k.docNumber || k.docTypeLabel}</b> {k.title}
                      </Link>
                    )}
                    <span className={`badge badge-${ENV_STATUS[k.status].tone}`}>{ENV_STATUS[k.status].label}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="tiny">Chưa có biên bản hay phụ lục nào gắn với văn bản này.</p>
            )}
            {(env.docType === "hop_dong" || env.parent) && (
              <div className="env-kit-add">
                <Link className="btn btn-ghost btn-sm" to={`${SIGN_BASE}/moi?type=bb_nghiem_thu&parent=${env.parent?.id ?? env.id}`}>
                  + Biên bản
                </Link>
                <Link className="btn btn-ghost btn-sm" to={`${SIGN_BASE}/moi?type=phu_luc&parent=${env.parent?.id ?? env.id}`}>
                  + Phụ lục
                </Link>
              </div>
            )}
          </section>
        </div>
        <section className="env-doc" aria-label="Tài liệu">
          {files.length > 1 && (
            <div className="env-filetabs" role="tablist" aria-label="File">
              {files.map((f, i) => (
                <button key={f.position} type="button" role="tab" aria-selected={fileIdx === i} className={fileIdx === i ? "on" : ""} onClick={() => setFileIdx(i)}>
                  {i + 1}. {f.title}
                </button>
              ))}
            </div>
          )}
          {fileUrl ? <PdfPages key={fileUrl} url={fileUrl} boxes={boxes} maxWidth={720} /> : <p className="muted">Tài liệu không còn trên máy chủ.</p>}
        </section>
      </div>

      {editing && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Sửa người ký" onMouseDown={(e) => e.target === e.currentTarget && setEditing(null)}>
          <form
            className="card card-pad modal"
            onSubmit={(e) => {
              e.preventDefault();
              const body = JSON.stringify({ name: editing.name, email: editing.email });
              setEditing(null);
              void act("Đã cập nhật người ký", () => api(`/envelopes/${env.id}/signers/${editing.id}`, { method: "POST", body }));
            }}
          >
            <h3 className="h3">Sửa người ký</h3>
            <p className="muted" style={{ fontSize: 14, margin: "8px 0 14px" }}>
              Dùng khi gõ nhầm email hoặc đổi người ký. Link ký cũ hết hiệu lực; nếu đang đến lượt, người này nhận email mời mới.
            </p>
            <div className="env-field">
              <label htmlFor="ed-name">Họ tên</label>
              <input id="ed-name" className="input" value={editing.name} maxLength={120} required onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </div>
            <div className="env-field">
              <label htmlFor="ed-email">Email</label>
              <input id="ed-email" className="input" type="email" value={editing.email} required onChange={(e) => setEditing({ ...editing, email: e.target.value })} />
            </div>
            <div className="toolbar" style={{ justifyContent: "flex-end", marginBottom: 0 }}>
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Lưu và gửi lại
              </button>
            </div>
          </form>
        </div>
      )}

      {confirmCancel && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Hủy văn bản ký" onMouseDown={(e) => e.target === e.currentTarget && setConfirmCancel(false)}>
          <div className="card card-pad modal">
            <h3 className="h3">Hủy văn bản này?</h3>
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
                  void act("Đã hủy văn bản", () => api(`/envelopes/${env.id}/cancel`, { method: "POST" }));
                }}
              >
                Hủy văn bản
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
