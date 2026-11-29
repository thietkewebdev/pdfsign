import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { BrandLockup } from "./Brand";
import Icon from "./Icon";
import { api, uploadPdf, type User } from "../api";
import { planLabel } from "../plans";
import { useToast } from "../toast";

type QuotaLite = { plan: string; monthlyFileQuota: number | null; quotaUsed: number; trialFilesUsed: number; trialFilesLimit: number };

const groups = [
  {
    label: "Làm việc",
    items: [
      { to: "/dashboard", label: "Tổng quan", icon: "home" },
      { to: "/documents", label: "Tài liệu", icon: "file" },
      { to: "/yeu-cau-ky", label: "Yêu cầu ký", icon: "send" },
      { to: "/templates", label: "Mẫu chữ ký", icon: "stamp" },
      { to: "/verify", label: "Xác minh", icon: "shield" },
    ],
  },
  {
    label: "Tài khoản",
    items: [{ to: "/settings", label: "Cài đặt & gói", icon: "gear" }],
  },
];

function initials(user: User) {
  const src = (user.name || user.email.split("@")[0]).trim();
  const parts = src.split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : src.slice(0, 2);
  return s.toUpperCase();
}

export default function AppShell({
  user,
  onLogout,
  children,
}: {
  user: User;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [quota, setQuota] = useState<QuotaLite | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();

  useEffect(() => {
    // Re-read when the plan changes (e.g. right after a VietQR payment).
    api<QuotaLite>("/billing/quota").then(setQuota).catch(() => undefined);
  }, [user.plan]);

  const all = [
    ...groups,
    ...(user.role?.toUpperCase() === "ADMIN"
      ? [{ label: "Hệ thống", items: [{ to: "/admin", label: "Quản trị", icon: "users" }] }]
      : []),
  ];
  const plan = { name: planLabel(quota?.plan || user.plan) };
  const limit = quota ? (quota.monthlyFileQuota ?? quota.trialFilesLimit) : null;
  const used = quota ? (quota.monthlyFileQuota != null ? quota.quotaUsed : quota.trialFilesUsed) : 0;
  const unlimited = quota && quota.plan !== "free" && quota.monthlyFileQuota == null;

  function pick() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      setBusy(true);
      try {
        const res = await uploadPdf(f);
        nav(`/d/${res.publicId}`);
      } catch (e) {
        toast.push(e instanceof Error ? e.message : "Tải lên lỗi", "err");
      } finally {
        setBusy(false);
      }
    };
    input.click();
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <BrandLockup dark />
        <button className="btn btn-primary side-cta" onClick={pick} disabled={busy}>
          <Icon name="pen" size={16} /> {busy ? "Đang tải lên…" : "Ký tài liệu"}
        </button>
        <nav className="nav">
          {all.map((g) => (
            <div key={g.label} className="nav-group">
              <span className="nav-label">{g.label}</span>
              {g.items.map((l) => (
                <NavLink key={l.to} to={l.to} className={({ isActive }) => (isActive ? "active" : "")}>
                  <Icon name={l.icon} size={17} />
                  {l.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <Link to="/settings" className="side-plan">
            <span className="side-plan-top">
              <Icon name="crown" size={13} /> Gói {plan.name}
            </span>
            {quota &&
              (unlimited ? (
                <span className="side-plan-sub">Không giới hạn lượt ký</span>
              ) : limit ? (
                <>
                  <span className="side-plan-sub">
                    Đã ký {used}/{limit} file tháng này
                  </span>
                  <span className="side-meter">
                    <i style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
                  </span>
                </>
              ) : null)}
          </Link>
          <div className="side-user">
            <span className="avatar">{initials(user)}</span>
            <div className="side-user-text">
              <strong>{user.name || user.email.split("@")[0]}</strong>
              <span>{user.email}</span>
            </div>
            <button className="icon-btn" onClick={onLogout} title="Đăng xuất" aria-label="Đăng xuất">
              <Icon name="logout" size={16} />
            </button>
          </div>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
