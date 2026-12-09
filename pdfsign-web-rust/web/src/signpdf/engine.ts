/**
 * Client-only PDF engine for /sign-pdf (image signatures). Loaded with dynamic
 * import so the public page stays light and prerenders without pdf.js.
 * The PDF never leaves the browser.
 */
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { degrees, PDFDocument } from "pdf-lib";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

export type Placement = {
  id: string;
  page: number; // 0-based
  /** Fractions of the page as displayed (rotation applied), top-left origin. */
  x: number;
  y: number;
  w: number;
  h: number;
  sigId: string;
};

export type Sig = { id: string; png: Uint8Array; url: string; ratio: number };

export type LoadedPdf = {
  doc: pdfjs.PDFDocumentProxy;
  bytes: Uint8Array;
  pages: { w: number; h: number }[]; // points, rotation applied
  signed: boolean;
};

export async function loadPdf(file: File): Promise<LoadedPdf> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 5));
  if (head !== "%PDF-") throw new Error("File này không phải PDF");
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages: { w: number; h: number }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const vp = (await doc.getPage(i)).getViewport({ scale: 1 });
    pages.push({ w: vp.width, h: vp.height });
  }
  // Rough check: an existing digital signature would be invalidated by re-saving.
  const tail = new TextDecoder("latin1").decode(bytes.length > 4_000_000 ? bytes.subarray(bytes.length - 4_000_000) : bytes);
  return { doc, bytes, pages, signed: tail.includes("/ByteRange") };
}

/** Render one page; call the returned cancel() before re-rendering the same canvas. */
export function renderPage(pdf: LoadedPdf, index: number, canvas: HTMLCanvasElement, cssWidth: number) {
  let task: ReturnType<pdfjs.PDFPageProxy["render"]> | null = null;
  let cancelled = false;
  const done = (async () => {
    const page = await pdf.doc.getPage(index + 1);
    if (cancelled) return;
    const base = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale: (cssWidth / base.width) * dpr });
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    task = page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp });
    await task.promise.catch((e: unknown) => {
      if (!(e instanceof Error && e.name === "RenderingCancelledException")) throw e;
    });
  })();
  return {
    done,
    cancel() {
      cancelled = true;
      task?.cancel();
    },
  };
}

/** Stamp every placement into the PDF and return the new file. */
export async function exportSigned(pdf: LoadedPdf, sigs: Sig[], placements: Placement[]): Promise<Uint8Array> {
  const out = await PDFDocument.load(pdf.bytes, { ignoreEncryption: false });
  const embedded = new Map<string, Awaited<ReturnType<PDFDocument["embedPng"]>>>();
  for (const s of sigs) {
    if (placements.some((p) => p.sigId === s.id)) embedded.set(s.id, await out.embedPng(s.png));
  }
  const pages = out.getPages();
  for (const p of placements) {
    const img = embedded.get(p.sigId);
    if (!img) continue;
    const vp = (await pdf.doc.getPage(p.page + 1)).getViewport({ scale: 1 });
    // Map the on-screen box corners into PDF user space (handles /Rotate and CropBox offsets).
    const L = p.x * vp.width;
    const T = p.y * vp.height;
    const R = (p.x + p.w) * vp.width;
    const B = (p.y + p.h) * vp.height;
    const [blx, bly] = vp.convertToPdfPoint(L, B);
    const [brx, bry] = vp.convertToPdfPoint(R, B);
    const [tlx, tly] = vp.convertToPdfPoint(L, T);
    const width = Math.hypot(brx - blx, bry - bly);
    const height = Math.hypot(tlx - blx, tly - bly);
    const angle = (Math.atan2(bry - bly, brx - blx) * 180) / Math.PI;
    pages[p.page].drawImage(img, { x: blx, y: bly, width, height, rotate: degrees(angle) });
  }
  return out.save();
}
