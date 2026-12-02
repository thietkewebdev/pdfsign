use cryptoki::error::{Error as CkError, RvError};
use thiserror::Error;

/// Stable codes shared with the WPF host / web (same strings as `signer/errors.py`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    PinIncorrect,
    PinLocked,
    PinExpired,
    PinInvalid,
    TokenNotFound,
    TokenRemoved,
    NoCerts,
    CertExpired,
    CertNotYetValid,
    NoPkcs11Dll,
    UserCancelled,
    DeviceError,
    General,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::PinIncorrect => "PIN_INCORRECT",
            ErrorCode::PinLocked => "PIN_LOCKED",
            ErrorCode::PinExpired => "PIN_EXPIRED",
            ErrorCode::PinInvalid => "PIN_INVALID",
            ErrorCode::TokenNotFound => "TOKEN_NOT_FOUND",
            ErrorCode::TokenRemoved => "TOKEN_REMOVED",
            ErrorCode::NoCerts => "NO_CERTS",
            ErrorCode::CertExpired => "CERT_EXPIRED",
            ErrorCode::CertNotYetValid => "CERT_NOT_YET_VALID",
            ErrorCode::NoPkcs11Dll => "NO_PKCS11_DLL",
            ErrorCode::UserCancelled => "USER_CANCELLED",
            ErrorCode::DeviceError => "DEVICE_ERROR",
            ErrorCode::General => "GENERAL",
        }
    }

    /// Vietnamese user message (same wording as `signer/errors.py`).
    pub fn message_vi(self) -> &'static str {
        match self {
            ErrorCode::PinIncorrect => "Mã PIN không đúng. Cảnh báo: nhập sai nhiều lần có thể khóa token.",
            ErrorCode::PinLocked => "Token đã bị KHÓA do nhập sai PIN quá nhiều lần. Vui lòng dùng phần mềm của nhà cung cấp token để mở khóa (PUK) trước khi ký.",
            ErrorCode::PinExpired => "Mã PIN đã hết hạn và cần được đổi bằng phần mềm của nhà cung cấp token trước khi ký.",
            ErrorCode::PinInvalid => "Mã PIN không hợp lệ (sai định dạng hoặc độ dài). Vui lòng kiểm tra lại.",
            ErrorCode::TokenNotFound => "Không tìm thấy USB token chữ ký số. Hãy cắm token vào máy và thử lại.",
            ErrorCode::TokenRemoved => "Token đã bị rút ra khỏi máy trong quá trình ký. Hãy cắm lại token và thử lại.",
            ErrorCode::NoCerts => "Không tìm thấy chứng thư số trên token. Một số token cần cài/nhập chứng thư bằng phần mềm nhà cung cấp trước khi ký.",
            ErrorCode::CertExpired => "Chứng thư số đã HẾT HẠN nên không thể ký. Vui lòng gia hạn chứng thư với nhà cung cấp.",
            ErrorCode::CertNotYetValid => "Chứng thư số chưa đến thời điểm có hiệu lực nên không thể ký.",
            ErrorCode::NoPkcs11Dll => "Không tìm thấy trình điều khiển (driver PKCS#11) của token trên máy. Hãy cài phần mềm token của nhà cung cấp (Viettel-CA, VNPT-CA, FPT-CA, BKAV-CA, ...).",
            ErrorCode::UserCancelled => "Đã hủy thao tác ký.",
            ErrorCode::DeviceError => "Lỗi thiết bị token. Hãy rút và cắm lại token, hoặc thử cổng USB khác.",
            ErrorCode::General => "Đã xảy ra lỗi khi ký. Vui lòng thử lại.",
        }
    }
}

#[derive(Debug, Error)]
#[error("{code:?}: {detail}")]
pub struct TokenError {
    pub code: ErrorCode,
    pub detail: String,
}

impl TokenError {
    pub fn new(code: ErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }

    /// What to show the user. Known cases keep their fixed wording; a general or device error
    /// says what actually went wrong (in Vietnamese when we know the cause) plus the raw code,
    /// so support can tell drivers apart instead of reading "Đã xảy ra lỗi".
    pub fn user_message(&self) -> String {
        match self.code {
            ErrorCode::General | ErrorCode::DeviceError => {
                let why = hint_for(&self.detail);
                let lead = match (self.code, why) {
                    (_, Some(h)) => format!("Không ký được: {h}."),
                    (ErrorCode::DeviceError, None) => self.code.message_vi().to_string(),
                    _ => "Không ký được: driver của token báo lỗi.".to_string(),
                };
                if self.detail.is_empty() {
                    lead
                } else {
                    format!("{lead} (Mã lỗi: {})", self.detail)
                }
            }
            _ => self.code.message_vi().to_string(),
        }
    }
}

