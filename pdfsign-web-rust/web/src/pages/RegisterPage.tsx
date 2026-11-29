import { FormEvent, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, User } from "../api";
import AuthShell, { GoogleButton, oauthErrorText, PasswordField, useAuthConfig } from "../components/AuthShell";

export default function RegisterPage({ onAuth }: { onAuth: (u: User) => void }) {
  const [sp] = useSearchParams();
  const next = sp.get("next") || undefined;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const oauthError = sp.get("error");
  useEffect(() => setError(oauthErrorText(oauthError)), [oauthError]);
  const [busy, setBusy] = useState(false);
  const cfg = useAuthConfig();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError("Mật khẩu tối thiểu 8 ký tự.");
    setBusy(true);
    setError("");
    try {
      const u = await api<User>("/auth/register", { method: "POST", body: JSON.stringify({ email, password, name: name.trim() || undefined }) });
      onAuth(u);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không tạo được tài khoản");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell>
      <h1 className="a-title">Tạo tài khoản PDFSign</h1>
      <p className="a-sub">Miễn phí 5 file mỗi tháng. Không cần thẻ thanh toán.</p>
      {cfg?.google && (
        <>
          <GoogleButton next={next} label="Đăng ký bằng Google" />
          <div className="a-or">
            <span>hoặc dùng email</span>
          </div>
        </>
      )}
      <form onSubmit={submit}>
        <div className="a-field">
          <label htmlFor="reg-name">Họ tên hoặc tên công ty</label>
          <input id="reg-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Nguyễn Văn An" maxLength={120} />
        </div>
        <div className="a-field">
          <label htmlFor="reg-email">Email</label>
          <input id="reg-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder="ban@congty.vn" />
        </div>
        <PasswordField id="reg-pass" label="Mật khẩu" value={password} onChange={setPassword} autoComplete="new-password" hint="Tối thiểu 8 ký tự." showStrength />
        {error && (
          <div className="a-error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="btn btn-primary a-submit" disabled={busy}>
          {busy ? "Đang tạo tài khoản…" : "Tạo tài khoản"}
        </button>
        <p className="a-terms">
          Bằng việc tạo tài khoản, bạn đồng ý với <Link to="/terms">Điều khoản dịch vụ</Link> và <Link to="/privacy">Chính sách bảo mật</Link>.
        </p>
      </form>
      <p className="a-switch">
        Đã có tài khoản? <Link to={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`}>Đăng nhập</Link>
      </p>
    </AuthShell>
  );
}
