import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { BrandLockup } from "./Brand";
import Icon from "./Icon";
import "../auth.css";

export type AuthConfig = { google: boolean; passwordReset: boolean };

let configCache: Promise<AuthConfig> | null = null;
export function useAuthConfig(): AuthConfig | null {
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  useEffect(() => {
    configCache ||= api<AuthConfig>("/auth/config").catch(() => ({ google: false, passwordReset: false }));
    void configCache.then(setCfg);
  }, []);
  return cfg;
}

/** Messages for `?error=` set by the Google callback. */
export function oauthErrorText(code: string | null): string {
  switch (code) {
    case null:
    case "":
      return "";
    case "google_denied":
      return "Bạn đã hủy đăng nhập bằng Google.";
    case "google_unverified":
      return "Email Google này chưa được xác minh. Dùng tài khoản Google khác hoặc đăng nhập bằng email.";
    case "google_conflict":
      return "Email này đã gắn với một tài khoản Google khác. Đăng nhập bằng mật khẩu hoặc liên hệ hỗ trợ.";
    case "google_expired":
      return "Phiên đăng nhập Google đã hết hạn. Bấm lại nút Google.";
    case "google_off":
      return "Đăng nhập bằng Google chưa được bật.";
    case "locked":
      return "Tài khoản đã bị khóa. Liên hệ info@pdfsign.vn hoặc Zalo 0984.056.777.";
    default:
      return "Không đăng nhập được bằng Google. Thử lại hoặc dùng email.";
  }
}

export function GoogleButton({ next, label = "Tiếp tục với Google" }: { next?: string; label?: string }) {
  const href = `/api/v1/auth/google/start${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  return (
    <a className="g-btn" href={href}>
      <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
        <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
        <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
        <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
        <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z" />
      </svg>
      {label}
    </a>
  );
}

export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  hint,
  showStrength,
  aside,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  hint?: string;
  showStrength?: boolean;
  aside?: React.ReactNode;
}) {
  const [show, setShow] = useState(false);
  const score = [value.length >= 8, value.length >= 12, /[A-Z]/.test(value) && /[a-z]/.test(value), /\d/.test(value), /[^A-Za-z0-9]/.test(value)].filter(Boolean).length;
  const level = value.length < 8 ? 0 : score <= 2 ? 1 : score <= 3 ? 2 : 3;
  return (
    <div className="a-field">
      <div className="a-label-row">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      <div className="a-pass">
        <input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
          minLength={8}
          autoComplete={autoComplete}
          aria-describedby={hint ? `${id}-hint` : undefined}
        />
        <button type="button" className="a-eye" onClick={() => setShow((s) => !s)} aria-label={show ? "Ẩn mật khẩu" : "Hiện mật khẩu"} aria-pressed={show}>
          {show ? (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.3 2.4-2.6 3.7M6.6 6.6C4.5 8 3 10.2 2 12c1 2.5 5 7 10 7 1.8 0 3.4-.5 4.8-1.3" />
            </svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          )}
        </button>
      </div>
      {showStrength && value && (
        <div className={`a-strength l${level}`} aria-hidden="true">
          <i />
          <i />
          <i />
          <span>{level === 0 ? "Quá ngắn" : level === 1 ? "Tạm được" : level === 2 ? "Khá" : "Mạnh"}</span>
        </div>
      )}
      {hint && (
        <p id={`${id}-hint`} className="a-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Split layout: product panel on the left, the form on the right. */
export default function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="a-shell">
      <aside className="a-side" aria-hidden="true">
        <Link to="/" className="a-side-brand" tabIndex={-1}>
          <BrandLockup dark />
        </Link>
        <div className="a-side-copy">
          <h2>Ký số PDF bằng USB Token, ngay trên trình duyệt</h2>
          <ul>
            <li>
              <Icon name="shield" size={18} /> Khóa ký không rời khỏi token, máy chủ không thấy mã PIN
            </li>
            <li>
              <Icon name="check" size={18} /> Chuẩn PAdES, mở bằng Adobe vẫn báo chữ ký hợp lệ
            </li>
            <li>
              <Icon name="stamp" size={18} /> Mẫu chữ ký có con dấu, nhiều ô ký, ký nháy từng trang
            </li>
          </ul>
        </div>
        <div className="a-stamp">
          <div className="a-stamp-box">
            <span className="a-stamp-seal">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12.5 10 17 19 7" />
              </svg>
            </span>
            <div>
              <b>Ký bởi: CÔNG TY TNHH AN PHÁT</b>
              <span>Thời gian: 29/11/2026 09:42</span>
            </div>
          </div>
          <div className="a-stamp-ok">
            <Icon name="shield" size={14} /> Chữ ký hợp lệ, file chưa bị sửa sau khi ký
          </div>
        </div>
        <p className="a-side-cas">Viettel-CA · VNPT-CA · EasyCA · FastCA · BKAV-CA</p>
      </aside>
      <main className="a-main">
        <Link to="/" className="a-main-brand">
          <BrandLockup />
        </Link>
        <div className="a-card">{children}</div>
        <p className="a-legal">
          <Link to="/terms">Điều khoản</Link> · <Link to="/privacy">Bảo mật</Link> · <a href="mailto:info@pdfsign.vn">info@pdfsign.vn</a>
        </p>
      </main>
    </div>
  );
}
