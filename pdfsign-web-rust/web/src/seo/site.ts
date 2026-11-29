/**
 * Per-URL SEO metadata. Shared by the client (title on navigation) and the
 * build-time prerender (full <head> for crawlers).
 *
 * Titles/descriptions/keywords are carried over from the live pdfsign.vn so
 * rankings survive the move (see docs/seo-migration.md). Only the brand suffix
 * changes from "PDFSignPro Cloud" to "PDFSign".
 */
import { BLOG_POSTS } from "../content/blog";
import { DOCS_FAQ } from "../content/docsService";
import { FAQ_ITEMS } from "../content/faq";
import { HOME, HOME_FACTS, WINDOWS_APP_VERSION } from "../homeContent";

export const SITE_URL = "https://pdfsign.vn";
export const SITE_NAME = "PDFSign";
// New file name whenever the picture changes, so Zalo/Facebook fetch it again.
export const OG_IMAGE = `${SITE_URL}/og-v2.png`;

export type PageMeta = {
  path: string;
  title: string;
  description: string;
  keywords?: string[];
  ogTitle?: string;
  ogDescription?: string;
  ogType?: "website" | "article";
  /** Crawlers may index this URL (sitemap + robots meta). */
  index: boolean;
  sitemap?: { priority: number; changefreq: "weekly" | "monthly" | "yearly"; lastmod?: string };
  jsonLd?: object[];
};

const HOME_KEYWORDS = ["ký số PDF", "chữ ký số PDF", "USB Token", "PAdES", "PDF signing", "Viettel", "EasyCA", "FastCA"];

export const ORGANIZATION_LD = {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": `${SITE_URL}/#org`,
  name: SITE_NAME,
  alternateName: ["pdfsign.vn", "PDFSignPro Cloud"],
  legalName: HOME.company.name,
  taxID: HOME.company.taxId,
  url: SITE_URL,
  logo: `${SITE_URL}/icon-512.png`,
  email: HOME.company.email,
  telephone: HOME_FACTS.hotlineTel ? `+84${HOME_FACTS.hotlineTel.slice(1)}` : undefined,
  address: { "@type": "PostalAddress", streetAddress: HOME_FACTS.address, addressCountry: "VN" },
  sameAs: HOME_FACTS.zaloUrl ? [HOME_FACTS.zaloUrl] : [],
};

const WEBSITE_LD = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  "@id": `${SITE_URL}/#website`,
  name: "pdfsign.vn",
  url: SITE_URL,
  inLanguage: "vi-VN",
  publisher: { "@id": `${SITE_URL}/#org` },
};

const SOFTWARE_LD = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "PDFSign cho Windows",
  operatingSystem: "Windows 10, Windows 11",
  applicationCategory: "BusinessApplication",
  softwareVersion: WINDOWS_APP_VERSION,
  downloadUrl: `${SITE_URL}/downloads/PDFSign-setup.exe`,
  offers: { "@type": "Offer", price: "0", priceCurrency: "VND" },
  publisher: { "@id": `${SITE_URL}/#org` },
};

function faqLd(items: readonly { question: string; answer: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}

function breadcrumb(items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      item: `${SITE_URL}${it.path}`,
    })),
  };
}

const TODAY = new Date().toISOString().slice(0, 10);

