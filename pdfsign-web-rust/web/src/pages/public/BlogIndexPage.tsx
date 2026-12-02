import { Link } from "react-router-dom";
import { BLOG_POSTS } from "../../content/blog";
import { CtaPanel, PageHeader } from "./parts";

export function formatViDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d}/${m}/${y}`;
}

export default function BlogIndexPage() {
  return (
    <>
      <PageHeader
        crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Blog & Hướng dẫn" }]}
        title="Blog & Hướng dẫn"
        lead="Hướng dẫn ký số PDF, kiến thức chữ ký số và mẹo dùng USB Token."
      />
      <div className="pub-wrap pub-body">
        <ul className="post-list">
          {BLOG_POSTS.map((p) => (
            <li key={p.slug}>
              <Link to={`/blog/${p.slug}`} className="post-card">
                <span className="post-cat">{p.category}</span>
                <h2>{p.title}</h2>
                <p>{p.description}</p>
                <span className="post-meta">
                  <time dateTime={p.date}>{formatViDate(p.date)}</time>, đọc {p.readingTime}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <CtaPanel />
      </div>
    </>
  );
}
