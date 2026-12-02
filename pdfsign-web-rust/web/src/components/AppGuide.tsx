import { useEffect, useState } from "react";
import { WINDOWS_INSTALLER_URL, WINDOWS_APP_VERSION } from "../homeContent";

export const APP_SEEN_KEY = "pdfsign.appSeen";

export function appSeenHere(): boolean {
  try {
    return localStorage.getItem(APP_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberAppSeen() {
  try {
    localStorage.setItem(APP_SEEN_KEY, "1");
  } catch {
    /* private mode */
  }
}

const isWindows = () => typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/**
 * Shown when the user presses Ký on a computer where the PDFSign app has never opened
 * ("first"), or when the app has not opened a few seconds after launching ("stuck").
 * Both keep the same signing session: once the app opens, the page carries on by itself.
 */
export default function AppGuide({
  mode,
  onLaunch,
  onClose,
}: {
  mode: "first" | "stuck";
  onLaunch: () => void;
  onClose: () => void;
}) {
  const [downloaded, setDownloaded] = useState(false);
  const win = isWindows();

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  return (
    <div className="modal-backdrop app-guide-backdrop" role="dialog" aria-modal="true" aria-labelledby="app-guide-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card app-guide">
        <button type="button" className="app-guide-x" onClick={onClose} aria-label="Đóng">
          ×
        </button>
        {mode === "stuck" ? (
          <>
            <h2 id="app-guide-title">Chưa thấy app PDFSign mở</h2>
            <p className="app-guide-lead">Phiên ký vẫn đang chờ. Kiểm tra một trong hai trường hợp sau.</p>
            <div className="app-guide-case">
              <div>
                <strong>Trình duyệt hỏi “Mở PDFSign?”</strong>
                <span>Bấm Mở (nên tích “Luôn cho phép” để lần sau không hỏi lại).</span>
              </div>
              <button type="button" className="btn btn-primary" onClick={onLaunch}>
                Mở lại PDFSign
              </button>
            </div>
            <div className="app-guide-case">
              <div>
                <strong>Máy chưa cài app PDFSign</strong>
                <span>Tải về, cài trong khoảng 1 phút, rồi bấm “Mở lại PDFSign”.</span>
              </div>
              <a className="btn btn-ghost" href={WINDOWS_INSTALLER_URL} onClick={() => setDownloaded(true)}>
                {downloaded ? "Đang tải…" : "Tải PDFSign"}
              </a>
            </div>
            <ChromeTip />
            <SmartScreenTip />
          </>
        ) : (
          <>
            <h2 id="app-guide-title">Cài app PDFSign để ký bằng USB Token</h2>
            <p className="app-guide-lead">
              Trình duyệt không đọc được USB Token, nên PDFSign ký qua một app nhỏ trên máy tính. Chỉ cần cài một lần, những lần sau bấm Ký là app tự mở.
            </p>
            {!win && (
              <p className="app-guide-warn">
                App PDFSign hiện chạy trên Windows. Hãy mở trang này trên máy tính Windows đang cắm USB Token.
              </p>
            )}
            <ol className="app-guide-steps">
              <li className={downloaded ? "done" : "now"}>
                <div>
                  <strong>Tải app PDFSign</strong>
                  <span>
                    File PDFSign-setup.exe, khoảng 8 MB, bản {WINDOWS_APP_VERSION}.
                  </span>
                  <ChromeTip />
                </div>
                <a className={`btn ${downloaded ? "btn-ghost" : "btn-primary"}`} href={WINDOWS_INSTALLER_URL} onClick={() => setDownloaded(true)}>
                  {downloaded ? "Tải lại" : "Tải PDFSign"}
                </a>
              </li>
              <li className={downloaded ? "now" : ""}>
                <div>
                  <strong>Mở file vừa tải và cài</strong>
                  <span>Không cần quyền quản trị, cài xong trong khoảng 1 phút.</span>
                  <SmartScreenTip inline />
                </div>
              </li>
              <li className={downloaded ? "now" : ""}>
                <div>
                  <strong>Cắm USB Token, bấm Mở PDFSign</strong>
                  <span>Trình duyệt hỏi “Mở PDFSign?” thì chọn Mở, rồi nhập PIN trong cửa sổ PDFSign.</span>
                </div>
                <button type="button" className={`btn ${downloaded ? "btn-primary" : "btn-ghost"}`} onClick={onLaunch}>
                  Mở PDFSign
                </button>
              </li>
            </ol>
            <p className="app-guide-foot">
              Máy đã có app?{" "}
              <button type="button" className="linkish" onClick={onLaunch}>
                Mở PDFSign để ký ngay
              </button>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/** Chrome flags new, rarely downloaded installers as suspicious until they build reputation. */
function ChromeTip() {
  return (
    <span className="app-guide-tip">
      Nếu Chrome báo “tệp đáng ngờ”, nhấn <b>Ctrl+J</b> để mở danh sách tải xuống, bấm vào file PDFSign-setup.exe rồi chọn <b>Giữ lại / Tải xuống</b>.
    </span>
  );
}

function SmartScreenTip({ inline = false }: { inline?: boolean }) {
  return (
    <span className={inline ? "app-guide-tip" : "app-guide-tip block"}>
      Nếu Windows hiện khung xanh cảnh báo (SmartScreen), bấm <b>More info / Thông tin thêm</b> rồi <b>Run anyway / Vẫn chạy</b>.
    </span>
  );
}
