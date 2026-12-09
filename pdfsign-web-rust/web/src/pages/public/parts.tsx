import { Link } from "react-router-dom";
import "../../public.css";

export type Crumb = { name: string; to?: string };

/** Page header for content pages: breadcrumb (matches BreadcrumbList JSON-LD), H1, lead. */
export function PageHeader({
  crumbs,
  title,
  lead,
  children,
}: {
  crumbs: Crumb[];
  title: string;
  lead?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="pub-head">
      <div className="pub-wrap">
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            {crumbs.map((c, i) => (
              <li key={c.name}>
                {c.to && i < crumbs.length - 1 ? <Link to={c.to}>{c.name}</Link> : <span aria-current="page">{c.name}</span>}
              </li>
            ))}
          </ol>
        </nav>
        <h1>{title}</h1>
        {lead && <p className="pub-lead">{lead}</p>}
        {children}
      </div>
    </header>
  );
}

export function CtaPanel({
  title = "Ký số PDF bằng USB Token ngay trên trình duyệt",
  body = "Tải PDF lên, kéo ô chữ ký vào đúng chỗ, cắm token và nhập PIN. Ký thử miễn phí 2 file, không cần đăng ký.",
}: {
  title?: string;
  body?: string;
}) {
  return (
    <aside className="pub-cta">
      <div>
        <strong>{title}</strong>
        <p>{body}</p>
      </div>
      <div className="pub-cta-actions">
        <Link className="btn btn-primary" to="/#upload">
          Ký thử miễn phí
        </Link>
        <Link className="btn btn-ghost" to="/signer">
          Tải app Windows
        </Link>
      </div>
    </aside>
  );
}
