/** FAQ of the /ky-hop-dong-online page (also emitted as FAQPage JSON-LD). */
export const DOCS_FAQ: { question: string; answer: string }[] = [
  {
    question: "Hợp đồng ký trên PDFSign có giá trị pháp lý không?",
    answer:
      "Luật Giao dịch điện tử 2023 công nhận hợp đồng ký bằng phương tiện điện tử. Chữ ký số bằng USB Token của chứng thư do tổ chức được cấp phép phát hành có giá trị như chữ ký tay, với tổ chức thì như chữ ký kèm con dấu. Chữ ký điện tử bằng mã OTP có giá trị theo thỏa thuận giữa các bên; với giao dịch cần bảo đảm cao nhất, nên để các bên ký bằng USB Token.",
  },
  {
    question: "Đối tác có cần tạo tài khoản hay cài phần mềm không?",
    answer:
      "Không cần tài khoản. Người ký điện tử chỉ mở link trong email, nhập mã OTP và vẽ chữ ký, làm được trên điện thoại. Người ký bằng USB Token cần app PDFSign cho Windows (miễn phí, cài một lần) để ký bằng token của họ.",
  },
  {
    question: "Tôi có phải dùng mẫu hợp đồng của PDFSign không?",
    answer:
      "Không. Bạn tải file PDF hợp đồng, biên bản của chính công ty lên. PDFSign chỉ in thêm một dòng nhỏ ở chân trang (số văn bản, mã xác minh) và mã QR ở trang cuối; bạn có thể tắt phần này khi gửi.",
  },
  {
    question: "Làm sao biết người ký đúng là đại diện công ty đối tác?",
    answer:
      "Khi thêm người ký, bạn khai tên công ty và mã số thuế. Nếu người đó ký bằng USB Token, PDFSign chỉ nhận chữ ký từ chứng thư có đúng mã số thuế đã khai; token của công ty khác sẽ bị từ chối. Với người ký OTP, chứng từ ký ghi email đã xác thực, thời gian, IP và thiết bị.",
  },
  {
    question: "Một văn bản có nhiều file thì ký thế nào?",
    answer:
      "Một văn bản gồm tối đa 10 file, ví dụ hợp đồng kèm phụ lục. Người ký OTP xác thực một lần là ký được tất cả file của mình. Người ký USB Token ký lần lượt từng file trong app, mỗi file nhập PIN một lần.",
  },
  {
    question: "File đã ký được lưu bao lâu?",
    answer:
      "Gói Miễn phí giữ file đã ký 30 ngày để các bên tải về. Gói Pro lưu lâu dài trong Sổ văn bản. Tất cả các bên và người nhận bản sao đều nhận email có link tải ngay khi văn bản ký xong.",
  },
  {
    question: "Có dùng để ký hợp đồng lao động điện tử được không?",
    answer:
      "Hợp đồng lao động điện tử theo Nghị định 337/2025/NĐ-CP phải ký qua nhà cung cấp dịch vụ hợp đồng điện tử được cấp phép và kết nối với nền tảng của Bộ Nội vụ. PDFSign không phải dịch vụ đó, nên không dùng cho hợp đồng lao động điện tử. PDFSign phù hợp với hợp đồng thương mại, báo giá, biên bản giữa doanh nghiệp với nhau.",
  },
];
