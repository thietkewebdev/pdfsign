import { lazy, Suspense, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError, User } from "../api";
import AuthGateModal from "../components/AuthGateModal";
import ContactPlanModal from "../components/ContactPlanModal";
import { checkoutEnabled, useCheckoutEnabled } from "../checkout";
import { BankStrip } from "../components/BankLogos";
import DocsDemo from "../components/DocsDemo";
import Icon from "../components/Icon";
import SigningDemo from "../components/SigningDemo";
import UploadCard from "../components/UploadCard";
import { HOME, HOME_FACTS, WINDOWS_APP_VERSION, WINDOWS_INSTALLER_URL } from "../homeContent";
import { BillingPeriod, CONTACT_PLAN, periodSuffix, Plan, PLANS, PRICING_LEAD, priceFor, YEARLY_BONUS } from "../plans";
import "../home.css";

const CheckoutModal = lazy(() => import("../components/CheckoutModal"));

const CAS = ["Viettel-CA", "VNPT-CA", "EasyCA", "FastCA", "BKAV-CA", "FPT-CA", "CyberLotus"];

const WHY = [
  {
    icon: "shield",
    title: "Giá trị pháp lý như chữ ký tay",
    body: "Ký bằng chứng thư số của tổ chức được cấp phép, chuẩn PAdES, có giá trị theo Luật Giao dịch điện tử 2023. Adobe Acrobat hiện trạng thái hợp lệ.",
  },
  {
    icon: "pen",
    title: "Nhiều ô ký và ký nháy",
    body: "Đặt nhiều ô chữ ký trong một lần ký, tự ký nháy các trang còn lại. Chỉ nhập PIN một lần.",
  },
  {
    icon: "stamp",
    title: "Mẫu chữ ký có con dấu",
    body: "Lưu mẫu chữ ký với ảnh con dấu, chữ ký tay, chọn dòng chữ hiển thị. Dùng lại cho mọi file.",
  },
];