export const PAGES: PageMeta[] = [
  {
    path: "/",
    title: "Ký số PDF online bằng USB Token | PDFSign",
    description:
      "Ký số PDF miễn phí, chuẩn PAdES với USB Token. Tải PDF lên, đặt vị trí chữ ký, ký số trên Windows. Hỗ trợ Viettel, EasyCA, FastCA.",
    keywords: HOME_KEYWORDS,
    ogTitle: "Ký số PDF online bằng USB Token | PDFSign",
    index: true,
    sitemap: { priority: 1, changefreq: "weekly", lastmod: TODAY },
    jsonLd: [ORGANIZATION_LD, WEBSITE_LD, SOFTWARE_LD, faqLd(HOME.faq.items.map((f) => ({ question: f.q, answer: f.a })))],
  },
  {
    path: "/sign-pdf",
    title: "Ký PDF Online Miễn Phí — Vẽ, Gõ hoặc Tải Chữ Ký | PDFSign",
    description:
      "Sign PDF online miễn phí: vẽ chữ ký, gõ tên hoặc tải ảnh chữ ký tay, đặt lên PDF và tải về ngay. Không cần cài phần mềm. Cần giá trị pháp lý? Nâng cấp ký số USB Token trên pdfsign.vn.",
    keywords: ["ký PDF online", "sign PDF", "ký PDF miễn phí", "chữ ký điện tử PDF", "vẽ chữ ký PDF", "upload chữ ký PDF", "ký hợp đồng PDF"],
    ogTitle: "Ký PDF Online Miễn Phí | pdfsign.vn",
    ogDescription: "Vẽ, gõ hoặc tải chữ ký lên PDF trong trình duyệt — nhanh, miễn phí, không cần USB Token.",
    index: true,
    sitemap: { priority: 0.95, changefreq: "weekly", lastmod: TODAY },
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        name: "pdfsign.vn — Ký PDF Online",
        url: `${SITE_URL}/sign-pdf`,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Any",
        offers: { "@type": "Offer", price: "0", priceCurrency: "VND" },
        description: "Công cụ ký PDF online: vẽ chữ ký, gõ tên hoặc tải ảnh chữ ký và gắn vào file PDF.",
      },
      breadcrumb([
        { name: "Trang chủ", path: "/" },
        { name: "Ký PDF online", path: "/sign-pdf" },
      ]),
    ],
  },
  {
    path: "/faq",
    title: "Câu hỏi thường gặp | PDFSign",
    description: "Giải đáp các thắc mắc phổ biến về PDFSign: USB Token, pháp lý, Adobe verify, bảo mật, phí sử dụng.",
    index: true,
    sitemap: { priority: 0.9, changefreq: "monthly", lastmod: TODAY },
    jsonLd: [faqLd(FAQ_ITEMS), breadcrumb([{ name: "Trang chủ", path: "/" }, { name: "Câu hỏi thường gặp", path: "/faq" }])],
  },
  {
    path: "/blog",
    title: "Blog & Hướng dẫn | PDFSign",
    description: "Hướng dẫn ký số PDF, kiến thức chữ ký số, mẹo sử dụng USB Token và PDFSign.",
    index: true,
    sitemap: { priority: 0.9, changefreq: "weekly", lastmod: TODAY },
    jsonLd: [breadcrumb([{ name: "Trang chủ", path: "/" }, { name: "Blog & Hướng dẫn", path: "/blog" }])],
  },
  ...BLOG_POSTS.map<PageMeta>((p) => ({
    path: `/blog/${p.slug}`,
    title: `${p.title} | PDFSign`,
    description: p.description,
    ogTitle: p.title,
    ogType: "article",
    index: true,
    sitemap: { priority: 0.7, changefreq: "monthly", lastmod: p.date },
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: p.title,
        description: p.description,
        datePublished: p.date,
        dateModified: p.date,
        inLanguage: "vi-VN",
        image: OG_IMAGE,
        author: { "@type": "Organization", name: SITE_NAME, url: SITE_URL },
        publisher: { "@id": `${SITE_URL}/#org` },
        mainEntityOfPage: `${SITE_URL}/blog/${p.slug}`,
      },
      breadcrumb([
        { name: "Trang chủ", path: "/" },
        { name: "Blog & Hướng dẫn", path: "/blog" },
        { name: p.title, path: `/blog/${p.slug}` },
      ]),
    ],
  })),
  {
    path: "/signer",
    title: "Tải phần mềm ký số PDF online cho Windows | PDFSign",
    description:
      "Ký số PDF online miễn phí bằng USB Token. Tải PDF lên, đặt vị trí chữ ký, ký số chuẩn PAdES. Hỗ trợ Viettel, EasyCA, FastCA.",
    keywords: ["tải phần mềm ký số", "phần mềm ký số PDF", "PDFSign Signer", "ký số USB Token Windows"],
    index: true,
    sitemap: { priority: 0.8, changefreq: "monthly", lastmod: TODAY },
    jsonLd: [SOFTWARE_LD, breadcrumb([{ name: "Trang chủ", path: "/" }, { name: "Tải phần mềm ký online", path: "/signer" }])],
  },
  {
    path: "/ky-hop-dong-online",
    title: "Ký hợp đồng online, gửi đối tác ký bằng chữ ký số | PDFSign",
    description:
      "Gửi hợp đồng, phụ lục, biên bản nghiệm thu cho đối tác ký online. Ký số USB Token hoặc ký điện tử OTP, tự đánh số, mã QR xác minh, nhắc hết hạn. Miễn phí 1 văn bản mỗi tháng.",
    ogTitle: "Gửi hợp đồng, biên bản cho đối tác ký online",
    keywords: ["ký hợp đồng online", "gửi hợp đồng ký online", "ký số hợp đồng", "ký biên bản nghiệm thu online", "chữ ký số hợp đồng", "ký hợp đồng từ xa"],
    index: true,
    sitemap: { priority: 0.9, changefreq: "monthly", lastmod: TODAY },
    jsonLd: [faqLd(DOCS_FAQ), breadcrumb([{ name: "Trang chủ", path: "/" }, { name: "Ký hợp đồng online", path: "/ky-hop-dong-online" }])],
  },
  {
    path: "/offline",
    title: "Phần mềm ký số PDF offline cho Windows | PDFSign",
    description: "Tải ứng dụng PDFSign Offline cho Windows. Ký số PDF offline, không cần trình duyệt.",
    keywords: ["ký số PDF offline", "phần mềm ký số offline", "PDFSignPro Offline"],
    index: true,
    sitemap: { priority: 0.8, changefreq: "monthly", lastmod: TODAY },
    jsonLd: [SOFTWARE_LD, breadcrumb([{ name: "Trang chủ", path: "/" }, { name: "Phần mềm ký offline", path: "/offline" }])],
  },
  {
    path: "/terms",
    title: "Điều khoản dịch vụ | PDFSign",
    description: "Điều khoản sử dụng dịch vụ ký số PDF trực tuyến PDFSign.",
    index: true,
    sitemap: { priority: 0.4, changefreq: "yearly", lastmod: TODAY },
  },
  {
    path: "/privacy",
    title: "Chính sách bảo mật | PDFSign",
    description: "Chính sách bảo mật và quyền riêng tư của PDFSign.",
    index: true,
    sitemap: { priority: 0.4, changefreq: "yearly", lastmod: TODAY },
  },
  {
    path: "/verify",
    title: "Xác minh chữ ký số PDF miễn phí | PDFSign",
    description: "Kiểm tra chữ ký số trong file PDF: ai ký, ký lúc nào, chứng thư còn hiệu lực không và file có bị sửa sau khi ký không.",
    index: true,
    sitemap: { priority: 0.6, changefreq: "monthly", lastmod: TODAY },
  },
  {
    path: "/login",
    title: "Đăng nhập | PDFSign",
    description: "Đăng nhập PDFSign để ký số PDF bằng USB Token và quản lý tài liệu đã ký.",
    index: true,
    sitemap: { priority: 0.3, changefreq: "yearly", lastmod: TODAY },
  },
  {
    path: "/register",
    title: "Tạo tài khoản miễn phí | PDFSign",
    description: "Tạo tài khoản PDFSign miễn phí để ký số PDF bằng USB Token, lưu mẫu chữ ký và con dấu.",
    index: false,
  },
];

PAGES.push({
  path: "/forgot-password",
  title: "Quên mật khẩu | PDFSign",
  description: "Đặt lại mật khẩu tài khoản PDFSign qua email.",
  index: false,
});

export const NOT_FOUND_META: PageMeta = {
  path: "/404",
  title: "Không tìm thấy trang | PDFSign",
  description: "Trang bạn tìm không tồn tại hoặc đã được chuyển.",
  index: false,
};

export const APP_META: PageMeta = {
  path: "/app",
  title: "PDFSign - Ký số PDF",
  description: "Ký số PDF bằng USB Token.",
  index: false,
};

export function metaFor(path: string): PageMeta | undefined {
  const clean = path.replace(/\/+$/, "") || "/";
  return PAGES.find((p) => p.path === clean);
}
