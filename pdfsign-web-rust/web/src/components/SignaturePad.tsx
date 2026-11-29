import { useEffect, useRef, useState } from "react";
import { canvasToPng, trimCanvas } from "../imageTools";

const INKS = [
  { value: "#1d3fa8", label: "Xanh" },
  { value: "#111827", label: "Đen" },
];

/** Draw a handwritten signature; returns a transparent, cropped PNG. */
export default function SignaturePad({
  onSave,
  onCancel,
  inline = false,
}: {
  onSave: (png: Blob) => void;
  /** Omit to hide the cancel button (e.g. when the pad is part of a page). */
  onCancel?: () => void;
  /** Render just the pad (inside another dialog) instead of its own modal. */
  inline?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ink, setInk] = useState(INKS[0].value);
  const [empty, setEmpty] = useState(true);
  const last = useRef<{ x: number; y: number; t: number; w: number } | null>(null);

  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  }, []);

  function pos(e: React.PointerEvent) {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() };
  }

  function down(e: React.PointerEvent) {
    ref.current!.setPointerCapture(e.pointerId);
    last.current = { ...pos(e), w: 2.6 };
  }

  function move(e: React.PointerEvent) {
    const prev = last.current;
    if (!prev) return;
    const p = pos(e);
    const dist = Math.hypot(p.x - prev.x, p.y - prev.y);
    if (dist < 1) return;
    // Faster strokes are thinner, like a pen.
    const speed = dist / Math.max(1, p.t - prev.t);
    const w = Math.max(1.2, Math.min(3.4, prev.w * 0.6 + (3.6 - speed * 1.6) * 0.4));
    const ctx = ref.current!.getContext("2d")!;
    ctx.strokeStyle = ink;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last.current = { ...p, w };
    setEmpty(false);
  }

  function up() {
    last.current = null;
  }

  function clear() {
    const c = ref.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    setEmpty(true);
  }

  async function save() {
    onSave(await canvasToPng(trimCanvas(ref.current!, 8)));
  }

  const pad = (
    <>
        <div className="panel-title">
          <h2 className="h3">Vẽ chữ ký tay</h2>
          <div className="seg">
            {INKS.map((i) => (
              <button key={i.value} type="button" className={ink === i.value ? "active" : ""} onClick={() => setInk(i.value)}>
                <span className="ink-dot" style={{ background: i.value }} /> {i.label}
              </button>
            ))}
          </div>
        </div>
        <canvas
          ref={ref}
          className="sig-pad"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
        <p className="tiny" style={{ margin: "8px 0 0" }}>Ký bằng chuột, bút cảm ứng hoặc ngón tay.</p>
        <div className="toolbar" style={{ marginTop: 14, marginBottom: 0, justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-ghost" onClick={clear} disabled={empty}>
            Xóa
          </button>
          {onCancel && (
            <button type="button" className="btn btn-ghost" onClick={onCancel}>
              Hủy
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={empty}>
            Dùng chữ ký này
          </button>
        </div>
    </>
  );
  if (inline) return <div className="sig-pad-inline">{pad}</div>;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Vẽ chữ ký tay">
      <div className="card card-pad modal" style={{ width: "min(620px, 100%)" }}>
        {pad}
      </div>
    </div>
  );
}