/// Vietnamese cause for the error codes token drivers actually return.
fn hint_for(detail: &str) -> Option<&'static str> {
    let table: &[(&str, &str)] = &[
        ("only RSA", "chứng thư trên token dùng khóa ECDSA, PDFSign hiện chỉ ký được chứng thư RSA"),
        ("windowsStore=missing", "token không cho dùng khóa ký trực tiếp và chứng thư chưa có trong kho chứng thư của Windows. Mở phần mềm quản lý token của nhà cung cấp, đăng ký (cài) chứng thư vào Windows rồi thử lại"),
        ("keys=0 ", "driver của token không cho đọc khóa ký. Đóng phần mềm quản lý token của nhà cung cấp, rút token cắm lại rồi thử lại"),
        ("no private key", "token có chứng thư nhưng không tìm thấy khóa bí mật đi kèm. Thử rút token cắm lại, hoặc dùng phần mềm của nhà cung cấp để kiểm tra chứng thư"),
        ("CKR_FunctionFailed", "driver token báo thao tác thất bại. Rút token cắm lại rồi thử lại, nếu vẫn lỗi hãy đóng phần mềm quản lý token của nhà cung cấp"),
        ("CKR_GeneralError", "driver token gặp lỗi bên trong. Rút token cắm lại, nếu vẫn lỗi hãy cài lại phần mềm token của nhà cung cấp"),
        ("CKR_KeyFunctionNotPermitted", "khóa trên token không được phép dùng để ký"),
        ("CKR_KeyHandleInvalid", "không dùng được khóa ký trên token (token vừa bị rút hoặc driver đã khởi động lại)"),
        ("CKR_MechanismInvalid", "token không hỗ trợ kiểu ký RSA SHA-256"),
        ("CKR_FunctionNotSupported", "driver token không hỗ trợ thao tác ký này"),
        ("CKR_SessionHandleInvalid", "phiên làm việc với token bị đóng, có thể phần mềm khác đang dùng token"),
        ("CKR_SessionClosed", "phiên làm việc với token bị đóng, có thể phần mềm khác đang dùng token"),
        ("CKR_SessionCount", "token đang mở quá nhiều phiên. Đóng phần mềm khác đang dùng token rồi thử lại"),
        ("CKR_UserAlreadyLoggedIn", "token đang được phần mềm khác đăng nhập. Đóng phần mềm đó rồi thử lại"),
        ("CKR_UserAnotherAlreadyLoggedIn", "token đang được phần mềm khác đăng nhập. Đóng phần mềm đó rồi thử lại"),
        ("CKR_ArgumentsBad", "driver token không nhận dữ liệu ký PDFSign gửi"),
        ("CKR_DataLenRange", "driver token không nhận độ dài dữ liệu ký"),
        ("CKR_DeviceMemory", "token hết bộ nhớ"),
        ("CKR_DeviceError", "lỗi thiết bị token. Rút token cắm lại hoặc đổi cổng USB"),
        ("CKR_TokenWriteProtected", "token đang ở chế độ chỉ đọc"),
        ("CKR_CryptokiNotInitialized", "driver token chưa khởi động được. Đóng app rồi mở lại"),
    ];
    table
        .iter()
        .find(|(k, _)| detail.contains(k))
        .map(|(_, v)| *v)
}

pub type Result<T> = std::result::Result<T, TokenError>;

pub fn classify(rv: RvError) -> ErrorCode {
    match rv {
        RvError::PinIncorrect | RvError::UserNotLoggedIn => ErrorCode::PinIncorrect,
        RvError::PinLocked => ErrorCode::PinLocked,
        RvError::PinExpired => ErrorCode::PinExpired,
        RvError::PinInvalid | RvError::PinLenRange => ErrorCode::PinInvalid,
        RvError::TokenNotPresent | RvError::TokenNotRecognized | RvError::SlotIdInvalid => {
            ErrorCode::TokenNotFound
        }
        RvError::DeviceRemoved => ErrorCode::TokenRemoved,
        RvError::FunctionCanceled => ErrorCode::UserCancelled,
        RvError::DeviceError | RvError::DeviceMemory => ErrorCode::DeviceError,
        _ => ErrorCode::General,
    }
}

impl From<CkError> for TokenError {
    fn from(e: CkError) -> Self {
        let code = match &e {
            CkError::Pkcs11(rv, _) => classify(*rv),
            CkError::LibraryLoading(_) | CkError::MissingSymbol(_) => ErrorCode::NoPkcs11Dll,
            _ => ErrorCode::General,
        };
        // Short and stable ("Sign → CKR_FunctionFailed") instead of cryptoki's paragraph.
        let detail = match &e {
            CkError::Pkcs11(rv, func) => format!("{func:?} → CKR_{rv:?}"),
            _ => e.to_string(),
        };
        TokenError::new(code, detail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn general_errors_say_why() {
        let e = TokenError::new(ErrorCode::General, "Sign → CKR_FunctionFailed");
        let m = e.user_message();
        assert!(
            m.starts_with("Không ký được: driver token báo thao tác thất bại"),
            "{m}"
        );
        assert!(m.contains("(Mã lỗi: Sign → CKR_FunctionFailed)"));
        let e = TokenError::new(ErrorCode::General, "Login → CKR_SomethingNew");
        assert_eq!(
            e.user_message(),
            "Không ký được: driver của token báo lỗi. (Mã lỗi: Login → CKR_SomethingNew)"
        );
        // Known cases keep their own wording.
        let e = TokenError::new(ErrorCode::PinIncorrect, "Login → CKR_PinIncorrect");
        assert_eq!(e.user_message(), ErrorCode::PinIncorrect.message_vi());
    }
}
