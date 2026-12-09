import { Link } from "react-router-dom";
import SignPdfTool from "../../signpdf/SignPdfTool";
import "../../signpdf.css";
import { PageHeader } from "./parts";

const STEPS = [
  { h: "Tải PDF lên", p: "Kéo thả hoặc chọn file PDF từ máy, không cần đăng nhập. File được mở ngay trong trình duyệt, không gửi lên máy chủ." },
  { h: "Tạo chữ ký", p: "Vẽ chữ ký bằng chuột hoặc ngón tay, gõ họ tên rồi chọn kiểu chữ ký tay, hoặc tải ảnh chụp chữ ký trên giấy (nền trắng tự xóa)." },
  { h: "Đặt & tải về", p: "Bấm vào chỗ cần ký trên trang, kéo để chỉnh vị trí và cỡ, đặt bao nhiêu chữ ký tùy ý rồi bấm Tải PDF đã ký." },
];

export default function SignPdfPage() {
  return (
    <>
      <PageHeader
        crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Ký PDF online" }]}
        title="Sign PDF — vẽ, gõ hoặc tải chữ ký ngay trên trình duyệt"
        lead="Ký PDF online miễn phí bằng ảnh chữ ký: không cần cài phần mềm, không cần tài khoản, file không rời khỏi máy bạn."
      />
      <div className="pub-wrap pub-body sp-wrap">
        <SignPdfTool />
        <section className="sp-how">
          {STEPS.map((s, i) => (
            <div key={s.h}>
              <span className="sp-step-n">{i + 1}</span>
              <h2>{s.h}</h2>
              <p>{s.p}</p>
            </div>
          ))}
        </section>
        <section className="pub-split">
          <div>
            <h2>Chữ ký hình ảnh hay chữ ký số USB Token?</h2>
            <p>
              Chữ ký hình ảnh chỉ là hình chữ ký được gắn lên trang PDF. Nó tiện cho giấy tờ nội bộ, phiếu đề nghị, biên bản không yêu cầu pháp
              lý, nhưng ai cũng có thể sao chép và không chứng minh được file chưa bị sửa.
            </p>
            <p>
              Chữ ký số dùng chứng thư trong USB Token của tổ chức được cấp phép. Nó gắn chặt với nội dung file, có giá trị pháp lý theo Luật
              Giao dịch điện tử 2023, và Adobe Acrobat hiển thị trạng thái hợp lệ. Hợp đồng, hóa đơn, hồ sơ thầu nên dùng chữ ký số.
            </p>
            <Link className="btn btn-primary" to="/#upload">
              Ký số PDF bằng USB Token
            </Link>
          </div>
          <table className="cmp">
            <thead>
              <tr>
                <th />
                <th>Chữ ký hình ảnh</th>
                <th>Chữ ký số USB Token</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>Giá trị pháp lý</th>
                <td>Hạn chế</td>
                <td>Có, theo Luật GDĐT 2023</td>
              </tr>
              <tr>
                <th>Phát hiện file bị sửa</th>
                <td>Không</td>
                <td>Có</td>
              </tr>
              <tr>
                <th>Adobe xác minh</th>
                <td>Không</td>
                <td>Có</td>
              </tr>
              <tr>
                <th>Cần thiết bị</th>
                <td>Không</td>
                <td>USB Token + app PDFSign</td>
              </tr>
              <tr>
                <th>Chi phí</th>
                <td>Miễn phí</td>
                <td>Ký thử miễn phí 2 file</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}
