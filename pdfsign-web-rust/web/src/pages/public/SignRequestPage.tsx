import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api";
import { AppPrompt, appSeenHere, canRunApp, LaunchWatch, rememberAppSeen } from "../../appLaunch";
import AppMissingModal from "../../components/AppMissingModal";
import { BrandLockup } from "../../components/Brand";
import Icon from "../../components/Icon";
import PdfPages, { PageBox } from "../../components/PdfPages";
import SignaturePad from "../../components/SignaturePad";
import { blobToDataUrl, Box, SIGNER_COLORS, SignerStatus, SignMethod, vnDate, vnDateTime } from "../../envelopes";
import { WINDOWS_INSTALLER_URL } from "../../homeContent";
import { canvasToPng, trimCanvas } from "../../imageTools";
import "../../envelopes.css";

type View = {
  envelope: {
    title: string;
    message?: string | null;
    status: "in_progress" | "completed" | "declined" | "cancelled" | "expired";
    expiresAt: string;
    completedAt?: string | null;
    docTypeLabel: string;
    docNumber?: string | null;
    verifyUrl?: string | null;
    sender: { name: string; email: string; company?: string | null; logoUrl?: string | null };
  };
  documents: { position: number; title?: string | null; version?: number | null; available: boolean }[];
  fileAvailable: boolean;
  me: {
    name: string;
    email: string;
    method: SignMethod | "cc";
    status: SignerStatus | "cc";
    order: number;
    myTurn: boolean;
    isCc: boolean;
    org?: string | null;
    jobTitle?: string | null;
    party?: string | null;
    boxes: Box[];
    docsToSign: number[];
    docsSigned: number[];
    otpVerified: boolean;
    signedAt?: string | null;
    /** Latest desktop job; appOpened once the app fetched it. */
    job?: { id: string; appOpened: boolean } | null;
  };
  signers: { order: number; name: string; org?: string | null; party?: string | null; method: SignMethod; status: SignerStatus; signedAt?: string | null; isMe: boolean }[];
};

