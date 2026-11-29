import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api";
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
    sender: { name: string; email: string };
  };
  document?: { title?: string | null; version: number } | null;
  fileAvailable: boolean;
  me: { name: string; email: string; method: SignMethod; status: SignerStatus; order: number; myTurn: boolean; boxes: Box[]; otpVerified: boolean; signedAt?: string | null };
  signers: { order: number; name: string; method: SignMethod; status: SignerStatus; signedAt?: string | null; isMe: boolean }[];
};

export default function SignRequestPage() {
  const { token = "" } = useParams();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [fileVer, setFileVer] = useState(0);

  const load = useCallback(async () => {
    try {
      const v = await api<View>(`/sign/${token}`);
      setView((old) => {
        if (old && old.document?.version !== v.document?.version) setFileVer((n) => n + 1);
        return v;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không mở được yêu cầu ký");
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const boxes: PageBox[] = useMemo(() => {
    if (!view) return [];
    const color = SIGNER_COLORS[(view.me.order - 1) % SIGNER_COLORS.length];
    return view.me.boxes.map((b, i) => ({
      key: `me-${i}`,
      page: b.page,
      rect: b.rectPct,
      color,
      label: view.me.status === "signed" ? "Bạn đã ký" : "Bạn ký ở đây",
      highlight: view.me.myTurn,
    }));
  }, [view]);

  if (error)
    return (
      <div className="sr sr-center">
        <Link to="/" className="sr-brand"><BrandLockup /></Link>
        <div className="card card-pad sr-msg">
          <h1 className="h3">Không mở được yêu cầu ký</h1>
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
  const fileUrl = `/api/v1/sign/${token}/file?v=${fileVer}`;

  return (
    <div className="sr">
      <header className="sr-top">
        <Link to="/" className="sr-brand"><BrandLockup /></Link>
        <span className="sr-top-from">
          Yêu cầu ký từ <b>{env.sender.name}</b>
        </span>
        {view.fileAvailable && (
          <a className="btn btn-ghost btn-sm" href={`/api/v1/sign/${token}/file?download=1`}>
            <Icon name="download" size={14} /> Tải PDF
          </a>
        )}
      </header>
      <div className="sr-grid">
        <aside className="sr-panel">
          <div className="card card-pad">
            <p className="sr-kicker">Tài liệu cần ký</p>
            <h1 className="sr-title">{env.title}</h1>
            <p className="muted sr-from">
              {env.sender.name}
              {env.sender.email && env.sender.email !== env.sender.name ? ` (${env.sender.email})` : ""} gửi cho {me.name}
            </p>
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
                    <small>{s.status === "signed" ? `Đã ký ${vnDateTime(s.signedAt)}` : s.status === "pending" ? "Đang chờ ký" : s.status === "declined" ? "Đã từ chối" : "Chờ đến lượt"}</small>
                  </span>
                </li>
              ))}
            </ol>
            <p className="tiny">
              {env.status === "in_progress" ? `Hạn ký: ${vnDate(env.expiresAt)}. ` : ""}
              <Link to={`/ky/${token}/chung-tu`}>Xem chứng từ ký</Link>
            </p>
          </div>
        </aside>
        <main className="sr-doc">
          {view.fileAvailable ? <PdfPages key={fileVer} url={fileUrl} boxes={boxes} maxWidth={820} scrollToBoxes={me.myTurn && typeof window !== "undefined" && window.innerWidth > 960} /> : <p className="muted">Tài liệu không còn trên máy chủ.</p>}
        </main>
      </div>
    </div>
  );
}

function Action({ token, view, onChanged }: { token: string; view: View; onChanged: () => Promise<void> }) {
  const { envelope: env, me } = view;
  const [declining, setDeclining] = useState(false);

  if (env.status === "cancelled") return <Note tone="muted" title="Người gửi đã hủy yêu cầu ký này" body="Bạn không cần ký nữa." />;
  if (env.status === "expired") return <Note tone="muted" title="Yêu cầu ký đã hết hạn" body="Liên hệ người gửi nếu vẫn cần ký." />;
  if (env.status === "declined" && me.status !== "declined") return <Note tone="bad" title="Yêu cầu ký đã dừng" body="Một người ký đã từ chối." />;
  if (me.status === "declined") return <Note tone="bad" title="Bạn đã từ chối ký tài liệu này" body="Người gửi đã được thông báo." />;
  if (env.status === "completed")
    return (
      <div className="sr-done">
        <span className="sr-done-mark" aria-hidden>
          <Icon name="check" size={26} />
        </span>
        <h2>Tất cả đã ký xong</h2>
        <p className="muted">Tài liệu đã đủ chữ ký lúc {vnDateTime(env.completedAt)}.</p>
        <a className="btn btn-primary" href={`/api/v1/sign/${token}/file?download=1`}>
          <Icon name="download" size={15} /> Tải bản đã ký
        </a>
      </div>
    );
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
      {me.method === "electronic" ? <ElectronicFlow token={token} view={view} onChanged={onChanged} /> : <DigitalFlow token={token} onChanged={onChanged} />}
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
          <strong>Ký tài liệu</strong>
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
              {busy ? "Đang ký…" : "Ký tài liệu"}
            </button>
          </div>
        )}
      </div>
      {err && <p className="env-err">{err}</p>}
    </div>
  );
}

function DigitalFlow({ token, onChanged }: { token: string; onChanged: () => Promise<void> }) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
    },
    [],
  );

  async function start() {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ deepLink: string }>(`/sign/${token}/job`, { method: "POST" });
      setLink(r.deepLink);
      window.location.href = r.deepLink;
      if (timer.current) window.clearInterval(timer.current);
      timer.current = window.setInterval(() => !document.hidden && void onChanged(), 3000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không bắt đầu được phiên ký");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sr-flow">
      <ol className="sr-token-steps">
        <li>Cắm USB Token chữ ký số vào máy tính Windows.</li>
        <li>
          Cài app PDFSign nếu chưa có (một lần, khoảng 8 MB): <a href={WINDOWS_INSTALLER_URL}>Tải app cho Windows</a>.
        </li>
        <li>Bấm nút bên dưới, app mở ra, nhập PIN của token.</li>
      </ol>
      {!link ? (
        <button type="button" className="btn btn-primary sr-sign-btn" disabled={busy} onClick={() => void start()}>
          <Icon name="pen" size={15} /> Ký bằng USB Token
        </button>
      ) : (
        <div className="sr-waiting">
          <span className="co-pulse" aria-hidden />
          <span>Đang chờ app PDFSign ký. Trang tự cập nhật khi ký xong.</span>
          <a className="btn btn-ghost btn-sm" href={link}>
            Mở lại app
          </a>
        </div>
      )}
      {err && <p className="env-err">{err}</p>}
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
        <h3 className="h3">Từ chối ký tài liệu?</h3>
        <p className="muted" style={{ fontSize: 14, margin: "8px 0 12px" }}>
          Yêu cầu ký sẽ dừng và người gửi nhận được lý do của bạn.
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
