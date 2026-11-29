/**
 * /faq — questions carried over verbatim from pdfsign.vn (they are what people
 * search for). Answers rewritten so they are true for the new PDFSign:
 * app PDFSign replaces "PDFSignPro Signer", files auto-delete after 2 days,
 * paid plans exist, storage is on Digitech's own server.
 */
export const FAQ_ITEMS = [
  {
    question: "PDFSignPro Cloud hỗ trợ USB Token nào?",
    answer:
      "PDFSign (trước đây là PDFSignPro Cloud) hỗ trợ hầu hết USB Token chữ ký số tại Việt Nam dùng giao diện PKCS#11: Viettel-CA, EasyCA, FastCA, VNPT-CA, FPT-CA, BKAV-CA, CyberLotus và các nhà cung cấp CA khác. App PDFSign tự nhận biết loại token đang cắm, chỉ cần token đã cài driver trên Windows.",
  },
  {
    question: "Chữ ký số trên PDFSignPro có hợp lệ theo pháp luật Việt Nam không?",
    answer:
      "Có. PDFSign ký theo chuẩn PAdES (PDF Advanced Electronic Signatures), nhúng đủ chuỗi chứng thư và có thể kèm dấu thời gian, thông tin kiểm tra thu hồi (B-T, B-LT, B-LTA). Giá trị pháp lý phụ thuộc vào chứng thư số trong USB Token do tổ chức cung cấp dịch vụ chứng thực được cấp phép. Dùng token của CA hợp pháp tại Việt Nam (Viettel, VNPT, FPT...) thì chữ ký có giá trị pháp lý theo Luật Giao dịch điện tử 2023.",
  },
  {
    question: "Adobe Acrobat có xác minh (verify) được chữ ký không?",
    answer:
      'Có. Adobe Acrobat Reader nhận diện và xác minh chữ ký PAdES do PDFSign tạo. Nếu Adobe báo "At least one signature has problems", thường là do máy chưa tin cậy chứng thư gốc của CA Việt Nam: vào Edit → Preferences → Signatures → Verification, bật "Windows Integration" để Adobe dùng kho chứng thư của Windows. Bạn cũng có thể kiểm tra nhanh tại trang Xác minh của PDFSign.',
  },
  {
    question: "Dữ liệu tài liệu có an toàn không?",
    answer:
      "An toàn. Tài liệu được truyền qua HTTPS (mã hóa TLS) và lưu trên máy chủ do Digitech vận hành (gói Miễn phí tự xóa sau 2 ngày, gói Pro lưu đến khi bạn xóa). Quan trọng nhất: khóa riêng (private key) không bao giờ rời khỏi USB Token — việc ký diễn ra hoàn toàn trên máy tính của bạn qua app PDFSign, máy chủ chỉ nhận lại file đã ký, không thấy khóa hay mã PIN.",
  },
  {
    question: "PDFSignPro Signer là gì? Có bắt buộc cài không?",
    answer:
      'PDFSignPro Signer nay được thay bằng app PDFSign cho Windows (miễn phí, khoảng 8 MB). App là cầu nối giữa trình duyệt và USB Token: khi bạn bấm "Ký" trên web, một cửa sổ nhỏ hiện lên để nhập PIN rồi ký ngay. Bắt buộc cài một lần vì trình duyệt không thể truy cập USB Token trực tiếp.',
  },
  {
    question: "Có thể ký nhiều chữ ký trên cùng một tài liệu không?",
    answer:
      "Có. Trong một lần ký bạn có thể đặt nhiều ô chữ ký và ký nháy các trang còn lại. Bạn cũng có thể ký tiếp lên file đã ký: mỗi lần ký tạo một phiên bản mới, các chữ ký trước vẫn giữ nguyên và hợp lệ.",
  },
  {
    question: "Có phí sử dụng không?",
    answer:
      "Có gói miễn phí: chưa đăng ký được ký thử 2 file, tạo tài khoản thì ký 5 file mỗi tháng. Gói Pro 100.000đ/tháng (1.000.000đ/năm) cho 100 file mỗi tháng và lưu file lâu dài 1GB. Doanh nghiệp cần nhiều hơn liên hệ để có hạn mức riêng. Xác minh chữ ký và công cụ ký PDF bằng ảnh chữ ký luôn miễn phí. Gói trả phí có hóa đơn VAT.",
  },
  {
    question: "Tài liệu đã ký được lưu trữ bao lâu?",
    answer:
      "Gói Miễn phí: file tải lên và file đã ký tự xóa khỏi máy chủ sau 2 ngày, thời gian còn lại hiện ngay trên trang tài liệu. Gói Pro: file được lưu lâu dài cho đến khi bạn tự xóa, dung lượng 1GB. Khi gói Pro hết hạn, file được giữ thêm 30 ngày và có email nhắc trước khi xóa.",
  },
  {
    question: "Có hỗ trợ ký trên macOS / Linux không?",
    answer:
      "Hiện app PDFSign chỉ chạy trên Windows 10/11, vì hầu hết USB Token tại Việt Nam chỉ có driver cho Windows. Trên macOS/Linux bạn vẫn dùng được trang Xác minh và công cụ ký PDF bằng ảnh chữ ký.",
  },
  {
    question: "Có thể ký offline (không cần internet) không?",
    answer:
      "Có. App PDFSign cho Windows có chế độ ký offline: mở file PDF trên máy, chọn vị trí, cắm token và ký mà không cần trình duyệt. Phù hợp cho mạng nội bộ hoặc máy không có internet (mức ký có dấu thời gian và kiểm tra thu hồi cần mạng để lấy dữ liệu từ CA).",
  },
] as const;
