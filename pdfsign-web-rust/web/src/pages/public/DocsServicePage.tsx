import { useState } from "react";
import { Link } from "react-router-dom";
import type { User } from "../../api";
import DocsDemo from "../../components/DocsDemo";
import Icon from "../../components/Icon";
import { DOCS_FAQ } from "../../content/docsService";
import "../../home.css";
import "../../docs-page.css";

const START = "/van-ban-ky/moi";

const TYPES = [
  { p: "HĐ", t: "Hợp đồng", d: "Mua bán, dịch vụ, thuê, hợp tác. Ghi giá trị, ngày hiệu lực và ngày hết hạn." },
  { p: "PLHĐ", t: "Phụ lục hợp đồng", d: "Gia hạn, đổi giá, bổ sung hạng mục, gắn vào hợp đồng gốc." },
  { p: "BG", t: "Báo giá", d: "Gửi báo giá có chữ ký số của công ty, khách xác nhận ngay trên mạng." },
  { p: "BBNT", t: "Biên bản nghiệm thu", d: "Nghiệm thu hàng hóa, dịch vụ, công trình giữa hai bên." },
  { p: "BBBG", t: "Biên bản bàn giao", d: "Bàn giao thiết bị, tài sản, hồ sơ, có đủ chữ ký các bên." },
  { p: "BBTL", t: "Biên bản thanh lý", d: "Thanh lý hợp đồng khi hoàn thành, nằm chung bộ hồ sơ." },
  { p: "BBLV", t: "Biên bản làm việc", d: "Ghi nhận buổi làm việc, thống nhất giữa các bên." },
  { p: "VB", t: "Văn bản khác", d: "Thỏa thuận, cam kết, xác nhận… bất kỳ PDF nào cần nhiều bên ký." },
];

const FLOW = [
  { t: "Tải PDF lên", d: "File hợp đồng của chính công ty bạn, không cần làm theo mẫu. Một văn bản tối đa 10 file." },
  { t: "Chọn loại, số tự đánh", d: "PDFSign đặt số theo loại và năm, in số cùng mã QR xác minh lên file trước khi ký." },
  { t: "Thêm người ký theo thứ tự", d: "Tên, email, ký thay mặt công ty nào, MST, chức vụ. Thêm người nhận bản sao nếu cần." },
  { t: "Đặt ô chữ ký", d: "Kéo ô ký của từng người vào đúng chỗ trên từng file." },
  { t: "Gửi và theo dõi", d: "Email mời đi lần lượt, tự nhắc sau 48 giờ. Bạn thấy ai đã mở, ai đã ký, theo từng phút." },
];

const MANAGE = [
  { icon: "file", t: "Sổ văn bản", d: "Mọi văn bản đã gửi ở một chỗ. Lọc theo loại, trạng thái, tìm theo số, tên, đối tác. Xuất Excel để báo cáo." },
  { icon: "copy", t: "Bộ hồ sơ", d: "Phụ lục, biên bản nghiệm thu, thanh lý gắn vào hợp đồng gốc. Mở hợp đồng là thấy cả bộ." },
  { icon: "clock", t: "Nhắc hết hạn", d: "Ghi ngày hết hạn, PDFSign gửi email nhắc trước 30 ngày và 7 ngày để kịp gia hạn." },
  { icon: "send", t: "Người nhận bản sao", d: "Kế toán, pháp chế không phải ký vẫn nhận đủ file đã ký khi các bên ký xong." },
  { icon: "stamp", t: "Logo công ty", d: "Email mời, trang ký và trang xác minh hiện tên và logo công ty bạn (gói Pro)." },
  { icon: "shield", t: "Chứng từ ký", d: "Ai ký, lúc nào, bằng cách nào, từ IP nào, xác thực email lúc nào. In hoặc lưu PDF làm bằng chứng." },
];

