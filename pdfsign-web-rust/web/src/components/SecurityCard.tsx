import { useEffect, useState } from "react";
import { api, type User } from "../api";
import { useToast } from "../toast";

type Security = { hasPassword: boolean; google: boolean; emailVerified: boolean; otherSessions: number; twoStep: boolean; recoveryCodesLeft: number };
type TotpSetup = { secret: string; otpauthUrl: string; qrSvg: string };

/** Settings: email verification, password, other signed-in devices. */
export default function SecurityCard({ user, onUser }: { user: User; onUser?: (u: User) => void }) {
  const toast = useToast();
  const [sec, setSec] = useState<Security | null>(null);
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [turnOff, setTurnOff] = useState(false);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);

  const load = () =>
    api<Security>("/account/security")
      .then(setSec)
      .catch(() => undefined);
  useEffect(() => void load(), []);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError("");
    try {
      toast.push(await fn(), "ok");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không thực hiện được");
    } finally {
      setBusy(false);
    }
  }

  function changePassword(e: React.FormEvent) {
    e.preventDefault();
    if (next.length < 8) return setError("Mật khẩu mới cần ít nhất 8 ký tự");
    if (next !== again) return setError("Hai lần nhập mật khẩu mới chưa giống nhau");
    void run(async () => {
      const r = await api<{ signedOut: number }>("/account/password", {
        method: "POST",
        body: JSON.stringify({ current: sec?.hasPassword ? current : undefined, newPassword: next }),
      });
      setOpen(false);
      setCurrent("");
      setNext("");
      setAgain("");
      return r.signedOut ? `Đã đổi mật khẩu và đăng xuất ${r.signedOut} thiết bị khác` : "Đã đổi mật khẩu";
    });
  }

  function enableTwoStep(e: React.FormEvent) {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ recoveryCodes: string[] }>("/account/2fa/enable", { method: "POST", body: JSON.stringify({ code: code.trim() }) });
      setRecovery(r.recoveryCodes);
      setSetup(null);
      setCode("");
      return "Đã bật xác thực 2 bước";
    });
  }

  function disableTwoStep(e: React.FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api("/account/2fa/disable", { method: "POST", body: JSON.stringify({ code: code.trim() }) });
      setTurnOff(false);
      setCode("");
      setRecovery(null);
      return "Đã tắt xác thực 2 bước";
    });
  }

  if (!sec) return null;
  return (
    <section className="card card-pad bill-sec" aria-labelledby="bill-sec">
      <p className="bill-eyebrow" id="bill-sec">
        Bảo mật
      </p>
      <dl className="bill-sec-list">
        <div>
          <dt>Email</dt>
          <dd>
            {user.email}{" "}
            {sec.emailVerified ? (
              <span className="badge badge-ok">Đã xác minh</span>
            ) : (
              <>
                <span className="badge badge-warn">Chưa xác minh</span>
                <button
                  type="button"
                  className="linkish"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const r = await api<{ alreadyVerified?: boolean }>("/auth/verify-email/resend", { method: "POST" });
                      if (r.alreadyVerified) onUser?.(await api<User>("/auth/me"));
                      return r.alreadyVerified ? "Email đã được xác minh" : `Đã gửi email xác minh tới ${user.email}`;
                    })
                  }
                >
                  Gửi lại email xác minh
                </button>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Mật khẩu</dt>
          <dd>
            {sec.hasPassword ? "Đã đặt" : sec.google ? "Chưa đặt, bạn đang đăng nhập bằng Google" : "Chưa đặt"}{" "}
            {!open && (
              <button type="button" className="linkish" onClick={() => setOpen(true)}>
                {sec.hasPassword ? "Đổi mật khẩu" : "Đặt mật khẩu"}
              </button>
            )}
          </dd>
        </div>
        <div>
          <dt>Xác thực 2 bước</dt>
          <dd>
            {sec.twoStep ? (
              <>
                <span className="badge badge-ok">Đang bật</span> Còn {sec.recoveryCodesLeft} mã dự phòng{" "}
                {!turnOff && (
                  <button type="button" className="linkish" onClick={() => (setTurnOff(true), setCode(""), setError(""))}>
                    Tắt
                  </button>
                )}
              </>
            ) : (
              <>
                Chưa bật{" "}
                {!setup && (
                  <button
                    type="button"
                    className="linkish"
                    disabled={busy || !sec.hasPassword}
                    onClick={() =>
                      api<TotpSetup>("/account/2fa/setup", { method: "POST" })
                        .then((s) => (setSetup(s), setCode(""), setError("")))
                        .catch((e) => setError(e instanceof Error ? e.message : "Không thực hiện được"))
                    }
                  >
                    Bật xác thực 2 bước
                  </button>
                )}
                {!sec.hasPassword && <span className="tiny"> Đặt mật khẩu trước khi bật.</span>}
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Thiết bị khác</dt>
          <dd>
            {sec.otherSessions > 0 ? `${sec.otherSessions} thiết bị khác đang đăng nhập` : "Chỉ có thiết bị này đang đăng nhập"}{" "}
            {sec.otherSessions > 0 && (
              <button
                type="button"
                className="linkish"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await api<{ signedOut: number }>("/account/sessions/revoke-others", { method: "POST" });
                    return `Đã đăng xuất ${r.signedOut} thiết bị khác`;
                  })
                }
              >
                Đăng xuất các thiết bị khác
              </button>
            )}
          </dd>
        </div>
      </dl>
      {open && (
        <form className="bill-sec-form" onSubmit={changePassword}>
          {sec.hasPassword && (
            <label>
              Mật khẩu hiện tại
              <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
            </label>
          )}
          <label>
            Mật khẩu mới
            <input className="input" type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
          </label>
          <label>
            Nhập lại mật khẩu mới
            <input className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
          </label>
          <p className="tiny">Đổi xong, các thiết bị khác sẽ bị đăng xuất.</p>
          <div className="bill-sec-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
              Hủy
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "Đang lưu…" : "Lưu mật khẩu"}
            </button>
          </div>
        </form>
      )}
      {setup && (
        <form className="bill-sec-form bill-2fa" onSubmit={enableTwoStep}>
          <div className="bill-2fa-qr" dangerouslySetInnerHTML={{ __html: setup.qrSvg }} aria-label="Mã QR để thêm vào ứng dụng xác thực" role="img" />
          <div className="bill-2fa-steps">
            <p>
              Mở Google Authenticator, Microsoft Authenticator hoặc ứng dụng tương tự, quét mã QR bên cạnh. Không quét được thì nhập khóa này:
            </p>
            <code className="bill-2fa-secret">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            <label>
              Mã 6 số ứng dụng đang hiện
              <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
            </label>
            <div className="bill-sec-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setSetup(null)}>
                Hủy
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || code.trim().length < 6}>
                {busy ? "Đang bật…" : "Bật xác thực 2 bước"}
              </button>
            </div>
          </div>
        </form>
      )}
      {recovery && (
        <div className="bill-2fa-codes" role="status">
          <p>
            <b>Lưu 10 mã dự phòng này ở nơi an toàn.</b> Mỗi mã dùng được một lần để đăng nhập khi bạn không có điện thoại. PDFSign không hiện lại các mã này.
          </p>
          <ul>
            {recovery.map((c) => (
              <li key={c}>
                <code>{c}</code>
              </li>
            ))}
          </ul>
          <div className="bill-sec-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void navigator.clipboard.writeText(recovery.join("\n")).then(() => toast.push("Đã chép 10 mã dự phòng", "ok"))}>
              Chép tất cả
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setRecovery(null)}>
              Tôi đã lưu
            </button>
          </div>
        </div>
      )}
      {turnOff && (
        <form className="bill-sec-form" onSubmit={disableTwoStep}>
          <label>
            Mã 6 số trong ứng dụng xác thực, hoặc một mã dự phòng
            <input className="input" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
          </label>
          <p className="tiny">Tắt xong, tài khoản chỉ còn được bảo vệ bằng mật khẩu.</p>
          <div className="bill-sec-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setTurnOff(false)}>
              Hủy
            </button>
            <button type="submit" className="btn btn-danger" disabled={busy}>
              {busy ? "Đang tắt…" : "Tắt xác thực 2 bước"}
            </button>
          </div>
        </form>
      )}
      {error && <p className="env-err" role="alert">{error}</p>}
    </section>
  );
}
