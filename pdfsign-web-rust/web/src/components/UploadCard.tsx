import { useEffect, useRef, useState } from "react";
import { ApiError, uploadPdf } from "../api";
import Icon from "./Icon";

const MAX = 50 * 1024 * 1024;

type State =
  | { kind: "idle" }
  | { kind: "uploading"; file: File; fraction: number; speed: number; eta: number | null }
  | { kind: "preparing"; file: File }
  | { kind: "error"; file: File | null; message: string };

function fmtSize(b: number) {
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return `${(b / 1024 / 1024).toFixed(b < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function validate(f: File): string | null {
  if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") return `"${f.name}" không phải file PDF. Chọn file có đuôi .pdf.`;
  if (f.size > MAX) return `File ${fmtSize(f.size)} vượt giới hạn 50 MB. Nén hoặc tách file rồi thử lại.`;
  if (f.size === 0) return "File rỗng. Chọn lại file khác.";
  return null;
}

/**
 * Hero upload: drop on the card or anywhere on the page, paste a file, or pick one.
 * Shows size, progress, speed and time left; can be cancelled.
 */
export default function UploadCard({
  onUploaded,
  onError,
  initialFile,
}: {
  onUploaded: (publicId: string) => void;
  /** Start uploading this file right away (e.g. after the sign-in gate). */
  initialFile?: File | null;
  /** Return true when the caller handled the error (e.g. sign-in gate). */
  onError?: (e: unknown, file: File) => boolean;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [over, setOver] = useState(false);
  const [pageDrag, setPageDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const busy = state.kind === "uploading" || state.kind === "preparing";

  async function start(file: File) {
    if (busy) return;
    const bad = validate(file);
    if (bad) return setState({ kind: "error", file: null, message: bad });
    const ctrl = new AbortController();
    abort.current = ctrl;
    const t0 = performance.now();
    setState({ kind: "uploading", file, fraction: 0, speed: 0, eta: null });
    try {
      const res = await uploadPdf(
        file,
        (fraction) => {
          const secs = (performance.now() - t0) / 1000;
          const speed = secs > 0.2 ? (fraction * file.size) / secs : 0;
          const eta = speed > 0 ? ((1 - fraction) * file.size) / speed : null;
          setState(fraction >= 1 ? { kind: "preparing", file } : { kind: "uploading", file, fraction, speed, eta });
        },
        ctrl.signal,
      );
      setState({ kind: "preparing", file });
      onUploaded(res.publicId);
    } catch (e) {
      if (e instanceof ApiError && e.code === "ABORTED") return setState({ kind: "idle" });
      if (onError?.(e, file)) return setState({ kind: "idle" });
      setState({ kind: "error", file, message: e instanceof Error ? e.message : "Tải lên lỗi, thử lại." });
    }
  }

  useEffect(() => {
    if (initialFile) void start(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Page-wide drop target + paste-to-upload.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setPageDrag(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setPageDrag(false);
    };
    const overFn = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setPageDrag(false);
      setOver(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) void start(f);
    };
    const paste = (e: ClipboardEvent) => {
      const f = Array.from(e.clipboardData?.files || [])[0];
      if (f) void start(f);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", overFn);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", overFn);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  });

  const pct = state.kind === "uploading" ? Math.round(state.fraction * 100) : state.kind === "preparing" ? 100 : 0;
  const step = state.kind === "preparing" ? 2 : 1;

  return (
    <div className={`up ${over ? "is-over" : ""} ${busy ? "is-busy" : ""} ${state.kind === "error" ? "is-error" : ""}`}>
      <svg className="up-ants" aria-hidden="true" preserveAspectRatio="none">
        <rect x="1" y="1" rx="17" ry="17" />
      </svg>
      {state.kind === "uploading" || state.kind === "preparing" ? (
        <div className="up-progress" aria-live="polite">
          <div className="up-file">
            <span className="up-file-ico">
              <Icon name="file" size={20} />
            </span>
            <div className="up-file-text">
              <strong title={state.file.name}>{state.file.name}</strong>
              <span>
                {state.kind === "preparing"
                  ? "Đã tải lên, đang mở trang đặt ô ký…"
                  : `${fmtSize(state.fraction * state.file.size)} / ${fmtSize(state.file.size)}${
                      state.speed ? `, ${fmtSize(state.speed)}/s` : ""
                    }${state.eta != null && state.eta > 1 ? `, còn ${Math.ceil(state.eta)} giây` : ""}`}
              </span>
            </div>
            <span className="up-pct">{pct}%</span>
          </div>
          <div className="up-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Tiến độ tải lên">
            <i style={{ width: `${pct}%` }} />
          </div>
          <div className="up-foot">
            <ol className="up-steps">
              <li className={step >= 1 ? "on" : ""}>Tải lên</li>
              <li className={step >= 2 ? "on" : ""}>Đặt ô ký</li>
              <li>Ký bằng token</li>
            </ol>
            {state.kind === "uploading" && (
              <button type="button" className="linkish" onClick={() => abort.current?.abort()}>
                Hủy
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          className="up-idle"
          role="button"
          tabIndex={0}
          aria-label="Chọn file PDF để ký số"
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), input.current?.click())}
          onDragEnter={() => setOver(true)}
          onDragLeave={() => setOver(false)}
        >
          <span className="up-ico">
            <Icon name="upload" size={24} />
          </span>
          <div className="up-text">
            <strong>{over ? "Thả file để bắt đầu" : "Kéo thả file PDF vào đây"}</strong>
            <span>
              hoặc <u>chọn file từ máy</u>, tối đa 50 MB
            </span>
          </div>
          <span className="btn btn-primary up-btn">Chọn file PDF</span>
        </div>
      )}
      {state.kind === "error" && (
        <div className="up-error" role="alert">
          <span>{state.message}</span>
          {state.file ? (
            <button type="button" className="linkish" onClick={() => state.file && void start(state.file)}>
              Thử lại
            </button>
          ) : (
            <button type="button" className="linkish" onClick={() => input.current?.click()}>
              Chọn file khác
            </button>
          )}
        </div>
      )}
      <ul className="up-trust">
        <li>
          <Icon name="shield" size={14} /> Khóa ký nằm trong token
        </li>
        <li>
          <Icon name="clock" size={14} /> File tự xóa sau 2 ngày
        </li>
        <li>
          <Icon name="check" size={14} /> Ký thử 2 file, không cần tài khoản
        </li>
      </ul>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void start(f);
        }}
      />
      {pageDrag && !busy && (
        <div className="up-overlay" aria-hidden="true">
          <div>
            <Icon name="upload" size={40} />
            <strong>Thả file PDF để ký số</strong>
            <span>Tối đa 50 MB</span>
          </div>
        </div>
      )}
    </div>
  );
}