export default function SignRequestPage() {
  const { token = "" } = useParams();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [fileIdx, setFileIdx] = useState(0);

  const load = useCallback(async () => {
    try {
      setView(await api<View>(`/sign/${token}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không mở được văn bản");
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const boxes: PageBox[] = useMemo(() => {
    if (!view) return [];
    const color = SIGNER_COLORS[(view.me.order - 1) % SIGNER_COLORS.length];
    const done = view.me.docsSigned.includes(fileIdx);
    return view.me.boxes
      .filter((b) => (b.doc ?? 0) === fileIdx)
      .map((b, i) => ({
        key: `me-${i}`,
        page: b.page,
        rect: b.rectPct,
        color,
        label: view.me.status === "signed" || done ? "Bạn đã ký" : "Bạn ký ở đây",
        highlight: view.me.myTurn && !done,
      }));
  }, [view, fileIdx]);

  if (error)
    return (
      <div className="sr sr-center">
        <Link to="/" className="sr-brand"><BrandLockup /></Link>
        <div className="card card-pad sr-msg">
          <h1 className="h3">Không mở được văn bản</h1>
          <p className="muted">{error}. Kiểm tra lại đường dẫn trong email, hoặc hỏi người gửi tài liệu.</p>
        </div>
      </div>
    );
  if (!view)
    return (
      <div className="sr sr-center">
        <div className="skeleton" style={{ height: 300, width: "min(720px, 92vw)" }} />
      </div>
    );

  const { envelope: env, me } = view;
  const doc = view.documents[fileIdx] ?? view.documents[0];
  const fileUrl = `/api/v1/sign/${token}/file?doc=${doc?.position ?? 0}&v=${doc?.version ?? 0}`;

  return (
    <div className="sr">
      <header className="sr-top">
        {env.sender.logoUrl ? (
          <span className="sr-brand sr-brand-co">
            <img src={env.sender.logoUrl} alt={env.sender.company || env.sender.name} />
            <span className="tiny">qua PDFSign</span>
          </span>
        ) : (
          <Link to="/" className="sr-brand"><BrandLockup /></Link>
        )}
        <span className="sr-top-from">
          Văn bản ký từ <b>{env.sender.name}</b>
        </span>
        {view.fileAvailable && doc && (
          <a className="btn btn-ghost btn-sm" href={`/api/v1/sign/${token}/file?doc=${doc.position}&download=1`}>
            <Icon name="download" size={14} /> Tải PDF
          </a>
        )}
      </header>
      <div className="sr-grid">
        <aside className="sr-panel">
          <div className="card card-pad">
            <p className="sr-kicker">
              {env.docTypeLabel}
              {env.docNumber ? ` số ${env.docNumber}` : ""}
            </p>
            <h1 className="sr-title">{env.title}</h1>
            <p className="muted sr-from">
              {env.sender.name}
              {env.sender.email && env.sender.email !== env.sender.name ? ` (${env.sender.email})` : ""} gửi cho {me.name}
              {me.org ? ` (${[me.jobTitle, me.org].filter(Boolean).join(", ")})` : ""}
            </p>
            {me.party && !me.isCc && (
              <p className="sr-party">
                Bạn ký với tư cách <b>{me.party}</b>
              </p>
            )}
            {view.documents.length > 1 && (
              <p className="tiny sr-files-note">
                Gồm {view.documents.length} file{me.docsToSign.length && !me.isCc ? `, bạn ký ${me.docsToSign.length} file` : ""}.
              </p>
            )}
            {env.message && <p className="env-message">{env.message}</p>}
            <Action token={token} view={view} onChanged={load} />
          </div>
          <div className="card card-pad sr-progress">
            <h2 className="h3">Thứ tự ký</h2>
            <ol>
              {view.signers.map((s) => (
                <li key={s.order} className={`is-${s.status} ${s.isMe ? "is-me" : ""}`} style={{ ["--c" as string]: SIGNER_COLORS[(s.order - 1) % SIGNER_COLORS.length] }}>
                  <span className="env-step">{s.status === "signed" ? <Icon name="check" size={13} /> : s.order}</span>
                  <span>
                    {s.name}
                    {s.isMe ? " (bạn)" : ""}
                    {s.party && <small>{s.party}</small>}
                    {s.org && <small>{s.org}</small>}
                    <small>{s.status === "signed" ? `Đã ký ${vnDateTime(s.signedAt)}` : s.status === "pending" ? "Đang chờ ký" : s.status === "declined" ? "Đã từ chối" : "Chờ đến lượt"}</small>
                  </span>
                </li>
              ))}
            </ol>
            <p className="tiny">
              {env.status === "in_progress" ? `Hạn ký: ${vnDate(env.expiresAt)}. ` : ""}
              <Link to={`/ky/${token}/chung-tu`}>Xem chứng từ ký</Link>
              {env.verifyUrl && (
                <>
                  {" · "}
                  <a href={env.verifyUrl} target="_blank" rel="noreferrer">
                    Trang xác minh
                  </a>
                </>
              )}
            </p>
          </div>
        </aside>
        <main className="sr-doc">
          {view.documents.length > 1 && (
            <div className="env-filetabs" role="tablist" aria-label="File">
              {view.documents.map((d, i) => (
                <button key={d.position} type="button" role="tab" aria-selected={fileIdx === i} className={fileIdx === i ? "on" : ""} onClick={() => setFileIdx(i)}>
                  {me.docsSigned.includes(d.position) ? <Icon name="check" size={12} /> : null}
                  {i + 1}. {d.title}
                </button>
              ))}
            </div>
          )}
          {view.fileAvailable ? (
            <PdfPages key={fileUrl} url={fileUrl} boxes={boxes} maxWidth={820} scrollToBoxes={me.myTurn && typeof window !== "undefined" && window.innerWidth > 960} />
          ) : (
            <p className="muted">Tài liệu không còn trên máy chủ.</p>
          )}
        </main>
      </div>
    </div>
  );
}

function Action({ token, view, onChanged }: { token: string; view: View; onChanged: () => Promise<void> }) {
  const { envelope: env, me } = view;
  const [declining, setDeclining] = useState(false);

  if (env.status === "cancelled") return <Note tone="muted" title="Người gửi đã hủy văn bản này" body="Bạn không cần ký nữa." />;
  if (env.status === "expired") return <Note tone="muted" title="Văn bản đã hết hạn ký" body="Liên hệ người gửi nếu vẫn cần ký." />;
  if (env.status === "declined" && me.status !== "declined") return <Note tone="bad" title="Văn bản đã dừng ký" body="Một người ký đã từ chối." />;
  if (me.status === "declined") return <Note tone="bad" title="Bạn đã từ chối ký tài liệu này" body="Người gửi đã được thông báo." />;
  if (env.status === "completed")
    return (
      <div className="sr-done">
        <span className="sr-done-mark" aria-hidden>
          <Icon name="check" size={26} />
        </span>
        <h2>Tất cả đã ký xong</h2>
        <p className="muted">Văn bản đã đủ chữ ký lúc {vnDateTime(env.completedAt)}.</p>
        {view.documents.map((d) => (
          <a key={d.position} className="btn btn-primary" href={`/api/v1/sign/${token}/file?doc=${d.position}&download=1`}>
            <Icon name="download" size={15} /> {view.documents.length > 1 ? `Tải ${d.title}` : "Tải bản đã ký"}
          </a>
        ))}
      </div>
    );
  if (me.isCc) return <Note tone="muted" title="Bạn nhận bản sao văn bản này" body="Bạn không cần ký. PDFSign gửi email kèm file khi tất cả ký xong." />;
  if (me.status === "signed") {
    const next = view.signers.find((s) => s.status === "pending");
    return (
      <div className="sr-done">
        <span className="sr-done-mark" aria-hidden>
          <Icon name="check" size={26} />
        </span>
        <h2>Bạn đã ký xong</h2>
        <p className="muted">
          Ký lúc {vnDateTime(me.signedAt)}. {next ? `Đang chờ ${next.name} ký.` : ""} Bạn sẽ nhận email kèm bản đã ký khi tất cả ký xong.
        </p>
      </div>
    );
  }
  if (!me.myTurn) {
    const before = view.signers.filter((s) => s.order < me.order && s.status !== "signed").map((s) => s.name);
    return <Note tone="warn" title="Chưa đến lượt bạn ký" body={`Đang chờ ${before.join(", ") || "người ký trước"}. PDFSign sẽ gửi email khi đến lượt bạn.`} />;
  }

  return (
    <>
      {me.method === "electronic" ? <ElectronicFlow token={token} view={view} onChanged={onChanged} /> : <DigitalFlow token={token} view={view} onChanged={onChanged} />}
      <button type="button" className="linkish sr-decline" onClick={() => setDeclining(true)}>
        Từ chối ký
      </button>
      {declining && <DeclineDialog token={token} onClose={() => setDeclining(false)} onDone={onChanged} />}
    </>
  );
}

function Note({ title, body, tone }: { title: string; body: string; tone: "muted" | "warn" | "bad" }) {
  return (
    <div className={`sr-note is-${tone}`}>
      <strong>{title}</strong>
      <span>{body}</span>
    </div>
  );
}

function ElectronicFlow({ token, view, onChanged }: { token: string; view: View; onChanged: () => Promise<void> }) {
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [verified, setVerified] = useState(view.me.otpVerified);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<"draw" | "type">("draw");
  const [sig, setSig] = useState<string | null>(null);
  const [typed, setTyped] = useState(view.me.name);
  const [agree, setAgree] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Có lỗi, thử lại");
    } finally {
      setBusy(false);
    }
  }

  const sendCode = () =>
    run(async () => {
      const r = await api<{ email: string }>(`/sign/${token}/otp`, { method: "POST" });
      setSentTo(r.email);
    });
  const verify = () =>
    run(async () => {
      await api(`/sign/${token}/otp/verify`, { method: "POST", body: JSON.stringify({ code }) });
      setVerified(true);
    });
  const useTyped = () =>
    run(async () => {
      const c = document.createElement("canvas");
      c.width = 900;
      c.height = 220;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#1d3fa8";
      ctx.font = "italic 96px 'Segoe Script', 'Brush Script MT', 'Snell Roundhand', cursive";
      ctx.textBaseline = "middle";
      ctx.fillText(typed.trim() || view.me.name, 24, 110);
      setSig(await blobToDataUrl(await canvasToPng(trimCanvas(c, 10))));
    });
  const sign = () =>
    run(async () => {
      await api(`/sign/${token}/esign`, { method: "POST", body: JSON.stringify({ signature: sig, agree }) });
      await onChanged();
    });

  return (
    <div className="sr-flow">
      <div className={`sr-step ${verified ? "is-done" : "is-on"}`}>
        <div className="sr-step-head">
          <span className="sr-step-n">{verified ? <Icon name="check" size={13} /> : 1}</span>
          <strong>Xác thực email</strong>
        </div>
        {!verified && (
          <div className="sr-step-body">
            {!sentTo ? (
              <>
                <p className="tiny">PDFSign gửi mã 6 số tới email {view.me.email} để xác nhận đúng bạn đang ký.</p>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void sendCode()}>
                  Gửi mã xác thực
                </button>
              </>
            ) : (
              <>
                <p className="tiny">Đã gửi mã tới {sentTo}. Mã có hiệu lực 10 phút.</p>
                <div className="sr-otp">
                  <input
                    className="input"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="Nhập 6 số"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                    aria-label="Mã xác thực"
                  />
                  <button type="button" className="btn btn-primary" disabled={busy || code.length !== 6} onClick={() => void verify()}>
                    Xác nhận
                  </button>
                </div>
                <button type="button" className="linkish tiny" disabled={busy} onClick={() => void sendCode()}>
                  Chưa nhận được? Gửi lại mã
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className={`sr-step ${verified ? "is-on" : ""}`}>
        <div className="sr-step-head">
          <span className="sr-step-n">2</span>
          <strong>{view.me.docsToSign.length > 1 ? `Ký ${view.me.docsToSign.length} file` : "Ký văn bản"}</strong>
        </div>
        {verified && (
          <div className="sr-step-body">
            {sig ? (
              <div className="sr-sig-preview">
                <img src={sig} alt="Chữ ký của bạn" />
                <button type="button" className="linkish tiny" onClick={() => setSig(null)}>
                  Ký lại
                </button>
              </div>
            ) : (
              <>
                <div className="seg sr-mode" role="group" aria-label="Cách tạo chữ ký">
                  <button type="button" className={mode === "draw" ? "active" : ""} onClick={() => setMode("draw")}>
                    Vẽ chữ ký
                  </button>
                  <button type="button" className={mode === "type" ? "active" : ""} onClick={() => setMode("type")}>
                    Gõ tên
                  </button>
                </div>
                {mode === "draw" ? (
                  <SignaturePad inline onSave={async (b) => setSig(await blobToDataUrl(b))} />
                ) : (
                  <div className="sr-typed">
                    <input className="input" value={typed} maxLength={60} onChange={(e) => setTyped(e.target.value)} aria-label="Tên hiển thị trong chữ ký" />
                    <p className="sr-typed-preview">{typed || view.me.name}</p>
                    <button type="button" className="btn btn-ghost" disabled={busy || !typed.trim()} onClick={() => void useTyped()}>
                      Dùng chữ ký này
                    </button>
                  </div>
                )}
              </>
            )}
            <label className="sr-agree">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>Tôi đã đọc tài liệu và đồng ý ký bằng chữ ký điện tử. Chữ ký kèm email đã xác thực và thời gian ký sẽ được gắn vào tài liệu.</span>
            </label>
            <button type="button" className="btn btn-primary sr-sign-btn" disabled={busy || !sig || !agree} onClick={() => void sign()}>
              {busy ? "Đang ký…" : view.me.docsToSign.length > 1 ? `Ký cả ${view.me.docsToSign.length} file` : "Ký văn bản"}
            </button>
          </div>
        )}
      </div>
      {err && <p className="env-err">{err}</p>}
    </div>
  );
}

function DigitalFlow({ token, view, onChanged }: { token: string; view: View; onChanged: () => Promise<void> }) {
  const [link, setLink] = useState("");
  const [prompt, setPrompt] = useState<AppPrompt>(null);
  const jobId = useRef("");
  const timer = useRef<number | null>(null);
  const watch = useRef<LaunchWatch | null>(null);
  if (!watch.current)
    watch.current = new LaunchWatch({
      canRun: () => canRunApp(),
      seen: appSeenHere,
      remember: rememberAppSeen,
      open: (l) => {
        window.location.href = l;
      },
      show: setPrompt,
    });
  const { docsToSign, docsSigned } = view.me;
  const left = docsToSign.filter((d) => !docsSigned.includes(d));
  // A file finished: stop waiting, offer the next one.
  const signedCount = docsSigned.length;
  useEffect(() => {
    setLink("");
    jobId.current = "";
    watch.current?.stop();
    setPrompt(null);
    if (timer.current) window.clearInterval(timer.current);
  }, [signedCount]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // The poll below reloads the view; the app claiming our job closes the modal.
  const job = view.me.job;
  useEffect(() => {
    if (job && job.appOpened && job.id === jobId.current) watch.current?.claimed();
  }, [job?.id, job?.appOpened]);

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
      watch.current?.stop();
    },
    [],
  );

  async function start() {
    if (watch.current?.blocked()) return;
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ jobId: string; deepLink: string }>(`/sign/${token}/job`, { method: "POST" });
      jobId.current = r.jobId;
      setLink(r.deepLink);
      watch.current?.launch(r.deepLink);
      if (timer.current) window.clearInterval(timer.current);
      timer.current = window.setInterval(() => !document.hidden && void onChanged(), 2000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không bắt đầu được phiên ký");
    } finally {
      setBusy(false);
    }
  }
  const relaunch = () => link && watch.current?.launch(link);

  return (
    <div className="sr-flow">
      <ol className="sr-token-steps">
        <li>Cắm USB Token chữ ký số vào máy tính Windows.</li>
        <li>
          Cài app PDFSign nếu chưa có (một lần, khoảng 8 MB): <a href={WINDOWS_INSTALLER_URL}>Tải app cho Windows</a>.
        </li>
        <li>Bấm nút bên dưới, app mở ra, nhập PIN của token.{docsToSign.length > 1 ? " Mỗi file ký một lần." : ""}</li>
      </ol>
      {docsToSign.length > 1 && (
        <ul className="sr-file-progress">
          {docsToSign.map((p) => (
            <li key={p} className={docsSigned.includes(p) ? "is-done" : ""}>
              {docsSigned.includes(p) ? <Icon name="check" size={13} /> : <span className="sr-file-dot" />}
              {view.documents.find((d) => d.position === p)?.title}
              {p === left[0] && !docsSigned.includes(p) ? <small> (tiếp theo)</small> : null}
            </li>
          ))}
        </ul>
      )}
      {!link ? (
        <button type="button" className="btn btn-primary sr-sign-btn" disabled={busy} onClick={() => void start()}>
          <Icon name="pen" size={15} /> {docsToSign.length > 1 ? `Ký file ${docsSigned.length + 1}/${docsToSign.length} bằng USB Token` : "Ký bằng USB Token"}
        </button>
      ) : (
        <div className="sr-waiting">
          <span className="co-pulse" aria-hidden />
          <span>Đang chờ app PDFSign ký. Trang tự cập nhật khi ký xong.</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={relaunch}>
            Mở lại app
          </button>
        </div>
      )}
      {err && <p className="env-err">{err}</p>}
      {prompt && <AppMissingModal prompt={prompt} onRelaunch={relaunch} onClose={() => setPrompt(null)} />}
    </div>
  );
}

function DeclineDialog({ token, onClose, onDone }: { token: string; onClose: () => void; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Từ chối ký" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card card-pad modal" style={{ width: "min(460px, 100%)" }}>
        <h3 className="h3">Từ chối ký văn bản?</h3>
        <p className="muted" style={{ fontSize: 14, margin: "8px 0 12px" }}>
          Văn bản sẽ dừng ký và người gửi nhận được lý do của bạn.
        </p>
        <textarea className="input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Lý do, VD: sai thông tin ở điều 3" />
        {err && <p className="env-err">{err}</p>}
        <div className="toolbar" style={{ justifyContent: "flex-end", marginTop: 12, marginBottom: 0 }}>
          <button className="btn btn-ghost" onClick={onClose}>
            Quay lại
          </button>
          <button
            className="btn btn-danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api(`/sign/${token}/decline`, { method: "POST", body: JSON.stringify({ reason }) });
                onClose();
                await onDone();
              } catch (e) {
                setErr(e instanceof Error ? e.message : "Lỗi");
              } finally {
                setBusy(false);
              }
            }}
          >
            Từ chối ký
          </button>
        </div>
      </div>
    </div>
  );
}
