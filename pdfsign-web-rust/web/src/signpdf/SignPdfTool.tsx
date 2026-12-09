import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../components/Icon";
import SignaturePad from "../components/SignaturePad";
import { canvasToPng, prepareStampImage, trimCanvas } from "../imageTools";
import type { LoadedPdf, Placement, Sig } from "./engine";

type Engine = typeof import("./engine");
let enginePromise: Promise<Engine> | null = null;
const engine = () => (enginePromise ||= import("./engine"));

const MAX_BYTES = 50 * 1024 * 1024;
const FONTS = [
  { family: "Dancing Script", label: "Mềm mại" },
  { family: "Great Vibes", label: "Bay bướm" },
  { family: "Pacifico", label: "Đậm nét" },
];
const INKS = ["#1d3fa8", "#111827", "#b91c1c"];
const uid = () => Math.random().toString(36).slice(2, 10);

function loadSignatureFonts() {
  if (document.getElementById("sig-fonts")) return;
  const l = document.createElement("link");
  l.id = "sig-fonts";
  l.rel = "stylesheet";
  l.href = "https://fonts.googleapis.com/css2?family=Dancing+Script:wght@600&family=Great+Vibes&family=Pacifico&display=swap&subset=vietnamese";
  document.head.appendChild(l);
}

async function blobToSig(blob: Blob): Promise<Sig> {
  const png = new Uint8Array(await blob.arrayBuffer());
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  await img.decode();
  return { id: uid(), png, url, ratio: img.naturalWidth / Math.max(1, img.naturalHeight) };
}

function TypedSignature({ onSave }: { onSave: (b: Blob) => void }) {
  const [text, setText] = useState("");
  const [font, setFont] = useState(FONTS[0].family);
  const [ink, setInk] = useState(INKS[0]);
  useEffect(loadSignatureFonts, []);

  async function save() {
    const value = text.trim();
    if (!value) return;
    await document.fonts.load(`96px "${font}"`, value);
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    ctx.font = `96px "${font}", cursive`;
    c.width = Math.ceil(ctx.measureText(value).width) + 80;
    c.height = 200;
    ctx.font = `96px "${font}", cursive`;
    ctx.fillStyle = ink;
    ctx.textBaseline = "middle";
    ctx.fillText(value, 40, 104);
    onSave(await canvasToPng(trimCanvas(c, 8)));
  }

  return (
    <div className="sp-typed">
      <input className="input" placeholder="Gõ họ tên của bạn" value={text} maxLength={40} onChange={(e) => setText(e.target.value)} autoFocus />
      <div className="sp-font-grid" role="radiogroup" aria-label="Kiểu chữ">
        {FONTS.map((f) => (
          <button
            key={f.family}
            type="button"
            role="radio"
            aria-checked={font === f.family}
            className={`sp-font ${font === f.family ? "on" : ""}`}
            style={{ fontFamily: `"${f.family}", cursive`, color: ink }}
            onClick={() => setFont(f.family)}
          >
            {text.trim() || "Nguyễn Văn An"}
            <small>{f.label}</small>
          </button>
        ))}
      </div>
      <div className="sp-row">
        <div className="sp-inks" role="radiogroup" aria-label="Màu mực">
          {INKS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={ink === c} aria-label={c} className={`sp-ink ${ink === c ? "on" : ""}`} style={{ background: c }} onClick={() => setInk(c)} />
          ))}
        </div>
        <button className="btn btn-primary" disabled={!text.trim()} onClick={() => void save()}>
          Dùng chữ ký này
        </button>
      </div>
    </div>
  );
}