export default function LandingPage({ user, onAuth }: { user: User | null; onAuth: (u: User) => void }) {
  const [gateOpen, setGateOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [billing, setBilling] = useState<BillingPeriod>("monthly");
  const [contactPlan, setContactPlan] = useState<Plan | null>(null);
  const [buyPlan, setBuyPlan] = useState<Plan | null>(null);
  const checkoutOn = useCheckoutEnabled();
  const [resume, setResume] = useState<{ key: number; file: File | null }>({ key: 0, file: null });
  const nav = useNavigate();
  const facts = HOME_FACTS;

  /** Paid plan CTA: VietQR checkout when it is on, otherwise contact sales. */
  async function choosePlan(t: Plan) {
    const on = checkoutOn ?? (await checkoutEnabled());
    if (!on) return setContactPlan(t);
    if (!user) {
      nav(`/register?next=${encodeURIComponent(`/settings?buy=${t.id}&period=${billing}`)}`);
      return;
    }
    setBuyPlan(t);
  }

  function gate(e: unknown, file: File) {
    if (e instanceof ApiError && e.code === "GUEST_LIMIT_REACHED") {
      setPendingFile(file);
      setGateOpen(true);
      return true;
    }
    return false;
  }

  async function onAuthed(u: User) {
    onAuth(u);
    setGateOpen(false);
    if (pendingFile) {
      // Re-mount the card with the file so the upload resumes after sign-in.
      setResume((r) => ({ key: r.key + 1, file: pendingFile }));
      setPendingFile(null);
    }
  }

  const scrollToUpload = () => document.getElementById("upload")?.scrollIntoView({ behavior: "smooth", block: "center" });

  return (
    <div className="lp">
      <section className="lp-hero">
        <div className="lp-hero-bg" aria-hidden="true" />
        <div className="home-wrap lp-hero-grid">
          <div className="lp-hero-copy">
            <p className="lp-pill">
              <span className="lp-pill-dot" /> Dùng được với token Viettel-CA, VNPT-CA, EasyCA, FastCA, BKAV-CA
            </p>
            <h1>Ký số PDF online bằng USB Token</h1>
            <p className="lp-lead">
              Ký tài liệu PDF chuyên nghiệp và đúng pháp lý ngay trên trình duyệt: tải file lên, kéo ô chữ ký vào chỗ cần ký, cắm token, nhập
              PIN. Khóa ký không bao giờ rời khỏi token của bạn.
            </p>
            <div id="upload" className="lp-upload">
              <UploadCard key={resume.key} initialFile={resume.file} onUploaded={(id) => nav(`/d/${id}`)} onError={gate} />
            </div>
            <p className="lp-alt">
              Không có USB Token? <Link to="/sign-pdf">Ký PDF bằng ảnh chữ ký, miễn phí</Link>
            </p>
          </div>
          <SigningDemo />
        </div>
      </section>

      <section className="lp-cas" aria-label="Nhà cung cấp chứng thư số hỗ trợ">
        <div className="home-wrap lp-cas-inner">
          <span>Chạy với USB Token của</span>
          <ul>
            {CAS.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      </section>

      <DocsDemo loggedIn={!!user} />

      <section className="lp-section" id="why-pdfsign">
        <div className="home-wrap">
          <h2 className="lp-h2">Tại sao chọn pdfsign.vn?</h2>
          <p className="lp-sub">Ký nhanh như dùng web, an toàn như ký trên máy. Một app cho mọi loại token.</p>
          <div className="lp-bento">
            <article className="lp-card lp-key">
              <h3>Khóa ký không bao giờ rời khỏi token</h3>
              <p>
                Việc ký diễn ra trong app PDFSign trên máy bạn. Máy chủ chỉ nhận lại file đã ký, không bao giờ thấy khóa riêng hay mã PIN.
              </p>
              <ol className="lp-flow">
                <li>
                  <span className="lp-flow-ico">
                    <Icon name="file" size={18} />
                  </span>
                  <div>
                    <b>Trình duyệt</b>
                    <span>Chọn file, đặt ô ký</span>
                  </div>
                </li>
                <li className="hot">
                  <span className="lp-flow-ico">
                    <Icon name="shield" size={18} />
                  </span>
                  <div>
                    <b>App PDFSign + USB Token</b>
                    <span>Nhập PIN, ký ngay trên máy</span>
                  </div>
                </li>
                <li>
                  <span className="lp-flow-ico">
                    <Icon name="check" size={18} />
                  </span>
                  <div>
                    <b>Máy chủ PDFSign</b>
                    <span>Chỉ nhận file đã ký, gói Miễn phí tự xóa sau 2 ngày</span>
                  </div>
                </li>
              </ol>
            </article>
            <article className="lp-card lp-verify">
              <h3>Quản lý tập trung, xác minh trong một giây</h3>
              <p>Mọi file đã ký nằm trong bảng điều khiển. Kéo file vào trang Xác minh để biết ai ký, ký lúc nào, có bị sửa không.</p>
              <dl className="lp-vcard">
                <div className="lp-vcard-head">
                  <Icon name="shield" size={16} /> Chữ ký hợp lệ
                </div>
                <div>
                  <dt>Người ký</dt>
                  <dd>CÔNG TY TNHH AN PHÁT</dd>
                </div>
                <div>
                  <dt>Nhà cung cấp</dt>
                  <dd>EasyCA</dd>
                </div>
                <div>
                  <dt>Mức chữ ký</dt>
                  <dd>PAdES B-LT</dd>
                </div>
                <div>
                  <dt>Nội dung</dt>
                  <dd>Chưa bị sửa sau khi ký</dd>
                </div>
              </dl>
            </article>
            {WHY.map((w) => (
              <article key={w.title} className="lp-card lp-mini">
                <span className="lp-mini-ico">
                  <Icon name={w.icon} size={18} />
                </span>
                <h3>{w.title}</h3>
                <p>{w.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section lp-how" id="cach-hoat-dong">
        <div className="home-wrap">
          <h2 className="lp-h2">{HOME.how.title}</h2>
          <p className="lp-sub">{HOME.how.lead}</p>
          <ol className="lp-steps">
            {HOME.how.steps.map((s, i) => (
              <li key={s.title}>
                <span className="lp-step-n">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="lp-section lp-app" id="tai-app">
        <div className="home-wrap lp-app-grid">
          <div>
            <h2 className="lp-h2">App PDFSign cho Windows</h2>
            <p className="lp-sub">
              Cài một lần, không cần quyền Administrator. Mỗi lần bấm Ký trên web, một cửa sổ nhỏ hiện lên hỏi PIN, tự nhận token đang cắm. Cùng
              app còn ký offline hàng loạt file ngay trên máy.
            </p>
            <div className="lp-app-actions">
              <a className="btn btn-primary btn-lg" href={WINDOWS_INSTALLER_URL}>
                <Icon name="download" size={18} /> Tải app Windows
              </a>
              <Link className="btn btn-ghost btn-lg lp-ghost-dark" to="/signer">
                Hướng dẫn cài đặt
              </Link>
            </div>
            <p className="lp-app-meta">
              Phiên bản {WINDOWS_APP_VERSION}, Windows 10/11 64-bit, {facts.windowsAppSizeMb} MB, miễn phí. Cần ký không có mạng?{" "}
              <Link to="/offline">Ký số PDF offline</Link>.
            </p>
          </div>
          <div className="lp-quick" aria-hidden="true">
            <div className="lp-quick-bar">
              <span className="lp-quick-logo">✓</span> PDFSign
            </div>
            <div className="lp-quick-body">
              <div className="lp-quick-file">
                <Icon name="file" size={16} /> hop-dong-dich-vu.pdf, 2 ô ký, ký nháy 6 trang
              </div>
              <label>Chứng thư</label>
              <div className="lp-quick-field">
                <span className="lp-dot-ok" /> Nguyễn Văn An, EasyCA, còn hạn tới 03/2028
              </div>
              <label>Mã PIN</label>
              <div className="lp-quick-field lp-quick-pin">••••••</div>
              <div className="lp-quick-btn">Ký</div>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-section lp-nousb">
        <div className="home-wrap lp-nousb-inner">
          <div>
            <h2 className="lp-h3">Chỉ cần ký nhanh, không có USB Token?</h2>
            <p>Vẽ, gõ tên hoặc tải ảnh chữ ký tay lên PDF ngay trên trình duyệt. Miễn phí, file không rời khỏi máy bạn.</p>
          </div>
          <Link className="btn btn-ghost" to="/sign-pdf">
            Mở công cụ ký PDF
          </Link>
        </div>
      </section>

      <section className="lp-section lp-pricing" id="pricing">
        <span id="bang-gia" className="lp-anchor" />
        <div className="home-wrap">
          <div className="lp-pricing-head">
            <div>
              <h2 className="lp-h2">Bảng giá</h2>
              <p className="lp-sub">{PRICING_LEAD}</p>
            </div>
            <div className="billing-toggle" role="group" aria-label="Chu kỳ thanh toán">
              <button type="button" className={billing === "monthly" ? "active" : ""} onClick={() => setBilling("monthly")}>
                Theo tháng
              </button>
              <button type="button" className={billing === "yearly" ? "active" : ""} onClick={() => setBilling("yearly")}>
                Theo năm
              </button>
            </div>
          </div>
          {billing === "yearly" && <p className="billing-bonus">{YEARLY_BONUS}</p>}
          <div className="lp-prices">
            {PLANS.map((t) => (
              <article key={t.id} className={`lp-price ${t.featured ? "featured" : ""}`}>
                {t.badge && <span className="lp-price-badge">{t.badge}</span>}
                <h3>{t.name}</h3>
                <p className="lp-price-blurb">{t.blurb}</p>
                <div className="lp-price-amt">
                  {priceFor(t, billing)}
                  <span>{periodSuffix(billing)}</span>
                </div>
                <ul>
                  {t.features.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                {t.id === "free" ? (
                  <button type="button" className="btn btn-ghost" onClick={scrollToUpload}>
                    {t.cta}
                  </button>
                ) : (
                  <button type="button" className={`btn ${t.featured ? "btn-primary" : "btn-ghost"}`} onClick={() => choosePlan(t)}>
                    {t.cta}
                  </button>
                )}
              </article>
            ))}
            <article className="lp-price lp-price-contact">
              <h3>Doanh nghiệp</h3>
              <p className="lp-price-blurb">{CONTACT_PLAN.title}</p>
              <div className="lp-price-amt">Liên hệ</div>
              <ul>
                <li>Số file mỗi tháng theo nhu cầu</li>
                <li>Dung lượng lưu trữ riêng</li>
                <li>Hóa đơn, hợp đồng theo công ty</li>
                <li>Hỗ trợ cài đặt tận nơi</li>
              </ul>
              <a className="btn btn-ghost" href={facts.zaloUrl || "https://zalo.me/0984056777"} target="_blank" rel="noreferrer">
                Nhắn Zalo tư vấn
              </a>
            </article>
          </div>
          <div className="lp-paywith">
            <p>Thanh toán VietQR bằng app của mọi ngân hàng, gói bật ngay khi tiền về</p>
            <BankStrip />
          </div>
        </div>
      </section>

      <section className="lp-section lp-faq" id="faq">
        <div className="home-wrap lp-faq-grid">
          <div>
            <h2 className="lp-h2">Câu hỏi thường gặp</h2>
            <p className="lp-sub">
              Chưa thấy câu trả lời? Gọi {facts.hotline} hoặc nhắn Zalo, chúng tôi trả lời trong giờ hành chính.
            </p>
            <Link className="linkish" to="/faq">
              Xem thêm câu hỏi thường gặp
            </Link>
          </div>
          <div className="faq-list">
            {HOME.faq.items.map((item, i) => (
              <details key={item.q} className="faq-item" open={i === 0}>
                <summary>
                  <h3>{item.q}</h3>
                </summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section lp-final" id="contact">
        <div className="home-wrap">
          <div className="lp-final-band">
            <div>
              <h2>Ký file đầu tiên trong một phút</h2>
              <p>Ký thử miễn phí 2 file, không cần đăng ký, không cần thẻ. Cần tư vấn gói doanh nghiệp, gọi hoặc nhắn Zalo.</p>
            </div>
            <div className="lp-final-actions">
              <button type="button" className="btn btn-on-brand" onClick={scrollToUpload}>
                Tải PDF lên và ký
              </button>
              {facts.zaloUrl && (
                <a className="btn btn-on-brand-ghost" href={facts.zaloUrl} target="_blank" rel="noreferrer">
                  Zalo {facts.hotline}
                </a>
              )}
              {!user && (
                <Link className="btn btn-on-brand-ghost" to="/register">
                  Tạo tài khoản
                </Link>
              )}
            </div>
          </div>
        </div>
      </section>

      <AuthGateModal
        open={gateOpen}
        onClose={() => setGateOpen(false)}
        onAuth={onAuthed}
        resumeHint="Đã dùng hết 2 file ký thử dành cho khách. Đăng nhập hoặc tạo tài khoản miễn phí (5 file mỗi tháng) để tiếp tục ký file này."
      />
      {buyPlan && (
        <Suspense fallback={null}>
          <CheckoutModal
            plan={buyPlan}
            period={billing}
            onClose={() => setBuyPlan(null)}
            onPaid={() => api<User>("/auth/me").then(onAuth).catch(() => {})}
          />
        </Suspense>
      )}
      <ContactPlanModal open={!!contactPlan} plan={contactPlan} periodLabel={billing === "yearly" ? "năm" : "tháng"} onClose={() => setContactPlan(null)} />
    </div>
  );
}
