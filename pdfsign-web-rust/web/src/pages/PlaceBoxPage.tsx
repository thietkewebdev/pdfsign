import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api, ApiError, Doc } from "../api";
import StampPreview from "../components/StampPreview";
import AppGuide, { appSeenHere, rememberAppSeen } from "../components/AppGuide";
import { WINDOWS_INSTALLER_URL } from "../homeContent";
import { listTemplates, PreviewRequest, TemplateList } from "../stamp";
import { useToast } from "../toast";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

/** Fractions of the displayed page, PDF bottom-left origin (same as the signer). */
type Rect = { x: number; y: number; w: number; h: number };
type SigBox = { id: number; page: number; rect: Rect };
type Phase = "edit" | "waiting" | "done";
type Selection = { kind: "sig"; id: number } | { kind: "initials" } | null;
type PageSize = { w: number; h: number };
type JobStatus = {
  status: string;
  errorCode?: string | null;
  appOpened?: boolean;
  signedDownloadUrl?: string | null;
  signer?: { cn?: string | null; org?: string | null; issuer?: string | null } | null;
  signatureCount?: number;
  initialsCount?: number;
  retentionLabel?: string;
};

const DEFAULT_RECT: Rect = { x: 0.6, y: 0.06, w: 0.34, h: 0.1 };
const MIN_W = 0.06;
const MIN_H = 0.025;
const MAX_SIGS = 10;
/** Without a sign of the app this long after launching, explain what to do. */
const APP_HINT_MS = 7_000;

const INITIAL_SPOTS: { value: string; label: string; rect: Rect }[] = [
  { value: "br", label: "Góc dưới phải", rect: { x: 0.8, y: 0.025, w: 0.15, h: 0.045 } },
  { value: "bl", label: "Góc dưới trái", rect: { x: 0.05, y: 0.025, w: 0.15, h: 0.045 } },
  { value: "tr", label: "Góc trên phải", rect: { x: 0.8, y: 0.93, w: 0.15, h: 0.045 } },
];

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

function clampRect(r: Rect): Rect {
  const w = clamp(r.w, MIN_W, 1);
  const h = clamp(r.h, MIN_H, 1);
  return { w, h, x: clamp(r.x, 0, 1 - w), y: clamp(r.y, 0, 1 - h) };
}

