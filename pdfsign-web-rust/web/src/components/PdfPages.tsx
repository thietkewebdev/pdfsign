import { useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

/** Fractions of the displayed page, PDF bottom-left origin (same as the signer app). */
export type Rect = { x: number; y: number; w: number; h: number };
export type PageRef = number | "LAST";

export type PageBox = {
  key: string;
  page: PageRef;
  rect: Rect;
  color: string;
  label: string;
  editable?: boolean;
  /** Pulse to draw attention ("ký ở đây"). */
  highlight?: boolean;
};

const MIN_W = 0.06;
const MIN_H = 0.03;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function clampRect(r: Rect): Rect {
  const w = clamp(r.w, MIN_W, 1);
  const h = clamp(r.h, MIN_H, 1);
  return { x: clamp(r.x, 0, 1 - w), y: clamp(r.y, 0, 1 - h), w, h };
}

type Size = { w: number; h: number };

/**
 * All pages of a PDF, stacked and rendered lazily, with positioned boxes.
 * Clicking empty page space calls `onPageClick` (to add a box there).
 */
export default function PdfPages({
  url,
  boxes,
  selected,
  onSelect,
  onChange,
  onRemove,
  onPageClick,
  onLoaded,
  maxWidth = 860,
  scrollToBoxes = false,
}: {
  url: string;
  boxes: PageBox[];
  selected?: string | null;
  onSelect?: (key: string | null) => void;
  onChange?: (key: string, rect: Rect, page: number) => void;
  onRemove?: (key: string) => void;
  onPageClick?: (page: number, x: number, y: number) => void;
  onLoaded?: (numPages: number) => void;
  maxWidth?: number;
  /** Once loaded, scroll the first box into view (boxes are often on the last page). */
  scrollToBoxes?: boolean;
}) {
  const [sizes, setSizes] = useState<Size[] | null>(null);
  const [error, setError] = useState("");
  const [width, setWidth] = useState(maxWidth);
  const wrap = useRef<HTMLDivElement>(null);
  const pdfRef = useRef<pdfjs.PDFDocumentProxy | null>(null);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    let cancelled = false;
    setSizes(null);
    setError("");
    (async () => {
      const data = await fetch(url, { credentials: "include" }).then((r) => {
        if (!r.ok) throw new Error("Không tải được tài liệu");
        return r.arrayBuffer();
      });
      const pdf = await pdfjs.getDocument({ data }).promise;
      if (cancelled) return;
      pdfRef.current = pdf;
      const s: Size[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
        s.push({ w: vp.width, h: vp.height });
      }
      if (cancelled) return;
      setSizes(s);
      onLoadedRef.current?.(pdf.numPages);
    })().catch((e) => !cancelled && setError(String(e.message || e)));
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const update = () => setWidth(Math.min(maxWidth, Math.max(240, el.clientWidth)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [maxWidth, sizes]);

  const scrolled = useRef(false);
  useEffect(() => {
    if (!scrollToBoxes || !sizes || scrolled.current) return;
    scrolled.current = true;
    const t = window.setTimeout(() => wrap.current?.querySelector(".pp-box")?.scrollIntoView({ behavior: "smooth", block: "center" }), 350);
    return () => window.clearTimeout(t);
  }, [scrollToBoxes, sizes]);

  if (error) return <div className="error">{error}</div>;
  const n = sizes?.length ?? 0;
  const pageOf = (p: PageRef) => (p === "LAST" ? n : p);

  return (
    <div className="pp" ref={wrap}>
      {!sizes ? (
        <div className="pp-loading">
          <div className="skeleton" style={{ height: 420 }} />
        </div>
      ) : (
        sizes.map((s, i) => (
          <PageView
            key={i}
            index={i + 1}
            total={n}
            pdf={pdfRef.current!}
            size={s}
            width={width}
            boxes={boxes.filter((b) => pageOf(b.page) === i + 1)}
            selected={selected}
            onSelect={onSelect}
            onChange={onChange}
            onRemove={onRemove}
            onPageClick={onPageClick}
          />
        ))
      )}
    </div>
  );
}

function PageView({
  index,
  total,
  pdf,
  size,
  width,
  boxes,
  selected,
  onSelect,
  onChange,
  onRemove,
  onPageClick,
}: {
  index: number;
  total: number;
  pdf: pdfjs.PDFDocumentProxy;
  size: Size;
  width: number;
  boxes: PageBox[];
  selected?: string | null;
  onSelect?: (key: string | null) => void;
  onChange?: (key: string, rect: Rect, page: number) => void;
  onRemove?: (key: string) => void;
  onPageClick?: (page: number, x: number, y: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(index <= 2);
  const height = (width * size.h) / size.w;

  useEffect(() => {
    const el = host.current;
    if (!el || visible) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let task: pdfjs.RenderTask | null = null;
    let cancelled = false;
    (async () => {
      const pg = await pdf.getPage(index);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = pg.getViewport({ scale: (width / size.w) * dpr });
      const c = canvas.current;
      if (!c || cancelled) return;
      c.width = vp.width;
      c.height = vp.height;
      task = pg.render({ canvasContext: c.getContext("2d")!, viewport: vp });
      await task.promise;
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, pdf, index, width, size.w]);

  function startDrag(ev: React.PointerEvent, b: PageBox, handle?: string) {
    if (!b.editable || !onChange) return;
    ev.stopPropagation();
    ev.preventDefault();
    const r = host.current!.getBoundingClientRect();
    const sx = ev.clientX;
    const sy = ev.clientY;
    const start = b.rect;
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - sx) / r.width;
      const dy = -(e.clientY - sy) / r.height;
      let { x, y, w, h } = start;
      if (!handle) {
        x += dx;
        y += dy;
      } else {
        if (handle.includes("e")) w = start.w + dx;
        if (handle.includes("w")) {
          w = start.w - dx;
          x = start.x + start.w - Math.max(w, MIN_W);
        }
        if (handle.includes("n")) h = start.h + dy;
        if (handle.includes("s")) {
          h = start.h - dy;
          y = start.y + start.h - Math.max(h, MIN_H);
        }
      }
      onChange(b.key, clampRect({ x, y, w, h }), index);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  return (
    <div className="pp-page-wrap" style={{ width }}>
      <div
        ref={host}
        className={`pp-page ${onPageClick ? "is-placing" : ""}`}
        style={{ width, height }}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains("pp-canvas")) return;
          onSelect?.(null);
          if (!onPageClick) return;
          const r = host.current!.getBoundingClientRect();
          onPageClick(index, (e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height);
        }}
      >
        <canvas ref={canvas} className="pp-canvas" style={{ width, height }} aria-label={`Trang ${index}`} />
        {boxes.map((b) => (
          <div
            key={b.key}
            className={`pp-box ${selected === b.key ? "is-selected" : ""} ${b.highlight ? "is-highlight" : ""} ${b.editable ? "is-editable" : ""}`}
            style={{
              left: `${b.rect.x * 100}%`,
              top: `${(1 - b.rect.y - b.rect.h) * 100}%`,
              width: `${b.rect.w * 100}%`,
              height: `${b.rect.h * 100}%`,
              ["--box" as string]: b.color,
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect?.(b.key);
              startDrag(e, b);
            }}
          >
            <span className="pp-box-label">{b.label}</span>
            {b.editable && selected === b.key && (
              <>
                {["nw", "ne", "sw", "se"].map((h) => (
                  <span key={h} className={`pp-handle pp-handle-${h}`} onPointerDown={(e) => startDrag(e, b, h)} />
                ))}
                {onRemove && (
                  <button
                    type="button"
                    className="pp-box-del"
                    aria-label="Xóa ô"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onRemove(b.key)}
                  >
                    ×
                  </button>
                )}
              </>
            )}
          </div>
        ))}
      </div>
      <div className="pp-page-no">
        Trang {index}/{total}
      </div>
    </div>
  );
}
