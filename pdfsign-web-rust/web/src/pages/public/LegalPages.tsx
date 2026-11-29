import { HOME, HOME_FACTS } from "../../homeContent";
import { PageHeader } from "./parts";

const UPDATED = "29/11/2026";

function Contact({ role }: { role: string }) {
  return (
    <>
      <p>
        {role}: <strong>{HOME.company.name}</strong>. Mã số thuế: <strong>{HOME.company.taxId}</strong>.
      </p>
      {HOME_FACTS.address && <p>Địa chỉ: {HOME_FACTS.address}</p>}
      <p>
        Liên hệ: <a href={`mailto:${HOME.company.email}`}>{HOME.company.email}</a>
        {HOME_FACTS.zaloUrl && (
          <>
            {" "}
            hoặc Zalo:{" "}
            <a href={HOME_FACTS.zaloUrl} target="_blank" rel="noreferrer">
              {HOME_FACTS.hotline}
            </a>
          </>
        )}
        .
      </p>
    </>
  );
}

export function TermsPage() {
  return (
    <>
      <PageHeader crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Điều khoản dịch vụ" }]} title="Điều khoản dịch vụ" lead={`Cập nhật lần cuối: ${UPDATED}`} />
      <div className="pub-wrap pub-body prose">
        <h2>1. Giới thiệu</h2>
        <p>
          PDFSign (trước đây là PDFSignPro Cloud, &quot;Dịch vụ&quot;) là nền tảng ký số PDF trực tuyến tại pdfsign.vn. Bằng việc truy cập và
          sử dụng Dịch vụ, bạn đồng ý tuân thủ các điều khoản dưới đây. Nếu không đồng ý, vui lòng ngừng sử dụng Dịch vụ.
        </p>
        <h2>2. Phạm vi dịch vụ</h2>
        <ul>
          <li>Tải lên tài liệu PDF để ký số bằng USB Token (chữ ký số PKCS#11).</li>
          <li>Đặt vị trí chữ ký, ký nháy, chọn mẫu chữ ký và con dấu.</li>
          <li>Ký số chuẩn PAdES thông qua app PDFSign trên Windows.</li>
          <li>Xác minh chữ ký số trong file PDF.</li>
          <li>Công cụ ký PDF bằng ảnh chữ ký (/sign-pdf), xử lý hoàn toàn trên trình duyệt.</li>
        </ul>
        <h2>3. Tài khoản người dùng</h2>
        <p>
          Bạn có thể ký thử một số file mà không cần tài khoản. Khi đăng ký bằng email, tài liệu tải lên được gắn với tài khoản để quản lý. Bạn
          chịu trách nhiệm bảo mật mật khẩu và mọi hoạt động diễn ra dưới tài khoản của mình.
        </p>
        <h2>4. Quyền sở hữu tài liệu</h2>
        <p>
          Bạn giữ toàn quyền sở hữu đối với tài liệu tải lên. PDFSign không yêu cầu quyền sở hữu trí tuệ đối với nội dung của bạn và chỉ xử lý
          tài liệu để cung cấp Dịch vụ.
        </p>
        <h2>5. Hạn chế sử dụng</h2>
        <p>Bạn cam kết không sử dụng Dịch vụ để:</p>
        <ul>
          <li>Tải lên nội dung vi phạm pháp luật Việt Nam hoặc pháp luật quốc tế.</li>
          <li>Giả mạo chữ ký số hoặc sử dụng chứng thư số không thuộc quyền sở hữu của bạn.</li>
          <li>Gây ảnh hưởng đến hoạt động bình thường của hệ thống (tấn công, spam, khai thác lỗ hổng).</li>
          <li>Sử dụng cho mục đích lừa đảo, gian lận hoặc các hoạt động bất hợp pháp khác.</li>
        </ul>
        <h2>6. Gói dịch vụ và thanh toán</h2>
        <p>
          Hạn mức và giá của từng gói được công bố tại mục Bảng giá trên trang chủ, đã gồm VAT. Mọi gói trả phí đều được xuất hóa đơn điện tử.
          Gói Miễn phí có số file ký mỗi tháng giới hạn, sang tháng mới tự có lại. Gói trả phí có hiệu lực theo thời gian đã thanh toán; gia
          hạn trước khi hết hạn thì thời gian mới được cộng nối tiếp. Khách hàng cần hạn mức lớn hơn được cấu hình riêng theo thỏa thuận.
        </p>
        <h3>Văn bản ký và chữ ký điện tử</h3>
        <p>
          Người dùng có thể gửi văn bản (hợp đồng, phụ lục, báo giá, biên bản) cho người khác ký qua email. Người nhận ký bằng chữ ký số (USB
          Token) hoặc bằng chữ ký điện tử: xác thực email bằng mã OTP rồi vẽ hoặc gõ chữ ký. Chữ ký điện tử được PDFSign gắn vào văn bản bằng
          chữ ký số của nền tảng, kèm tên, email đã xác thực, thời gian ký và dấu thời gian khi có, để mọi thay đổi sau đó đều phát hiện được.
          Khi người ký được khai là đại diện một tổ chức có mã số thuế và ký bằng USB Token, PDFSign chỉ nhận chữ ký từ chứng thư số có mã số
          thuế đó. Mỗi bước (gửi, mở, xác thực, ký, từ chối) được ghi vào chứng từ ký kèm thời gian và địa chỉ IP.
        </p>
        <p>
          Nếu người gửi bật mã xác minh, PDFSign in số văn bản và mã QR lên file trước khi ký. Bất kỳ ai có mã có thể mở trang xác minh để xem
          loại, số, tên văn bản, tên người phát hành, tên và tổ chức của các bên ký, thời điểm ký và dấu vân tay của file; email người ký được
          che bớt. Số văn bản, đối tác, giá trị và ngày hết hạn do người gửi tự khai và chỉ để quản lý trong Sổ văn bản; PDFSign không thẩm định
          nội dung văn bản. Giá trị pháp lý của chữ ký điện tử theo Luật Giao dịch điện tử 2023 phụ thuộc vào thỏa thuận giữa các bên; với giao
          dịch cần mức bảo đảm cao nhất, nên dùng chữ ký số. PDFSign không phải dịch vụ hợp đồng điện tử theo Nghị định 337/2025/NĐ-CP và
          không kết nối với nền tảng hợp đồng lao động điện tử của Bộ Nội vụ.
        </p>
        <h2>7. Giới hạn trách nhiệm</h2>
        <p>
          PDFSign cung cấp Dịch vụ trên cơ sở &quot;nguyên trạng&quot; (as-is). Chúng tôi nỗ lực đảm bảo tính sẵn sàng và bảo mật, nhưng không
          đảm bảo Dịch vụ hoạt động liên tục không gián đoạn. PDFSign không chịu trách nhiệm đối với:
        </p>
        <ul>
          <li>Thiệt hại phát sinh từ việc sử dụng hoặc không thể sử dụng Dịch vụ.</li>
          <li>Mất mát dữ liệu do nguyên nhân ngoài tầm kiểm soát.</li>
          <li>Tính hợp lệ pháp lý của chữ ký số — điều này phụ thuộc vào chứng thư số và nhà cung cấp CA của bạn.</li>
        </ul>
        <h2>8. Lưu trữ dữ liệu</h2>
        <p>
          Tài liệu tải lên và tài liệu đã ký được lưu trên máy chủ do Digitech vận hành.
        </p>
        <ul>
          <li>
            <strong>Gói Miễn phí và khách chưa đăng ký:</strong> tài liệu <strong>tự xóa sau 2 ngày</strong>. Bạn cần tải về và lưu bản sao
            trước khi hết hạn.
          </li>
          <li>
            <strong>Gói trả phí:</strong> tài liệu được lưu đến khi bạn tự xóa, trong giới hạn dung lượng của gói. Khi đầy dung lượng, bạn không
            tải thêm được file mới cho đến khi xóa bớt hoặc nâng dung lượng; file đã lưu không bị xóa vì lý do này.
          </li>
          <li>
            <strong>Khi gói trả phí hết hạn:</strong> tài liệu đã lưu được giữ thêm 30 ngày. Chúng tôi gửi email khi gói hết hạn và 7 ngày
            trước khi xóa. Gia hạn trong thời gian này thì toàn bộ tài liệu được giữ lại; quá hạn, tài liệu bị xóa vĩnh viễn.
          </li>
        </ul>
        <h2>9. Chấm dứt dịch vụ</h2>
        <p>
          Chúng tôi có quyền tạm ngừng hoặc chấm dứt quyền truy cập của bạn nếu vi phạm Điều khoản dịch vụ. Bạn có thể ngừng sử dụng Dịch vụ bất
          kỳ lúc nào.
        </p>
        <h2>10. Thay đổi điều khoản</h2>
        <p>
          PDFSign có quyền cập nhật Điều khoản dịch vụ. Thay đổi quan trọng sẽ được thông báo trên trang web. Việc tiếp tục sử dụng Dịch vụ sau
          thay đổi đồng nghĩa với việc bạn chấp nhận điều khoản mới.
        </p>
        <h2>11. Liên hệ</h2>
        <Contact role="Đơn vị cung cấp dịch vụ" />
      </div>
    </>
  );
}

export function PrivacyPage() {
  return (
    <>
      <PageHeader crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Chính sách bảo mật" }]} title="Chính sách bảo mật" lead={`Cập nhật lần cuối: ${UPDATED}`} />
      <div className="pub-wrap pub-body prose">
        <h2>1. Thông tin chúng tôi thu thập</h2>
        <ul>
          <li>
            <strong>Thông tin tài khoản:</strong> email, tên (nếu bạn nhập) và mật khẩu đã được băm khi bạn đăng ký.
          </li>
          <li>
            <strong>Tài liệu PDF:</strong> file bạn tải lên để ký số. Tài liệu được mã hóa khi truyền tải (TLS); gói Miễn phí tự xóa sau 2 ngày, gói trả phí lưu đến khi bạn xóa (xem Điều khoản, mục Lưu trữ dữ liệu).
          </li>
          <li>
            <strong>Mẫu chữ ký:</strong> cấu hình mẫu và ảnh con dấu, chữ ký tay bạn tải lên tài khoản.
          </li>
          <li>
            <strong>Thông tin chữ ký:</strong> metadata chứng thư số (tên người ký, tổ chức, thời gian ký). Không bao giờ lưu khóa riêng.
          </li>
          <li>
            <strong>Dữ liệu kỹ thuật:</strong> địa chỉ IP, loại trình duyệt, thời gian truy cập (phục vụ vận hành, chống lạm dụng).
          </li>
        </ul>
        <p>
          Công cụ ký PDF bằng ảnh chữ ký (/sign-pdf) xử lý file ngay trên trình duyệt của bạn; file đó không được gửi lên máy chủ.
        </p>
        <h2>2. Mục đích sử dụng thông tin</h2>
        <ul>
          <li>Cung cấp dịch vụ ký số PDF theo yêu cầu của bạn.</li>
          <li>Xác thực khi đăng nhập và quản lý tài liệu trên bảng điều khiển.</li>
          <li>Tính hạn mức gói và xuất hóa đơn.</li>
          <li>Cải thiện chất lượng dịch vụ, phát hiện và ngăn chặn hành vi lạm dụng.</li>
        </ul>
        <h2>3. Bảo mật dữ liệu</h2>
        <ul>
          <li>
            <strong>Mã hóa truyền tải:</strong> toàn bộ dữ liệu được truyền qua HTTPS/TLS.
          </li>
          <li>
            <strong>Lưu trữ có thời hạn:</strong> tài liệu lưu trên máy chủ do Digitech vận hành, gói Miễn phí tự xóa sau 2 ngày, gói trả phí giữ đến khi bạn xóa hoặc 30 ngày sau khi gói hết hạn; đường dẫn tải file có chữ
            ký và hết hạn sau vài phút.
          </li>
          <li>
            <strong>Ký số tại máy người dùng:</strong> khóa riêng không bao giờ rời khỏi USB Token. Việc ký diễn ra trên máy tính của bạn qua app
            PDFSign.
          </li>
          <li>
            <strong>Không gửi mã PIN:</strong> mã PIN USB Token chỉ nhập trong app trên máy bạn, không gửi lên máy chủ.
          </li>
        </ul>
        <h2>4. Truy cập của quản trị viên</h2>
        <p>
          Quản trị viên PDFSign có thể mở tài liệu bạn tải lên khi cần hỗ trợ bạn, xử lý sự cố hoặc xử lý vi phạm Điều khoản dịch vụ. Mỗi lần
          mở hoặc tải về đều được ghi vào nhật ký kèm thời điểm và người thực hiện. Thời hạn lưu tài liệu vẫn theo gói của bạn như mọi tài liệu khác.
        </p>
        <h2>5. Chia sẻ thông tin</h2>
        <p>
          Chúng tôi <strong>không bán, cho thuê hoặc chia sẻ</strong> thông tin cá nhân của bạn cho bên thứ ba, ngoại trừ khi được bạn đồng ý
          hoặc yêu cầu, hoặc khi cần thiết để tuân thủ pháp luật theo yêu cầu của cơ quan có thẩm quyền.
        </p>
        <h2>6. Liên kết chia sẻ tài liệu</h2>
        <p>
          Ai có liên kết tài liệu đều có thể xem và tải tài liệu cho tới khi tài liệu hết hạn lưu trữ. Bạn chịu trách nhiệm quản lý việc chia
          sẻ liên kết của mình.
        </p>
        <h2>7. Cookie</h2>
        <p>Chúng tôi dùng cookie phiên để duy trì đăng nhập. Bạn có thể tắt cookie trong cài đặt trình duyệt, khi đó sẽ không đăng nhập được.</p>
        <h2>8. Quyền của bạn</h2>
        <ul>
          <li>Yêu cầu xem, chỉnh sửa hoặc xóa thông tin cá nhân.</li>
          <li>Yêu cầu xóa tài liệu đã tải lên trước thời hạn.</li>
          <li>Ngừng sử dụng Dịch vụ và yêu cầu xóa tài khoản.</li>
        </ul>
        <h2>9. Lưu trữ và xóa dữ liệu</h2>
        <p>
          Tài liệu được xóa theo thời hạn lưu của gói. Khi bạn yêu cầu xóa tài khoản, dữ liệu tài khoản và mẫu chữ ký được xóa trong vòng 30 ngày, trừ thông tin
          hóa đơn phải lưu theo quy định pháp luật.
        </p>
        <h2>10. Thay đổi chính sách</h2>
        <p>Chúng tôi có thể cập nhật Chính sách bảo mật. Thay đổi quan trọng sẽ được thông báo trên trang web; ngày cập nhật ghi ở đầu trang.</p>
        <h2>11. Liên hệ</h2>
        <Contact role="Đơn vị xử lý dữ liệu" />
      </div>
    </>
  );
}
