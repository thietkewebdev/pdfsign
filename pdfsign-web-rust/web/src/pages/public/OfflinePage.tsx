import { Link } from "react-router-dom";
import Icon from "../../components/Icon";
import { HOME_FACTS, WINDOWS_APP_VERSION, WINDOWS_INSTALLER_URL } from "../../homeContent";
import { CtaPanel, PageHeader } from "./parts";

const INSTALL = [
  { title: "Tải file", body: "Bấm nút tải. Chrome/Edge có thể báo \"File không thường được tải xuống\" vì là file .exe." },
  { title: "Giữ file (nếu Chrome cảnh báo)", body: "Bấm mũi tên ▼ cạnh file trong thanh tải xuống, chọn \"Keep\" / \"Giữ lại\"." },
  { title: "Windows SmartScreen (khi chạy)", body: 'Nếu Windows chặn khi mở: bấm "More info" rồi "Run anyway" / "Vẫn chạy".' },
  { title: "Cài đặt", body: "Chạy PDFSign-setup.exe. App cài cho tài khoản Windows hiện tại, không cần quyền Administrator." },
];

const FEATURES = [
  { t: "Ký nhiều file một lần", d: "Chọn cả thư mục hợp đồng, đặt vị trí chữ ký một lần, nhập PIN một lần." },
  { t: "Mẫu chữ ký và con dấu", d: "Lưu mẫu có ảnh con dấu, chữ ký tay, chọn dòng chữ và định dạng ngày." },
  { t: "Chọn mức chữ ký PAdES", d: "B-B khi không có mạng; B-T, B-LT, B-LTA có dấu thời gian và dữ liệu kiểm tra thu hồi khi có mạng." },
  { t: "Xác minh file đã ký", d: "Mở file PDF để xem ai ký, ký lúc nào và file có bị sửa sau khi ký không." },
];

export default function OfflinePage() {
  return (
    <>
      <PageHeader
        crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Phần mềm ký offline" }]}
        title="Phần mềm ký số PDF offline cho Windows"
        lead="App PDFSign ký số PDF ngay trên máy bằng USB Token, không cần trình duyệt, không tải file lên đâu cả. Phù hợp môi trường nội bộ, mạng kín."
      >
        <div className="dl-box">
          <a className="btn btn-primary btn-lg" href={WINDOWS_INSTALLER_URL}>
            <Icon name="download" size={18} /> Tải PDFSign Offline
          </a>
          <span className="dl-meta">
            PDFSign-setup.exe, phiên bản {WINDOWS_APP_VERSION}, {HOME_FACTS.windowsAppSizeMb ?? 9} MB. Cùng một bộ cài với{" "}
            <Link to="/signer">phần mềm ký online</Link>.
          </span>
        </div>
      </PageHeader>
      <div className="pub-wrap pub-body">
        <section>
          <h2>Ký offline làm được gì</h2>
          <div className="feat-grid">
            {FEATURES.map((f) => (
              <div key={f.t} className="feat">
                <h3>{f.t}</h3>
                <p>{f.d}</p>
              </div>
            ))}
          </div>
        </section>
        <section>
          <h2>Cảnh báo từ Chrome / Edge</h2>
          <p>
            Trình duyệt thường cảnh báo &quot;This file isn&apos;t commonly downloaded&quot; với file .exe từ phần mềm mới. Bấm mũi tên ▼ cạnh
            file trong thanh tải xuống rồi chọn &quot;Keep&quot; / &quot;Giữ lại&quot;.
          </p>
        </section>
        <section>
          <h2>Hướng dẫn tải và cài đặt</h2>
          <ol className="steps">
            {INSTALL.map((s, i) => (
              <li key={s.title}>
                <h3>
                  Bước {i + 1}: {s.title}
                </h3>
                <p>{s.body}</p>
              </li>
            ))}
          </ol>
        </section>
        <section>
          <h2>Online hay offline?</h2>
          <p>
            Ký online phù hợp khi cần đặt vị trí ký trên web, gửi link cho đối tác và quản lý tài liệu tập trung. Ký offline phù hợp khi file
            không được rời máy hoặc máy không có internet. Xem so sánh chi tiết trong bài{" "}
            <Link to="/blog/so-sanh-ky-so-online-va-offline">So sánh ký số PDF online và offline</Link>.
          </p>
        </section>
        <CtaPanel />
      </div>
    </>
  );
}
