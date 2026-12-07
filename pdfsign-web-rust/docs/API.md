# PDFSign API (gói Pro)

Dành cho phần mềm kế toán, ERP hoặc website tự gửi văn bản đi ký và nhận kết quả.

## Xác thực

Tạo khóa ở **Cài đặt → Kết nối phần mềm (API)**. Khóa chỉ hiện một lần, tối đa 5 khóa mỗi tài khoản.

```
Authorization: Bearer pds_...
```

Khóa API dùng được với `/documents`, `/envelopes`, `/envelope-contacts`, `/envelope-drafts` và `/auth/me`.
Khóa không đổi được mật khẩu, gói cước hay cài đặt tài khoản (trả về 403). Khi tài khoản hết gói Pro, khóa ngừng hoạt động.

Địa chỉ gốc: `https://<tên miền>/api/v1`. Lỗi trả về dạng `{ "error": "...", "errorCode": "..." }`.

## Gửi một văn bản đi ký

1. Tải file: `POST /documents` (multipart: `title`, `file`) → `publicId`.
2. Gửi ký: `POST /envelopes`

```json
{
  "documentId": "PUBLIC_ID",
  "docType": "hop_dong",
  "title": "Hợp đồng dịch vụ 2027",
  "signingMode": "sequential",
  "signers": [
    {
      "name": "Nguyễn Văn A", "email": "a@congty.vn", "method": "electronic", "party": "Bên A",
      "boxes": [{ "doc": 0, "page": "LAST", "rectPct": { "x": 0.1, "y": 0.08, "w": 0.3, "h": 0.09 } }]
    }
  ]
}
```

- `documentIds`: mảng `publicId` khi gửi nhiều file trong một văn bản.
- `signingMode`: `sequential` (ký lần lượt, mặc định) hoặc `parallel` (mọi người được mời cùng lúc).
- `method`: `electronic` (OTP email) hoặc `digital` (USB Token).
- `rectPct`: vị trí và kích thước ô chữ ký theo tỷ lệ trang (0 đến 1); cách dễ nhất là đặt ô trên giao diện một lần rồi dùng lại số đó.

3. Theo dõi: `GET /envelopes/{id}`, danh sách `GET /envelopes?limit=50&offset=0&status=&type=&q=`.
4. Tải bản đã ký: `GET /envelopes/{id}/file?download=1` (thêm `doc=1` cho file thứ hai), hoặc `GET /envelopes/{id}/zip`.
5. Nhắc hết hiệu lực: `PATCH /envelopes/{id}/reminder` `{"muted": true}` để tắt, `false` để bật lại. Đổi hoặc xóa ngày hết hiệu lực: `PATCH /envelopes/{id}/expiry` `{"expiryDate": "2027-01-31"}` hoặc `null`.

## Webhook

Lưu địa chỉ `https://` ở cùng trang cài đặt. PDFSign gửi `POST` JSON:

```json
{ "id": "evt_...", "event": "document.signed", "createdAt": "2026-12-01T08:00:00+00:00",
  "data": { "id": "...", "title": "...", "docType": "hop_dong", "docNumber": "HĐ-2026-0007",
            "status": "in_progress", "verifyUrl": "...", "url": "...",
            "signer": { "name": "...", "email": "...", "party": "Bên B", "method": "electronic" }, "remaining": 1 } }
```

| Sự kiện | Khi nào | Thêm trong `data` |
|---|---|---|
| `document.signed` | Một người ký xong | `signer`, `remaining` |
| `document.completed` | Mọi người đã ký | `files` |
| `document.declined` | Một người từ chối | `signer`, `reason` |
| `document.expired` | Quá hạn ký | |
| `document.cancelled` | Người gửi hủy | |

Kiểm tra chữ ký trước khi tin nội dung:

```
X-PDFSign-Timestamp: 1796112000
X-PDFSign-Signature: sha256=<hex HMAC-SHA256(khóa ký, "<timestamp>.<nội dung thô>")>
```

Trả về mã 2xx trong 10 giây. Nếu không, PDFSign thử lại sau 5 giây và 30 giây; 10 lần gửi gần nhất hiện ở trang cài đặt.
Một sự kiện có thể tới hai lần, dùng `id` để bỏ trùng.
