import { FormEvent, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, User } from "../api";
import AuthShell, { PasswordField, useAuthConfig } from "../components/AuthShell";
import Icon from "../components/Icon";

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const cfg = useAuthConfig();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/auth/forgot", { method: "POST", body: JSON.stringify({ email }) });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không gửi được, thử lại sau");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <AuthShell>
        <div className="a-done">
          <span className="a-done-ico">
            <Icon name="check" size={22} />
          </span>
          <h1 className="a-title">Kiểm tra hộp thư</h1>
          <p className="a-sub">
            Nếu <b>{email}</b> có tài khoản PDFSign, một email đặt lại mật khẩu vừa được gửi tới. Đường dẫn dùng một lần, hết hạn sau 30 phút.
          </p>
          <p className="a-hint">Không thấy email? Xem thư mục Spam hoặc Quảng cáo, hoặc gửi lại sau một phút.</p>
          <button className="btn btn-ghost a-submit" onClick={() => setSent(false)}>
            Gửi lại
          </button>
          <p className="a-switch">
            <Link to="/login">Quay lại đăng nhập</Link>
          </p>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <h1 className="a-title">Quên mật khẩu</h1>
      <p className="a-sub">Nhập email tài khoản. PDFSign gửi đường dẫn để bạn đặt mật khẩu mới.</p>
      {cfg && !cfg.passwordReset ? (
        <div className="a-note">Tạm thời chưa gửi được email. Nhắn Zalo 0984.056.777 hoặc gửi email tới info@pdfsign.vn để được đặt lại mật khẩu.</div>
      ) : (
        <form onSubmit={submit}>
          <div className="a-field">
            <label htmlFor="fp-email">Email</label>
            <input id="fp-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder="ban@congty.vn" autoFocus />
          </div>
          {error && (
            <div className="a-error" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="btn btn-primary a-submit" disabled={busy}>
            {busy ? "Đang gửi…" : "Gửi đường dẫn đặt lại"}
          </button>
        </form>
      )}
      <p className="a-switch">
        Nhớ ra rồi? <Link to="/login">Đăng nhập</Link>
      </p>
    </AuthShell>
  );
}

export function ResetPasswordPage({ onAuth }: { onAuth: (u: User) => void }) {
  const [sp] = useSearchParams();
  const token = sp.get("token") || "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError("Mật khẩu tối thiểu 8 ký tự.");
    if (password !== confirm) return setError("Hai mật khẩu chưa khớp.");
    setBusy(true);
    setError("");
    try {
      const u = await api<User & { twoStep?: boolean }>("/auth/reset", { method: "POST", body: JSON.stringify({ token, password }) });
      // Two-step accounts still sign in with their code after a reset.
      if (u.twoStep) window.location.assign("/login?reset=1");
      else onAuth(u);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không đặt lại được mật khẩu");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <h1 className="a-title">Đặt mật khẩu mới</h1>
      <p className="a-sub">Sau khi lưu, các thiết bị khác đang đăng nhập sẽ bị đăng xuất.</p>
      {!token ? (
        <div className="a-note">
          Đường dẫn thiếu mã đặt lại. Mở lại đường dẫn trong email, hoặc <Link to="/forgot-password">yêu cầu đường dẫn mới</Link>.
        </div>
      ) : (
        <form onSubmit={submit}>
          <PasswordField id="rp-pass" label="Mật khẩu mới" value={password} onChange={setPassword} autoComplete="new-password" hint="Tối thiểu 8 ký tự." showStrength />
          <PasswordField id="rp-confirm" label="Nhập lại mật khẩu mới" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          {error && (
            <div className="a-error" role="alert">
              {error}
              {/hết hạn|không hợp lệ/.test(error) && (
                <>
                  {" "}
                  <Link to="/forgot-password">Yêu cầu đường dẫn mới</Link>
                </>
              )}
            </div>
          )}
          <button type="submit" className="btn btn-primary a-submit" disabled={busy}>
            {busy ? "Đang lưu…" : "Lưu mật khẩu và đăng nhập"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