export default function PlaceBoxPage() {
  const { publicId = "" } = useParams();
  const toast = useToast();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState("");
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [numPages, setNumPages] = useState(1);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [fitScale, setFitScale] = useState(1);
  const [boxes, setBoxes] = useState<SigBox[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [initialsOn, setInitialsOn] = useState(false);
  const [initialsRect, setInitialsRect] = useState<Rect>(INITIAL_SPOTS[0].rect);
  const [templates, setTemplates] = useState<TemplateList | null>(null);
  const [templateId, setTemplateId] = useState<string>("default");
  const [phase, setPhase] = useState<Phase>("edit");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<JobStatus | null>(null);
  const [showAppHint, setShowAppHint] = useState(false);
  const [guide, setGuide] = useState<"first" | "stuck" | null>(null);
  const [appOpened, setAppOpened] = useState(false);
  const [launched, setLaunched] = useState(false);
  const deepLinkRef = useRef("");
  const hintTimer = useRef(0);
  const appOpenedRef = useRef(false);
  const [appOutdated, setAppOutdated] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const thumbsRef = useRef<(HTMLCanvasElement | null)[]>([]);
  const pdfRef = useRef<pdfjs.PDFDocumentProxy | null>(null);
  const nextId = useRef(1);
  const pollStop = useRef(false);

  // --- data ---------------------------------------------------------------------------------
  useEffect(() => {
    api<Doc>(`/documents/${publicId}`)
      .then(setDoc)
      .catch((e) => setError(e.message));
    listTemplates()
      .then((t) => {
        setTemplates(t);
        const def = t.templates.find((x) => x.isDefault);
        if (def) setTemplateId(def.id);
      })
      .catch(() => undefined);
  }, [publicId]);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    (async () => {
      setLoadingPdf(true);
      const url = doc.fileUrl || `/api/v1/documents/${publicId}/file`;
      const data = await fetch(url, { credentials: "include" }).then((r) => {
        if (!r.ok) throw new Error("Không tải được PDF");
        return r.arrayBuffer();
      });
      const pdf = await pdfjs.getDocument({ data }).promise;
      if (cancelled) return;
      pdfRef.current = pdf;
      const s: PageSize[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
        s.push({ w: vp.width, h: vp.height });
      }
      setSizes(s);
      setNumPages(pdf.numPages);
      // Default: one signature box on the last page.
      setPage(pdf.numPages);
      setBoxes([{ id: nextId.current++, page: pdf.numPages, rect: DEFAULT_RECT }]);
      setLoadingPdf(false);
      for (let i = 1; i <= pdf.numPages && !cancelled; i++) {
        const canvas = thumbsRef.current[i - 1];
        if (!canvas) continue;
        const pg = await pdf.getPage(i);
        const vp = pg.getViewport({ scale: 0.22 });
        canvas.width = vp.width;
        canvas.height = vp.height;
        await pg.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
      }
    })().catch((e) => {
      if (!cancelled) {
        setError(String(e.message || e));
        setLoadingPdf(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [doc, publicId]);

  // Fit-to-width scale follows the viewer width.
  useEffect(() => {
    const el = wrapRef.current;
    const size = sizes[page - 1];
    if (!el || !size) return;
    // Whole page visible: fit width and height of the viewer.
    const update = () =>
      setFitScale(clamp(Math.min((el.clientWidth - 48) / size.w, (el.clientHeight - 48) / size.h), 0.3, 2.5));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sizes, page, loadingPdf]);

  const scale = zoom === "fit" ? fitScale : zoom;
  const size = sizes[page - 1] || { w: 595, h: 842 };

  useEffect(() => {
    const pdf = pdfRef.current;
    if (!pdf || loadingPdf) return;
    let cancelled = false;
    let task: pdfjs.RenderTask | null = null;
    (async () => {
      const pg = await pdf.getPage(clamp(page, 1, pdf.numPages));
      const dpr = window.devicePixelRatio || 1;
      const vp = pg.getViewport({ scale: scale * dpr });
      const canvas = canvasRef.current;
      if (!canvas || cancelled) return;
      canvas.width = vp.width;
      canvas.height = vp.height;
      canvas.style.width = `${vp.width / dpr}px`;
      canvas.style.height = `${vp.height / dpr}px`;
      task = pg.render({ canvasContext: canvas.getContext("2d")!, viewport: vp });
      await task.promise;
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [page, scale, loadingPdf]);

  useEffect(
    () => () => {
      pollStop.current = true;
    },
    [],
  );

  // --- boxes ----------------------------------------------------------------------------------
  const sigPages = useMemo(() => new Set(boxes.map((b) => b.page)), [boxes]);
  const initialsPages = useMemo(
    () => (initialsOn ? Array.from({ length: numPages }, (_, i) => i + 1).filter((p) => !sigPages.has(p)) : []),
    [initialsOn, numPages, sigPages],
  );
  const canCustomize = !!templates?.canCustomize;

  const updateBox = useCallback((id: number, rect: Rect) => {
    setBoxes((bs) => bs.map((b) => (b.id === id ? { ...b, rect: clampRect(rect) } : b)));
  }, []);

  function addBox(p = page, at?: { x: number; y: number }) {
    if (boxes.length >= MAX_SIGS) {
      toast.push(`Tối đa ${MAX_SIGS} ô chữ ký`, "err");
      return;
    }
    const base = boxes[boxes.length - 1]?.rect || DEFAULT_RECT;
    const rect = at
      ? clampRect({ ...base, x: at.x - base.w / 2, y: at.y - base.h / 2 })
      : clampRect({ ...base, y: base.y + (boxes.some((b) => b.page === p) ? base.h + 0.02 : 0) });
    const id = nextId.current++;
    setBoxes((bs) => [...bs, { id, page: p, rect }]);
    setSelection({ kind: "sig", id });
  }

  function removeBox(id: number) {
    setBoxes((bs) => bs.filter((b) => b.id !== id));
    setSelection(null);
  }

  /** Drag (move) or resize from a handle; works with mouse, pen and touch. */
  function startDrag(ev: React.PointerEvent, rect: Rect, apply: (r: Rect) => void, handle?: string) {
    if (phase !== "edit") return;
    ev.stopPropagation();
    ev.preventDefault();
    const stage = stageRef.current!.getBoundingClientRect();
    const sx = ev.clientX;
    const sy = ev.clientY;
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - sx) / stage.width;
      const dy = -(e.clientY - sy) / stage.height; // PDF y grows upwards
      let { x, y, w, h } = rect;
      if (!handle) {
        x += dx;
        y += dy;
      } else {
        if (handle.includes("e")) w = rect.w + dx;
        if (handle.includes("w")) {
          w = rect.w - dx;
          x = rect.x + rect.w - Math.max(w, MIN_W);
        }
        if (handle.includes("n")) h = rect.h + dy;
        if (handle.includes("s")) {
          h = rect.h - dy;
          y = rect.y + rect.h - Math.max(h, MIN_H);
        }
      }
      apply(clampRect({ x, y, w, h }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function onStageDown(ev: React.PointerEvent) {
    if (phase !== "edit" || ev.button !== 0) return;
    const r = stageRef.current!.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width;
    const y = 1 - (ev.clientY - r.top) / r.height;
    if (!sigPages.has(page)) addBox(page, { x, y });
    else setSelection(null);
  }

  // Keyboard: Delete removes, arrows nudge (Shift = bigger steps).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (phase !== "edit" || !selection) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      const step = e.shiftKey ? 0.02 : 0.004;
      const nudge = (dx: number, dy: number) => {
        if (selection.kind === "sig") {
          const b = boxes.find((x) => x.id === selection.id);
          if (b) updateBox(b.id, { ...b.rect, x: b.rect.x + dx, y: b.rect.y + dy });
        } else {
          setInitialsRect((r) => clampRect({ ...r, x: r.x + dx, y: r.y + dy }));
        }
      };
      if ((e.key === "Delete" || e.key === "Backspace") && selection.kind === "sig") {
        e.preventDefault();
        removeBox(selection.id);
      } else if (e.key === "ArrowLeft") nudge(-step, 0);
      else if (e.key === "ArrowRight") nudge(step, 0);
      else if (e.key === "ArrowUp") nudge(0, step);
      else if (e.key === "ArrowDown") nudge(0, -step);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, selection, boxes, updateBox]);

  // --- signing --------------------------------------------------------------------------------
  async function pollJob(jobId: string) {
    if (pollStop.current) return;
    try {
      const s = await api<JobStatus>(`/jobs/${jobId}/status`);
      if (s.appOpened) {
        appOpenedRef.current = true;
        setAppOpened(true);
        setGuide(null);
        setShowAppHint(false);
        window.clearTimeout(hintTimer.current);
        rememberAppSeen();
      }
      if (s.signedDownloadUrl) {
        setResult(s);
        setPhase("done");
        setShowAppHint(false);
        toast.push("Đã ký xong", "ok");
        return;
      }
      if (s.errorCode === "APP_OUTDATED") {
        setPhase("edit");
        setAppOutdated(true);
        return;
      }
      if (["READY", "CREATED", "IN_PROGRESS"].includes(s.status)) {
        window.setTimeout(() => void pollJob(jobId), 1500);
      } else {
        setPhase("edit");
        setError("Phiên ký đã hết hạn. Bấm Ký để thử lại.");
      }
    } catch {
      window.setTimeout(() => void pollJob(jobId), 2500);
    }
  }

  async function sign() {
    if (!doc || !boxes.length) return;
    setBusy(true);
    setError("");
    setShowAppHint(false);
    setAppOutdated(false);
    pollStop.current = false;
    try {
      const ordered = [...boxes].sort((a, b) => b.page - a.page || a.id - b.id);
      const res = await api<{ jobId: string; deepLink: string; appSeen?: boolean }>("/jobs", {
        method: "POST",
        body: JSON.stringify({
          documentId: doc.id,
          templateId: canCustomize ? templateId : undefined,
          signatures: ordered.map((b) => ({ page: b.page, rectPct: b.rect })),
          initials: initialsPages.map((p) => ({ page: p, rectPct: initialsRect })),
        }),
      });
      setPhase("waiting");
      setSelection(null);
      setAppOpened(false);
      setLaunched(false);
      appOpenedRef.current = false;
      deepLinkRef.current = res.deepLink;
      // First time on this computer: show how to install before sending a link that would do nothing.
      if (res.appSeen || appSeenHere()) launchApp();
      else setGuide("first");
      void pollJob(res.jobId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Lỗi";
      setError(msg);
      toast.push(msg, "err");
      if (e instanceof ApiError && e.code === "GUEST_LIMIT_REACHED") {
        window.location.href = "/register";
      }
    } finally {
      setBusy(false);
    }
  }

  function launchApp() {
    if (!deepLinkRef.current) return;
    setGuide(null);
    setLaunched(true);
    window.location.href = deepLinkRef.current;
    window.clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => {
      if (pollStop.current) return;
      setShowAppHint(true);
      if (!appOpenedRef.current) setGuide("stuck");
    }, APP_HINT_MS);
  }

  function cancelWaiting() {
    pollStop.current = true;
    window.clearTimeout(hintTimer.current);
    setPhase("edit");
    setShowAppHint(false);
    setGuide(null);
  }

  // --- render ---------------------------------------------------------------------------------
  const previewFor = (rect: Rect, initials = false): PreviewRequest => ({
    templateId: canCustomize ? templateId : "default",
    width: rect.w * size.w,
    height: rect.h * size.h,
    initials,
  });
  const selectedTemplate = templates?.templates.find((t) => t.id === templateId);
  const tplBust = selectedTemplate?.updatedAt || "";
  const pageBoxes = boxes.filter((b) => b.page === page);
  const showInitialsHere = initialsPages.includes(page);

  if (phase === "done" && result) {
    return (
      <SignedResult
        doc={doc}
        result={result}
        loggedIn={canCustomize}
        onAgain={() => {
          setPhase("edit");
          setResult(null);
        }}
      />
    );
  }

  return (
    <div className="sign-page">
      <div className="page-head page-head-row">
        <div style={{ minWidth: 0 }}>
          <h1 className="h1 ellipsis">{doc?.title || publicId}</h1>
          <p className="lead">
            {numPages} trang · Kéo ô để di chuyển, kéo góc để đổi cỡ. Bấm vào trang để thêm ô chữ ký.
          </p>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {appOutdated && (
        <div className="notice notice-warn" role="alert">
          <div>
            <strong>App PDFSign trên máy bạn đã cũ.</strong> Bản này chưa hỗ trợ mẫu chữ ký, nhiều ô ký hoặc ký nháy. Tải
            và cài bản mới (mất vài giây), rồi bấm Ký lại.
          </div>
          <a className="btn btn-primary btn-sm" href={WINDOWS_INSTALLER_URL}>
            Tải PDFSign mới
          </a>
        </div>
      )}

      <div className="sign-layout">
        <div className="sign-thumbs" aria-label="Các trang">
          {Array.from({ length: numPages }, (_, i) => {
            const p = i + 1;
            const n = boxes.filter((b) => b.page === p).length;
            return (
              <button
                key={p}
                type="button"
                className={`sign-thumb ${page === p ? "active" : ""}`}
                onClick={() => setPage(p)}
                aria-label={`Trang ${p}`}
                aria-pressed={page === p}
              >
                <canvas
                  ref={(el) => {
                    thumbsRef.current[i] = el;
                  }}
                />
                <span className="sign-thumb-num">{p}</span>
                {n > 0 && <span className="sign-thumb-badge">{n}</span>}
                {n === 0 && initialsPages.includes(p) && <span className="sign-thumb-badge soft">nháy</span>}
              </button>
            );
          })}
        </div>

        <div className="sign-viewer">
          <div className="sign-toolbar">
            <div className="seg">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Trang trước">
                ‹
              </button>
              <span className="seg-label">
                {page} / {numPages}
              </span>
              <button type="button" disabled={page >= numPages} onClick={() => setPage(page + 1)} aria-label="Trang sau">
                ›
              </button>
            </div>
            <div className="seg">
              <button type="button" onClick={() => setZoom(clamp(+(scale - 0.15).toFixed(2), 0.3, 3))} aria-label="Thu nhỏ">
                −
              </button>
              <span className="seg-label">{Math.round(scale * 100)}%</span>
              <button type="button" onClick={() => setZoom(clamp(+(scale + 0.15).toFixed(2), 0.3, 3))} aria-label="Phóng to">
                +
              </button>
              <button type="button" className={zoom === "fit" ? "active" : ""} onClick={() => setZoom("fit")}>
                Vừa trang
              </button>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={phase !== "edit"} onClick={() => addBox()}>
              + Ô chữ ký trên trang này
            </button>
          </div>

          <div className="viewer-canvas-wrap sign-canvas-wrap" ref={wrapRef}>
            {loadingPdf ? (
              <div className="skeleton" style={{ width: 420, height: 560 }} />
            ) : (
              <div
                className={`page-stage ${phase !== "edit" ? "locked" : ""}`}
                ref={stageRef}
                onPointerDown={onStageDown}
                style={{ width: size.w * scale, height: size.h * scale }}
              >
                <canvas ref={canvasRef} />
                {pageBoxes.map((b) => (
                  <BoxView
                    key={b.id}
                    rect={b.rect}
                    label={`Chữ ký ${boxes.indexOf(b) + 1}`}
                    selected={selection?.kind === "sig" && selection.id === b.id}
                    editable={phase === "edit"}
                    preview={<StampPreview req={previewFor(b.rect)} cacheBust={tplBust} className="box-stamp" scale={Math.max(1.5, scale * 2)} />}
                    onSelect={() => setSelection({ kind: "sig", id: b.id })}
                    onDrag={(ev, handle) => startDrag(ev, b.rect, (r) => updateBox(b.id, r), handle)}
                    onRemove={() => removeBox(b.id)}
                  />
                ))}
                {showInitialsHere && (
                  <BoxView
                    rect={initialsRect}
                    label="Ký nháy (mọi trang)"
                    variant="initials"
                    selected={selection?.kind === "initials"}
                    editable={phase === "edit"}
                    preview={<StampPreview req={previewFor(initialsRect, true)} cacheBust={tplBust} className="box-stamp" scale={Math.max(1.5, scale * 2)} />}
                    onSelect={() => setSelection({ kind: "initials" })}
                    onDrag={(ev, handle) => startDrag(ev, initialsRect, setInitialsRect, handle)}
                  />
                )}
              </div>
            )}
          </div>
        </div>

        <aside className="card card-pad sign-panel">
          <section>
            <div className="panel-title">
              <h2 className="h3">Mẫu chữ ký</h2>
              {canCustomize && (
                <Link className="linkish tiny" to="/templates">
                  Quản lý mẫu
                </Link>
              )}
            </div>
            {canCustomize ? (
              <select
                className="input"
                value={templateId}
                disabled={phase !== "edit"}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                {templates!.templates.length > 0 && (
                  <optgroup label="Mẫu của bạn">
                    {templates!.templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.isDefault ? " (mặc định)" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Mẫu có sẵn">
                  {templates!.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            ) : (
              <p className="tiny" style={{ margin: 0 }}>
                Đang dùng mẫu mặc định. <Link to="/register">Đăng ký</Link> để tạo mẫu riêng, chèn con dấu và chữ ký tay.
              </p>
            )}
            <div className="panel-preview">
              <StampPreview
                req={{ templateId: canCustomize ? templateId : "default", width: 220, height: 66 }}
                cacheBust={tplBust}
                className="panel-preview-img"
              />
            </div>
          </section>

          <section>
            <div className="panel-title">
              <h2 className="h3">Ô chữ ký ({boxes.length})</h2>
            </div>
            <ul className="box-list">
              {boxes.map((b, i) => (
                <li
                  key={b.id}
                  className={selection?.kind === "sig" && selection.id === b.id ? "active" : ""}
                  onClick={() => {
                    setPage(b.page);
                    setSelection({ kind: "sig", id: b.id });
                  }}
                >
                  <span>
                    Chữ ký {i + 1} <span className="tiny">· trang {b.page}</span>
                  </span>
                  {phase === "edit" && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`Xóa chữ ký ${i + 1}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeBox(b.id);
                      }}
                    >
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!boxes.length && <p className="tiny">Bấm vào trang để đặt ô chữ ký.</p>}
            <p className="tiny" style={{ marginBottom: 0 }}>Mỗi ô là một chữ ký số riêng (ký PIN một lần).</p>
          </section>

          <section>
            <label className="check strong">
              <input
                type="checkbox"
                checked={initialsOn}
                disabled={phase !== "edit" || numPages < 2}
                onChange={(e) => setInitialsOn(e.target.checked)}
              />
              Ký nháy các trang còn lại
            </label>
            {numPages < 2 && <p className="tiny">Tài liệu chỉ có 1 trang.</p>}
            {initialsOn && (
              <>
                <div className="seg seg-wrap" style={{ marginTop: 8 }}>
                  {INITIAL_SPOTS.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      className={JSON.stringify(s.rect) === JSON.stringify(initialsRect) ? "active" : ""}
                      onClick={() => setInitialsRect(s.rect)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <p className="tiny">
                  {initialsPages.length} trang · Ô ký nháy là một phần của chữ ký chính, không tạo thêm chữ ký.
                </p>
              </>
            )}
          </section>
        </aside>
      </div>

      {phase === "waiting" && guide && <AppGuide mode={guide} onLaunch={launchApp} onClose={() => setGuide(null)} />}

      <div className="sign-sticky-bar" role="region" aria-label="Ký">
        {phase === "waiting" ? (
          <>
            <div className="sign-wait">
              <span className="spinner" aria-hidden="true" />
              <div>
                <strong>{appOpened ? "Đang ký trên app PDFSign" : launched ? "Đang mở app PDFSign…" : "Cài app PDFSign để ký"}</strong>
                <div className="tiny" style={{ color: "#cbd5e1" }}>
                  {appOpened
                    ? "Nhập mã PIN token trong cửa sổ PDFSign. Trang này tự cập nhật khi ký xong."
                    : launched
                      ? "Trình duyệt hỏi “Mở PDFSign?” thì chọn Mở."
                      : "Làm theo 3 bước trong khung hướng dẫn. Phiên ký vẫn giữ nguyên."}
                </div>
              </div>
            </div>
            {!appOpened && (showAppHint || guide === null) && (
              <button type="button" className="btn btn-ghost" onClick={() => setGuide(showAppHint ? "stuck" : "first")}>
                Chưa có app? Xem cách cài
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={cancelWaiting}>
              Hủy
            </button>
          </>
        ) : (
          <>
            <div className="sign-summary">
              {boxes.length} chữ ký
              {initialsPages.length > 0 && ` · ký nháy ${initialsPages.length} trang`}
            </div>
            <button className="btn btn-primary btn-lg" disabled={busy || !doc || !boxes.length} onClick={() => void sign()}>
              {busy ? "Đang chuẩn bị…" : "Ký"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function BoxView({
  rect,
  label,
  selected,
  editable,
  preview,
  variant,
  onSelect,
  onDrag,
  onRemove,
}: {
  rect: Rect;
  label: string;
  selected: boolean;
  editable: boolean;
  preview: React.ReactNode;
  variant?: "initials";
  onSelect: () => void;
  onDrag: (ev: React.PointerEvent, handle?: string) => void;
  onRemove?: () => void;
}) {
  return (
    <div
      className={`sig-box2 ${selected ? "selected" : ""} ${variant || ""}`}
      style={{
        left: `${rect.x * 100}%`,
        top: `${(1 - rect.y - rect.h) * 100}%`,
        width: `${rect.w * 100}%`,
        height: `${rect.h * 100}%`,
      }}
      onPointerDown={(e) => {
        onSelect();
        onDrag(e);
      }}
    >
      {preview}
      <span className="sig-box2-tag">{label}</span>
      {editable && selected && (
        <>
          {["nw", "ne", "sw", "se"].map((h) => (
            <span
              key={h}
              className={`handle handle-${h}`}
              onPointerDown={(e) => {
                onSelect();
                onDrag(e, h);
              }}
            />
          ))}
          {onRemove && (
            <button
              type="button"
              className="sig-box2-del"
              aria-label="Xóa ô"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onRemove}
            >
              ×
            </button>
          )}
        </>
      )}
    </div>
  );
}

function SignedResult({
  doc,
  result,
  loggedIn,
  onAgain,
}: {
  doc: Doc | null;
  result: JobStatus;
  loggedIn: boolean;
  onAgain: () => void;
}) {
  const who = result.signer?.org || result.signer?.cn;
  return (
    <div className="result-wrap">
      <div className="card card-pad result-card">
        <div className="result-tick" aria-hidden="true">
          ✓
        </div>
        <h1 className="h2">Đã ký xong</h1>
        <p className="lead ellipsis">{doc?.title}</p>
        <dl className="result-meta">
          {who && (
            <>
              <dt>Người ký</dt>
              <dd>{who}</dd>
            </>
          )}
          {result.signer?.issuer && (
            <>
              <dt>Chứng thư</dt>
              <dd>{result.signer.issuer}</dd>
            </>
          )}
          <dt>Chữ ký</dt>
          <dd>
            {result.signatureCount ?? 1} chữ ký
            {result.initialsCount ? ` · ký nháy ${result.initialsCount} trang` : ""}
          </dd>
          {result.retentionLabel && (
            <>
              <dt>Lưu trữ</dt>
              <dd>{result.retentionLabel}</dd>
            </>
          )}
        </dl>
        <div className="toolbar result-actions">
          <a className="btn btn-primary btn-lg" href={result.signedDownloadUrl || "#"}>
            Tải PDF đã ký
          </a>
          <Link className="btn btn-ghost btn-lg" to={loggedIn ? "/documents" : "/"}>
            Ký tài liệu khác
          </Link>
          <button type="button" className="btn btn-ghost btn-lg" onClick={onAgain}>
            Ký thêm lần nữa
          </button>
        </div>
      </div>
    </div>
  );
}
