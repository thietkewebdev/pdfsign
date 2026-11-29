import { Link } from "react-router-dom";
import { BrandLockup } from "./Brand";
import type { User } from "../api";
import { HOME, HOME_FACTS } from "../homeContent";

/** Internal paths use the router; hash, mail, tel and external links stay plain anchors. */
function SmartLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  if (/^(https?:|mailto:|tel:)/.test(href)) {
    return (
      <a className={className} href={href} {...(href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>
        {children}
      </a>
    );
  }
  if (href.includes("#")) {
    return (
      <a className={className} href={href}>
        {children}
      </a>
    );
  }
  return (
    <Link className={className} to={href}>
      {children}
    </Link>
  );
}

export default function MarketingShell({ children, user }: { children: React.ReactNode; user: User | null }) {
  const cols = [
    { title: "Sản phẩm", links: HOME.footer.product },
    { title: "Phần mềm", links: HOME.footer.software },
    { title: "Hỗ trợ", links: HOME.footer.support },
    { title: "Pháp lý", links: HOME.footer.legal },
  ];
  const actions = user ? (
    <>
      <Link className="btn btn-ghost btn-sm" to="/documents">
        Tài liệu
      </Link>
      <Link className="btn btn-primary btn-sm" to="/dashboard">
        Bảng điều khiển
      </Link>
    </>
  ) : (
    <>
      <Link className="btn btn-ghost btn-sm" to="/login">
        Đăng nhập
      </Link>
      <a className="btn btn-primary btn-sm" href="/#upload">
        Dùng thử miễn phí
      </a>
    </>
  );

  return (
    <div className="mkt home-theme">
      <header className="mkt-header">
        <div className="mkt-header-inner">
          <Link to="/" className="mkt-brand" aria-label="PDFSign, về trang chủ">
            <BrandLockup />
          </Link>
          <nav className="mkt-nav" aria-label="Chính">
            {HOME.nav.map((l) => (
              <SmartLink key={l.href} href={l.href}>
                {l.label}
              </SmartLink>
            ))}
          </nav>
          <div className="mkt-actions">{actions}</div>
          <details className="mkt-burger">
            <summary aria-label="Mở menu">
              <span />
              <span />
              <span />
            </summary>
            <div className="mkt-sheet">
              {HOME.nav.map((l) => (
                <SmartLink key={l.href} href={l.href}>
                  {l.label}
                </SmartLink>
              ))}
              <div className="mkt-sheet-actions">{actions}</div>
            </div>
          </details>
        </div>
      </header>
      <main className="mkt-main">{children}</main>
      <footer className="mkt-footer">
        <div className="home-wrap mkt-footer-grid">
          <div className="mkt-footer-brand">
            <BrandLockup dark />
            <p>{HOME.footer.tagline}</p>
            {HOME_FACTS.hotlineTel && (
              <p className="mkt-footer-contact">
                <a href={`tel:${HOME_FACTS.hotlineTel}`}>Hotline {HOME_FACTS.hotline}</a>
                {HOME_FACTS.zaloUrl && (
                  <a href={HOME_FACTS.zaloUrl} target="_blank" rel="noreferrer">
                    Zalo
                  </a>
                )}
              </p>
            )}
          </div>
          {cols.map((c) => (
            <div key={c.title} className="mkt-footer-col">
              <strong>{c.title}</strong>
              {c.links.map((l) => (
                <SmartLink key={l.label} href={l.href}>
                  {l.label}
                </SmartLink>
              ))}
            </div>
          ))}
        </div>
        <div className="home-wrap foot-legal">
          <p>
            {HOME.company.name}. MST {HOME.company.taxId}.
            {HOME_FACTS.address && <> Địa chỉ: {HOME_FACTS.address}.</>}
          </p>
          <p>© 2026 PDFSign. pdfsign.vn</p>
        </div>
      </footer>
    </div>
  );
}