function UploadSignature({ onSave }: { onSave: (b: Blob) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pick(f: File | undefined) {
    if (!f) return;
    if (!f.type.startsWith("image/")) return setError("Chọn ảnh PNG hoặc JPG");
    setBusy(true);
    setError("");
    try {
      onSave(await prepareStampImage(f, true));
    } catch {
      setError("Không đọc được ảnh này");
    } finally {
      setBusy(false);
    }
  }
  return (
    <label className="sp-upload">
      <Icon name="upload" size={22} />
      <strong>{busy ? "Đang xử lý ảnh…" : "Chọn ảnh chữ ký tay"}</strong>
      <span>Chụp chữ ký trên giấy trắng. Nền trắng được xóa tự động.</span>
      <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      {error && <span className="sp-err">{error}</span>}
    </label>
  );
}

function SignatureDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (b: Blob) => void }) {
  const [tab, setTab] = useState<"draw" | "type" | "upload">("draw");
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Tạo chữ ký" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card card-pad modal sp-modal">
        <div className="sp-modal-head">
          <h3 className="h3">Tạo chữ ký</h3>
          <button className="icon-btn dark" onClick={onClose} aria-label="Đóng">
            ×
          </button>
        </div>
        <div className="seg" role="tablist">
          {(
            [
              ["draw", "Vẽ"],
              ["type", "Gõ tên"],
              ["upload", "Tải ảnh"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>
        {tab === "draw" && <SignaturePad inline onSave={onCreate} onCancel={onClose} />}
        {tab === "type" && <TypedSignature onSave={onCreate} />}
        {tab === "upload" && <UploadSignature onSave={onCreate} />}
      </div>
    </div>
  );
}

function PageView({
  pdf,
  index,
  width,
  placements,
  sigs,
  selected,
  onSelect,
  onAdd,
  onChange,
  onRemove,
}: {
  pdf: LoadedPdf;
  index: number;
  width: number;
  placements: Placement[];
  sigs: Sig[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onAdd: (page: number, fx: number, fy: number) => void;
  onChange: (p: Placement) => void;
  onRemove: (id: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(index < 2);
  const size = pdf.pages[index];
  const height = (width * size.h) / size.w;

  useEffect(() => {
    if (visible || !host.current) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: "600px" });
    io.observe(host.current);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || !canvas.current) return;
    let job: { cancel: () => void } | null = null;
    let alive = true;
    void engine().then((e) => {
      if (!alive || !canvas.current) return;
      job = e.renderPage(pdf, index, canvas.current, width);
    });
    return () => {
      alive = false;
      job?.cancel();
    };
  }, [visible, pdf, index, width]);

  function startDrag(e: React.PointerEvent, p: Placement, mode: "move" | "resize") {
    e.stopPropagation();
    e.preventDefault();
    onSelect(p.id);
    const sx = e.clientX;
    const sy = e.clientY;
    const start = { ...p };
    const ratio = (p.w * width) / (p.h * height);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / width;
      const dy = (ev.clientY - sy) / height;
      if (mode === "move") {
        onChange({ ...start, x: Math.min(1 - start.w, Math.max(0, start.x + dx)), y: Math.min(1 - start.h, Math.max(0, start.y + dy)) });
      } else {
        const w = Math.min(1 - start.x, Math.max(0.05, start.w + dx));
        const h = (w * width) / ratio / height;
        if (start.y + h <= 1) onChange({ ...start, w, h });
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  return (
    <div
      ref={host}
      className="sp-page"
      style={{ width, height }}
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onAdd(index, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      }}
    >
      <canvas ref={canvas} style={{ width, height }} aria-label={`Trang ${index + 1}`} />
      <span className="sp-page-no">Trang {index + 1}</span>
      {placements.map((p) => {
        const sig = sigs.find((s) => s.id === p.sigId);
        if (!sig) return null;
        return (
          <div
            key={p.id}
            className={`sp-box ${selected === p.id ? "on" : ""}`}
            style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` }}
            onPointerDown={(e) => startDrag(e, p, "move")}
            tabIndex={0}
            onKeyDown={(e) => (e.key === "Delete" || e.key === "Backspace") && onRemove(p.id)}
          >
            <img src={sig.url} alt="Chữ ký" draggable={false} />
            <button
              className="sp-box-x"
              aria-label="Xóa chữ ký này"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onRemove(p.id);
              }}
            >
              ×
            </button>
            <span className="sp-box-h" onPointerDown={(e) => startDrag(e, p, "resize")} />
          </div>
        );
      })}
    </div>
  );
}

export default function SignPdfTool() {
  const [file, setFile] = useState<File | null>(null);
  const [pdf, setPdf] = useState<LoadedPdf | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [sigs, setSigs] = useState<Sig[]>([]);
  const [activeSig, setActiveSig] = useState<string | null>(null);
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [width, setWidth] = useState(760);
  const stage = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pendingClick = useRef<{ page: number; fx: number; fy: number } | null>(null);

  useEffect(() => {
    const fit = () => stage.current && setWidth(Math.min(720, stage.current.clientWidth - 32));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [pdf]);

  async function open(f: File | undefined) {
    if (!f) return;
    setError("");
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") return setError("Chỉ nhận file PDF");
    if (f.size > MAX_BYTES) return setError("PDF quá lớn (tối đa 50MB)");
    setLoading(true);
    try {
      const e = await engine();
      const loaded = await e.loadPdf(f);
      setFile(f);
      setPdf(loaded);
      setPlacements([]);
      setDone(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setError(/password|encrypt/i.test(msg) ? "PDF có mật khẩu. Mở khóa file rồi thử lại." : msg || "Không mở được file này");
    } finally {
      setLoading(false);
    }
  }

  const add = useCallback(
    (page: number, fx: number, fy: number) => {
      const sig = sigs.find((s) => s.id === activeSig);
      if (!sig || !pdf) {
        pendingClick.current = { page, fx, fy };
        setDialog(true);
        return;
      }
      const ps = pdf.pages[page];
      const w = 0.24;
      const h = (w * ps.w) / sig.ratio / ps.h;
      const p: Placement = {
        id: uid(),
        page,
        sigId: sig.id,
        w,
        h,
        x: Math.min(1 - w, Math.max(0, fx - w / 2)),
        y: Math.min(1 - h, Math.max(0, fy - h / 2)),
      };
      setPlacements((xs) => [...xs, p]);
      setSelected(p.id);
      setDone(false);
    },
    [sigs, activeSig, pdf],
  );

  async function created(blob: Blob) {
    const sig = await blobToSig(blob);
    setSigs((xs) => [...xs, sig]);
    setActiveSig(sig.id);
    setDialog(false);
    const click = pendingClick.current;
    pendingClick.current = null;
    if (pdf) {
      const target = click || { page: 0, fx: 0.7, fy: 0.85 };
      const ps = pdf.pages[target.page];
      const w = 0.24;
      const h = (w * ps.w) / sig.ratio / ps.h;
      const p: Placement = {
        id: uid(),
        page: target.page,
        sigId: sig.id,
        w,
        h,
        x: Math.min(1 - w, Math.max(0, target.fx - w / 2)),
        y: Math.min(1 - h, Math.max(0, target.fy - h / 2)),
      };
      setPlacements((xs) => [...xs, p]);
      setSelected(p.id);
    }
  }

  async function download() {
    if (!pdf || !file || !placements.length) return;
    setSaving(true);
    setError("");
    try {
      const e = await engine();
      const bytes = await e.exportSigned(pdf, sigs, placements);
      const blob = new Blob([bytes as unknown as BlobPart], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file.name.replace(/\.pdf$/i, "") + "-da-ky.pdf";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error && /encrypt/i.test(err.message) ? "PDF có mật khẩu hoặc bị khóa chỉnh sửa." : "Không tạo được file. Thử lại hoặc dùng file khác.");
    } finally {
      setSaving(false);
    }
  }

  if (!pdf) {
    return (
      <div
        className={`sp-drop ${drag ? "over" : ""}`}
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void open(e.dataTransfer.files?.[0]);
        }}
      >
        <span className="sp-drop-ico">
          <Icon name="file" size={28} />
        </span>
        <strong>{loading ? "Đang mở PDF…" : "Kéo file PDF vào đây"}</strong>
        <span>hoặc bấm để chọn file, tối đa 50MB. File được xử lý ngay trên máy bạn, không tải lên máy chủ.</span>
        <span className="btn btn-primary">Chọn file PDF</span>
        {error && (
          <span className="sp-err" role="alert">
            {error}
          </span>
        )}
        <input ref={input} type="file" accept="application/pdf" hidden onChange={(e) => void open(e.target.files?.[0])} />
      </div>
    );
  }

  return (
    <div className="sp-app">
      <div className="sp-bar">
        <div className="sp-file">
          <Icon name="file" size={16} />
          <span title={file?.name}>{file?.name}</span>
          <button className="linkish" onClick={() => input.current?.click()}>
            Đổi file
          </button>
          <input ref={input} type="file" accept="application/pdf" hidden onChange={(e) => void open(e.target.files?.[0])} />
        </div>
        <div className="sp-sigs">
          {sigs.map((s) => (
            <button key={s.id} className={`sp-sig ${activeSig === s.id ? "on" : ""}`} onClick={() => setActiveSig(s.id)} aria-label="Chọn chữ ký này">
              <img src={s.url} alt="" />
            </button>
          ))}
          <button className="btn btn-ghost btn-sm" onClick={() => setDialog(true)}>
            <Icon name="pen" size={14} /> {sigs.length ? "Thêm chữ ký" : "Tạo chữ ký"}
          </button>
        </div>
        <button className="btn btn-primary" disabled={!placements.length || saving} onClick={() => void download()}>
          <Icon name="download" size={16} /> {saving ? "Đang tạo file…" : "Tải PDF đã ký"}
        </button>
      </div>
      <p className="sp-hint">
        {sigs.length
          ? "Bấm vào trang để đặt chữ ký. Kéo để di chuyển, kéo góc dưới phải để đổi cỡ, phím Delete để xóa."
          : "Bấm vào chỗ cần ký trên trang, hoặc bấm Tạo chữ ký."}
      </p>
      {pdf.signed && (
        <div className="notice-warn">
          File này đã có chữ ký số. Thêm ảnh chữ ký sẽ làm chữ ký số cũ không còn hợp lệ. Muốn ký thêm mà giữ chữ ký cũ, hãy{" "}
          <Link to="/#upload">ký số bằng USB Token</Link>.
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {done && (
        <div className="sp-done">
          <Icon name="check" size={18} />
          <div>
            <strong>Đã tải file về máy.</strong> Đây là chữ ký hình ảnh, phù hợp giấy tờ nội bộ. Hợp đồng, hóa đơn cần giá trị pháp lý thì ký số
            bằng USB Token.
          </div>
          <Link className="btn btn-soft btn-sm" to="/#upload">
            Ký số USB Token
          </Link>
        </div>
      )}
      <div className="sp-stage" ref={stage}>
        {pdf.pages.map((_, i) => (
          <PageView
            key={`${file?.name}-${i}`}
            pdf={pdf}
            index={i}
            width={width}
            placements={placements.filter((p) => p.page === i)}
            sigs={sigs}
            selected={selected}
            onSelect={setSelected}
            onAdd={(pg, fx, fy) => (selected ? setSelected(null) : add(pg, fx, fy))}
            onChange={(p) => setPlacements((xs) => xs.map((x) => (x.id === p.id ? p : x)))}
            onRemove={(id) => setPlacements((xs) => xs.filter((x) => x.id !== id))}
          />
        ))}
      </div>
      {dialog && (
        <SignatureDialog
          onClose={() => {
            pendingClick.current = null;
            setDialog(false);
          }}
          onCreate={(b) => void created(b)}
        />
      )}
    </div>
  );
}
