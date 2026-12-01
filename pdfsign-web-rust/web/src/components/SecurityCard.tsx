import { useEffect, useState } from "react";
import { api, type User } from "../api";
import { useToast } from "../toast";

type Security = { hasPassword: boolean; google: boolean; emailVerified: boolean; otherSessions: number };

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
      {error && <p className="env-err" role="alert">{error}</p>}
    </section>
  );
}
