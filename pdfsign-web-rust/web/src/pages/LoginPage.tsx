import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, ApiError, User } from "../api";
import AuthShell, { GoogleButton, oauthErrorText, PasswordField, useAuthConfig } from "../components/AuthShell";

export default function LoginPage({ onAuth }: { onAuth: (u: User) => void }) {
  const [sp] = useSearchParams();
  const next = sp.get("next") || undefined;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");
  const oauthError = sp.get("error");
  useEffect(() => setError(oauthErrorText(oauthError)), [oauthError]);
  const [busy, setBusy] = useState(false);
  const cfg = useAuthConfig();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const u = await api<User>("/auth/login", { method: "POST", body: JSON.stringify({ email, password, code: needCode ? code.trim() : undefined }) });
      onAuth(u);
    } catch (err) {
      if (err instanceof ApiError && err.code === "TOTP_REQUIRED") {
        setNeedCode(true);
        return;
      }
      setError(err instanceof Error ? err.message : "Không đăng nhập được");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <h1 className="a-title">Đăng nhập</h1>
      <p className="a-sub">{sp.get("reset") ? "Đã đổi mật khẩu. Đăng nhập bằng mật khẩu mới và mã xác thực 2 bước." : "Chào mừng trở lại. Ký tiếp tài liệu của bạn."}</p>
      {cfg?.google && (
        <>
          <GoogleButton next={next} />
          <div className="a-or">
            <span>hoặc dùng email</span>
          </div>
        </>
      )}
      <form onSubmit={submit} noValidate={false}>
        <div className="a-field">
          <label htmlFor="login-email">Email</label>
          <input id="login-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder="ban@congty.vn" autoFocus />
        </div>
        <PasswordField
          id="login-pass"
          label="Mật khẩu"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          aside={
            <Link to="/forgot-password" className="a-link-sm">
              Quên mật khẩu?
            </Link>
          }
        />
        {needCode && (
          <div className="a-field">
            <label htmlFor="login-code">Mã xác thực 2 bước</label>
            <input
              id="login-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              autoFocus
              autoComplete="one-time-code"
              inputMode="numeric"
              placeholder="6 số trong ứng dụng xác thực"
            />
            <p className="a-hint">Mất điện thoại? Nhập một mã dự phòng bạn đã lưu khi bật xác thực 2 bước.</p>
          </div>
        )}
        {error && (
          <div className="a-error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="btn btn-primary a-submit" disabled={busy}>
          {busy ? "Đang đăng nhập…" : needCode ? "Xác nhận và đăng nhập" : "Đăng nhập"}
        </button>
      </form>
      <p className="a-switch">
        Chưa có tài khoản? <Link to={`/register${next ? `?next=${encodeURIComponent(next)}` : ""}`}>Tạo tài khoản miễn phí</Link>
      </p>
    </AuthShell>
  );
}
