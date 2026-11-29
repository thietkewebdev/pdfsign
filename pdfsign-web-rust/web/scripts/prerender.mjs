// Writes one HTML file per public URL (full <head> + rendered body) into dist/,
// plus dist/app.html (SPA shell for app routes), dist/404.html and sitemap.xml.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const ssr = await import(pathToFileURL(path.join(root, "dist-ssr", "entry-server.js")).href);
const { render, PAGES, NOT_FOUND_META, APP_META, SITE_URL, SITE_NAME, OG_IMAGE } = ssr;

const template = fs.readFileSync(path.join(dist, "index.html"), "utf8");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// JSON-LD inside <script>: escape "<" so content can never close the tag.
const ld = (o) => JSON.stringify(o).replace(/</g, "\\u003c");

function head(meta) {
  const url = SITE_URL + (meta.path === "/" ? "" : meta.path);
  const tags = [
    `<title>${esc(meta.title)}</title>`,
    `<meta name="description" content="${esc(meta.description)}" />`,
    meta.keywords?.length ? `<meta name="keywords" content="${esc(meta.keywords.join(", "))}" />` : "",
    `<meta name="robots" content="${meta.index ? "index, follow, max-image-preview:large" : "noindex, follow"}" />`,
  ];
  if (meta.index) {
    tags.push(
      `<link rel="canonical" href="${esc(url)}" />`,
      `<meta property="og:type" content="${meta.ogType || "website"}" />`,
      `<meta property="og:site_name" content="${esc(SITE_NAME)}" />`,
      `<meta property="og:locale" content="vi_VN" />`,
      `<meta property="og:url" content="${esc(url)}" />`,
      `<meta property="og:title" content="${esc(meta.ogTitle || meta.title)}" />`,
      `<meta property="og:description" content="${esc(meta.ogDescription || meta.description)}" />`,
      `<meta property="og:image" content="${OG_IMAGE}" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta property="og:image:alt" content="${esc(meta.ogTitle || meta.title)}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${esc(meta.ogTitle || meta.title)}" />`,
      `<meta name="twitter:description" content="${esc(meta.ogDescription || meta.description)}" />`,
      `<meta name="twitter:image" content="${OG_IMAGE}" />`,
    );
  }
  for (const o of meta.jsonLd || []) tags.push(`<script type="application/ld+json">${ld(o)}</script>`);
  return tags.filter(Boolean).join("\n    ");
}

function page(meta, body) {
  return template
    .replace(/<title>[\s\S]*?<\/title>/, head(meta))
    .replace('<div id="root"></div>', `<div id="root">${body}</div>`);
}

function write(rel, html) {
  const file = path.join(dist, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

// SPA shell for app routes (dashboard, documents…): never indexed.
write("app.html", page(APP_META, ""));

let count = 0;
for (const meta of PAGES) {
  const body = render(meta.path);
  if (!body || body.length < 200) throw new Error(`prerender produced an empty page for ${meta.path}`);
  write(meta.path === "/" ? "index.html" : path.join(meta.path, "index.html"), page(meta, body));
  count++;
}
write("404.html", page(NOT_FOUND_META, render("/__not-found__")));

const urls = PAGES.filter((p) => p.index && p.sitemap)
  .map((p) => {
    const loc = SITE_URL + (p.path === "/" ? "/" : p.path);
    return `  <url><loc>${loc}</loc>${p.sitemap.lastmod ? `<lastmod>${p.sitemap.lastmod}</lastmod>` : ""}<changefreq>${p.sitemap.changefreq}</changefreq><priority>${p.sitemap.priority}</priority></url>`;
  })
  .join("\n");
write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
fs.rmSync(path.join(root, "dist-ssr"), { recursive: true, force: true });
console.log(`prerendered ${count} pages + 404 + app shell + sitemap (${PAGES.filter((p) => p.index).length} URLs)`);
