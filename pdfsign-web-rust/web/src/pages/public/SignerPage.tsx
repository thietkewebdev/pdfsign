import { Link } from "react-router-dom";
import Icon from "../../components/Icon";
import { HOME_FACTS, WINDOWS_APP_VERSION, WINDOWS_INSTALLER_URL } from "../../homeContent";
import { CtaPanel, PageHeader } from "./parts";

const STEPS = [
  {
    title: "Tải Setup",
    body: `Bấm nút tải và lưu PDFSign-setup.exe (khoảng ${HOME_FACTS.windowsAppSizeMb ?? 9} MB). Chrome hoặc Edge có thể hỏi lại vì là file .exe: chọn Giữ lại (Keep).`,
  },
  {
    title: "Chạy Setup (có thể bị SmartScreen)",
    body: 'Nếu Windows hiện "Windows protected your PC": bấm "More info" rồi "Run anyway". Đây là cảnh báo thường gặp với phần mềm mới.',
  },
  {
    title: "Cài cho tài khoản Windows hiện tại",
    body: "Không cần quyền Administrator. Setup cài vào thư mục người dùng và đăng ký liên kết pdfsign:// để trình duyệt mở được app khi bạn bấm Ký.",
  },
  {
    title: "Cắm USB Token + driver PKCS#11",
    body: "Cài driver (middleware) của nhà cung cấp token: Viettel-CA, VNPT-CA, EasyCA, FastCA, BKAV-CA… App tự nhận ra token đang cắm, không cần chọn file driver.",
  },
  {
    title: "Quay lại web, bấm Ký số",
    body: "Trên trang tài liệu bấm Ký. Một cửa sổ nhỏ hiện lên hỏi mã PIN, ký xong file đã ký tự gửi lại trình duyệt.",
  },
];

const TROUBLE = [
  {
    q: "Token driver / PKCS#11 không nhận",
    a: "Cài lại driver từ nhà cung cấp token và kiểm tra token hiện trong Device Manager. Rút ra cắm lại rồi bấm Ký lần nữa. Nếu vẫn không thấy, mở app PDFSign từ Start Menu, vào Cài đặt để chọn thủ công file driver (.dll).",
  },
  {
    q: "Windows SmartScreen / Chrome chặn file",
    a: "Chrome báo tệp đáng ngờ: nhấn Ctrl+J mở danh sách tải xuống, bấm vào PDFSign-setup.exe rồi chọn Giữ lại / Tải xuống (Keep). Windows hiện khung xanh SmartScreen: bấm More info (Thông tin thêm) rồi Run anyway (Vẫn chạy). Lý do: app còn mới, ít người tải nên Chrome và Windows chưa có dữ liệu uy tín về file.",
  },
  {
    q: "Có cần quyền Administrator không?",
    a: "Không. App cài cho tài khoản Windows hiện tại. Nếu máy còn bản PDFSignPro Signer cũ, bạn có thể gỡ trong Settings → Apps; hai bản không ảnh hưởng nhau.",
  },
  {
    q: "Bấm Ký nhưng app không mở",
    a: "Chạy lại PDFSign-setup.exe để đăng ký lại liên kết pdfsign://, mở app PDFSign từ Start Menu một lần rồi bấm Ký lại trên web. Khi trình duyệt hỏi có mở PDFSign không, chọn Mở (và tích Luôn cho phép).",
  },
  {
    q: "Web báo cần cập nhật app",
    a: `Các tính năng mới (mẫu chữ ký, nhiều ô ký, ký nháy) cần app ${WINDOWS_APP_VERSION} trở lên. Tải Setup ở trên và cài đè, không cần gỡ bản cũ.`,
  },
  {
    q: "Antivirus / Firewall",
    a: "Cho phép PDFSign kết nối tới pdfsign.vn để tải file cần ký và gửi file đã ký về. App không mở cổng nào trên máy.",
  },
];

export default function SignerPage() {
  return (
    <>
      <PageHeader
        crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Tải phần mềm ký online" }]}
        title="Tải phần mềm ký số PDF online cho Windows"
        lead="App PDFSign là cầu nối giữa trình duyệt và USB Token. Cài một lần, mỗi lần ký chỉ cần nhập PIN. Khóa ký luôn nằm trong token."
      >
        <div className="dl-box">
          <a className="btn btn-primary btn-lg" href={WINDOWS_INSTALLER_URL}>
            <Icon name="download" size={18} /> Tải PDFSign-setup.exe
          </a>
          <span className="dl-meta">
            Phiên bản {WINDOWS_APP_VERSION}, Windows 10/11 64-bit, {HOME_FACTS.windowsAppSizeMb ?? 9} MB, miễn phí
          </span>
        </div>
      </PageHeader>
      <div className="pub-wrap pub-body">
        <section>
          <h2>Hướng dẫn cài đặt</h2>
          <ol className="steps">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <h3>
                  Bước {i + 1}: {s.title}
                </h3>
                <p>{s.body}</p>
              </li>
            ))}
          </ol>
        </section>
        <section className="pub-split">
          <div>
            <h2>Vì sao phải cài app?</h2>
            <p>
              Trình duyệt không được phép đọc USB Token. App PDFSign đăng ký liên kết <code>pdfsign://</code>, nên khi bạn bấm Ký trên web,
              trình duyệt mở app, app đọc chứng thư trong token và ký ngay trên máy bạn. Máy chủ chỉ nhận lại file đã ký, không bao giờ thấy
              khóa hay mã PIN.
            </p>
            <p>
              Cùng một app còn ký được file ngay trên máy mà không cần trình duyệt: xem <Link to="/offline">ký số PDF offline</Link>.
            </p>
          </div>
          <ul className="ticks">
            <li>Tự nhận token Viettel-CA, VNPT-CA, EasyCA, FastCA, BKAV-CA</li>
            <li>Chuẩn PAdES, nhúng đủ chuỗi chứng thư, có dấu thời gian</li>
            <li>Mở bằng Adobe Acrobat vẫn báo chữ ký hợp lệ</li>
            <li>Cài không cần quyền Administrator</li>
          </ul>
        </section>
        <section>
          <h2>Xử lý sự cố</h2>
          <div className="faq-list">
            {TROUBLE.map((t) => (
              <details key={t.q} className="faq-item">
                <summary>
                  <h3>{t.q}</h3>
                </summary>
                <p>{t.a}</p>
              </details>
            ))}
          </div>
        </section>
        <CtaPanel title="Cài xong? Ký file đầu tiên" body="Tải PDF lên, đặt ô chữ ký, bấm Ký và nhập PIN. Ký thử miễn phí 2 file." />
      </div>
    </>
  );
}
