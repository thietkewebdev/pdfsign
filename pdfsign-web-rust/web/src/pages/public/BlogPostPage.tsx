import { marked } from "marked";
import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { BLOG_POSTS, getPostBySlug } from "../../content/blog";
import { WINDOWS_APP_VERSION } from "../../homeContent";
import { formatViDate } from "./BlogIndexPage";
import NotFoundPage from "./NotFoundPage";
import { CtaPanel, PageHeader } from "./parts";

marked.setOptions({ gfm: true, breaks: false });

export default function BlogPostPage() {
  const { slug = "" } = useParams();
  const post = getPostBySlug(slug);
  // Body is our own trusted, static content (migrated from pdfsign.vn).
  const html = useMemo(() => (post ? (marked.parse(post.content, { async: false }) as string) : ""), [post]);
  if (!post) return <NotFoundPage />;
  const related = BLOG_POSTS.filter((p) => p.slug !== post.slug).slice(0, 3);

  return (
    <>
      <PageHeader
        crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Blog & Hướng dẫn", to: "/blog" }, { name: post.title }]}
        title={post.title}
        lead={post.description}
      >
        <p className="post-meta">
          {post.category}, <time dateTime={post.date}>{formatViDate(post.date)}</time>, đọc {post.readingTime}
        </p>
      </PageHeader>
      <div className="pub-wrap pub-body">
        <article className="prose">
          <aside className="post-note">
            PDFSignPro Cloud nay là <strong>PDFSign</strong>. Phần mềm PDFSignPro Signer được thay bằng app PDFSign {WINDOWS_APP_VERSION} cho
            Windows: cửa sổ ký gọn chỉ hỏi PIN, tự nhận loại token. <Link to="/signer">Tải app mới</Link>.
          </aside>
          <div dangerouslySetInnerHTML={{ __html: html }} />
        </article>
        <CtaPanel />
        <section className="related">
          <h2>Bài viết khác</h2>
          <ul className="post-list compact">
            {related.map((p) => (
              <li key={p.slug}>
                <Link to={`/blog/${p.slug}`} className="post-card">
                  <span className="post-cat">{p.category}</span>
                  <h3>{p.title}</h3>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