export default function DocsServicePage({ user }: { user: User | null }) {
  const start = user ? START : `/register?next=${encodeURIComponent(START)}`;
  const [open, setOpen] = useState<number | null>(0);

  return (
    <div className="dsp">
      <section className="dsp-hero">
        <div className="home-wrap dsp-hero-grid">
          <div>
            <nav className="dsp-crumbs" aria-label="Breadcrumb">
              <Link to="/">Trang chủ</Link> <span aria-hidden="true">/</span> <span aria-current="page">Ký hợp đồng online</span>
            </nav>
            <h1>Gửi hợp đồng, biên bản cho đối tác ký online</h1>
            <p className="dsp-lead">
              Tải file PDF của bạn lên, PDFSign đánh số, in mã QR xác minh và mời từng bên ký qua email. Bên có USB Token ký số, bên không có ký
              điện tử bằng mã OTP. Không gặp mặt, không in ấn, không chuyển phát.
            </p>
            <div className="dsp-actions">
              <Link className="btn btn-primary btn-lg" to={start}>
                <Icon name="send" size={18} /> Gửi văn bản ký miễn phí
              </Link>
              <a className="btn btn-ghost btn-lg" href="#demo">
                Xem cách hoạt động
              </a>
            </div>
            <ul className="dsp-proof">
              <li>
                <Icon name="check" size={15} /> Đối tác không cần tài khoản
              </li>
              <li>
                <Icon name="check" size={15} /> Ký trên điện thoại được
              </li>
              <li>
                <Icon name="check" size={15} /> Mọi USB Token tại Việt Nam
              </li>
            </ul>
          </div>
          <div className="dsp-hero-art" aria-hidden="true">
            <div className="dsp-sheet back">
              <b>BIÊN BẢN NGHIỆM THU</b>
              <span className="dsp-chip">Số BBNT-2026-0003</span>
              <i />
              <i className="s" />
              <i />
            </div>
            <div className="dsp-sheet front">
              <b>HỢP ĐỒNG CUNG CẤP DỊCH VỤ</b>
              <span className="dsp-chip">Số HĐ-2026-0001</span>
              <i />
              <i className="s" />
              <i />
              <i className="m" />
              <div className="dsp-sigs">
                <div className="dsp-sig e">
                  <svg viewBox="0 0 120 34">
                    <path d="M4 24c8-12 14-17 18-10s-6 14-3 12 11-18 16-15-5 15 0 13 8-12 13-10 0 8 5 7 10-7 15-7 9 3 13 1 11-5 18-5" />
                  </svg>
                  <span>Ký điện tử, OTP email</span>
                </div>
                <div className="dsp-sig d">
                  <em>✓</em>
                  <span>Ký số USB Token, MST khớp</span>
                </div>
              </div>
              <div className="dsp-foot">
                <span>Số: HĐ-2026-0001 | Mã xác minh 6F6KMPAD</span>
                <span className="dsp-qr" />
              </div>
            </div>
            <div className="dsp-badge">
              <Icon name="shield" size={16} /> Đã ký đủ 2/2, có dấu thời gian
            </div>
          </div>
        </div>
      </section>

      <DocsDemo loggedIn={!!user} variant="page" />

      <section className="lp-section">
        <div className="home-wrap">
          <h2 className="lp-h2">Dùng cho mọi giấy tờ hai bên cùng ký</h2>
          <p className="lp-sub">Mỗi loại có ký hiệu số riêng, đánh tự động theo năm. Công ty đã có quy tắc số riêng thì tự nhập số.</p>
          <ul className="dsp-types">
            {TYPES.map((t) => (
              <li key={t.p}>
                <span className="dsp-prefix">{t.p}</span>
                <h3>{t.t}</h3>
                <p>{t.d}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="lp-section dsp-ways">
        <div className="home-wrap">
          <h2 className="lp-h2">Hai cách ký, chọn riêng cho từng người</h2>
          <p className="lp-sub">Bạn chọn cách ký khi thêm người ký. Một văn bản có thể có người ký token và người ký OTP.</p>
          <div className="dsp-ways-grid">
            <article className="dsp-way">
              <p className="dsp-way-k">Ký số bằng USB Token</p>
              <h3>Cho doanh nghiệp, cơ quan đã có chữ ký số</h3>
              <ul>
                <li>Chữ ký số của chứng thư do tổ chức được cấp phép phát hành, có giá trị pháp lý cao nhất</li>
                <li>Ký qua app PDFSign trên Windows, khóa ký không rời khỏi token</li>
                <li>Khai MST công ty thì chỉ nhận token đúng MST đó, cắm nhầm token bị chặn</li>
                <li>Chạy với Viettel-CA, VNPT-CA, EasyCA, FastCA, BKAV-CA và các CA khác</li>
              </ul>
            </article>
            <article className="dsp-way alt">
              <p className="dsp-way-k">Ký điện tử bằng mã OTP</p>
              <h3>Cho cá nhân, đối tác chưa có token</h3>
              <ul>
                <li>Mở link trong email, nhập mã 6 số gửi về email, vẽ hoặc gõ chữ ký</li>
                <li>Ký trên điện thoại hay máy tính, không cài gì, không cần tài khoản</li>
                <li>PDFSign niêm phong bằng chữ ký số của nền tảng kèm email đã xác thực và dấu thời gian, sửa file là phát hiện</li>
                <li>Mọi bước được ghi vào chứng từ ký: thời gian, IP, thiết bị</li>
              </ul>
            </article>
          </div>
        </div>
      </section>

      <section className="lp-section">
        <div className="home-wrap dsp-verify">
          <div>
            <h2 className="lp-h2">Bản in cũng kiểm tra được thật hay giả</h2>
            <p className="lp-sub">
              Trước khi ký, chân mỗi trang được in số văn bản và mã xác minh, trang cuối có mã QR. Ai cầm bản in hay file đều quét được để mở trang
              xác minh trên PDFSign.
            </p>
            <ul className="dsp-ticks">
              <li>Xem loại, số, tên văn bản, công ty phát hành, các bên đã ký và thời gian ký</li>
              <li>Tải file nhận được lên để so dấu vân tay: đúng bản đã ký, bản chưa đủ chữ ký, hay đã bị sửa</li>
              <li>Email người ký được che bớt, nội dung văn bản không hiện trên trang xác minh</li>
              <li>Chữ ký số trong file vẫn kiểm tra độc lập được bằng Adobe Acrobat</li>
            </ul>
          </div>
          <div className="dsp-vcard" aria-hidden="true">
            <div className="dsp-vcard-top">
              <span className="dsp-vseal">
                <Icon name="check" size={22} />
              </span>
              <div>
                <span className="dsp-vk">Hợp đồng số HĐ-2026-0001</span>
                <b>Hợp đồng cung cấp dịch vụ</b>
                <span className="dsp-vs">Đã ký đầy đủ lúc 10:05 29/11/2026</span>
              </div>
            </div>
            <ol>
              <li>
                <em>✓</em>
                <div>
                  <b>Nguyễn Văn An</b>
                  <span>Công ty TNHH An Phát, ký điện tử OTP</span>
                </div>
              </li>
              <li>
                <em>✓</em>
                <div>
                  <b>Trần Văn Minh</b>
                  <span>Công ty CP Bình Minh, MST 0109998887, USB Token</span>
                </div>
              </li>
            </ol>
            <div className="dsp-vmatch">
              <Icon name="shield" size={15} /> File bạn tải lên trùng khớp bản đã ký
            </div>
          </div>
        </div>
      </section>

      <section className="lp-section lp-how">
        <div className="home-wrap">
          <h2 className="lp-h2">Gửi văn bản ký trong 5 bước</h2>
          <ol className="dsp-flow">
            {FLOW.map((f, i) => (
              <li key={f.t}>
                <span className="lp-step-n">{i + 1}</span>
                <h3>{f.t}</h3>
                <p>{f.d}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="lp-section">
        <div className="home-wrap">
          <h2 className="lp-h2">Quản lý hợp đồng, không chỉ ký</h2>
          <div className="dsp-manage">
            {MANAGE.map((m) => (
              <article key={m.t}>
                <span className="lp-mini-ico">
                  <Icon name={m.icon} size={18} />
                </span>
                <h3>{m.t}</h3>
                <p>{m.d}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section dsp-price">
        <div className="home-wrap">
          <h2 className="lp-h2">Chi phí</h2>
          <div className="dsp-price-grid">
            <article>
              <h3>Miễn phí</h3>
              <p className="dsp-amt">0đ</p>
              <ul>
                <li>Gửi 1 văn bản ký mỗi tháng</li>
                <li>Đủ tính năng: QR xác minh, OTP, USB Token, chứng từ ký</li>
                <li>File đã ký giữ 30 ngày để các bên tải về</li>
              </ul>
            </article>
            <article className="hot">
              <h3>Pro</h3>
              <p className="dsp-amt">
                100.000đ<span>/tháng</span>
              </p>
              <ul>
                <li>Gửi theo hạn mức 100 file mỗi tháng, mỗi file tính một lượt</li>
                <li>Lưu văn bản lâu dài, 1GB dung lượng</li>
                <li>Logo công ty trên email, trang ký và trang xác minh</li>
                <li>Hóa đơn VAT, hỗ trợ qua Zalo</li>
              </ul>
            </article>
          </div>
          <p className="dsp-note">
            Đối tác ký không mất phí và không cần tài khoản. Doanh nghiệp ký nhiều <Link to="/#pricing">liên hệ</Link> để có hạn mức riêng.
          </p>
        </div>
      </section>

      <section className="lp-section lp-how">
        <div className="home-wrap dsp-faq">
          <div>
            <h2 className="lp-h2">Câu hỏi thường gặp</h2>
            <p className="lp-sub">
              Chưa thấy câu trả lời? Nhắn Zalo <a href="https://zalo.me/0984056777">0984.056.777</a>.
            </p>
          </div>
          <div className="faq-list">
            {DOCS_FAQ.map((f, i) => (
              <div key={f.question} className={`dsp-q ${open === i ? "on" : ""}`}>
                <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                  {f.question}
                  <span aria-hidden="true">{open === i ? "−" : "+"}</span>
                </button>
                <div className="dsp-a" hidden={open !== i}>
                  {f.answer}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section dsp-final">
        <div className="home-wrap">
          <h2 className="lp-h2">Gửi văn bản đầu tiên ngay hôm nay</h2>
          <p className="lp-sub">Miễn phí 1 văn bản mỗi tháng. Đăng ký bằng email hoặc Google, gửi trong vài phút.</p>
          <div className="dsp-actions">
            <Link className="btn btn-primary btn-lg" to={start}>
              <Icon name="send" size={18} /> Gửi văn bản ký miễn phí
            </Link>
            <Link className="btn btn-ghost btn-lg" to="/#upload">
              Chỉ cần tự ký một file
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
