// Signature templates ("Mẫu chữ ký"): types, API and exact previews.
//
// Previews are rendered server side with the signer's own appearance code and returned as a
// one-page PDF, which pdf.js rasterises here. What the user sees is what the token signs.

import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "./api";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

export type StampLayout = "imageLeft" | "imageTop" | "imageBackground" | "textOnly";
export type TextAlign = "left" | "center";

export type StampConfig = {
  id: string;
  name: string;
  lines: string[];
  layout: StampLayout;
  align: TextAlign;
  accentColor: string;
  textColor: string;
  showBorder: boolean;
  showCheckIcon: boolean;
  fontSize: number | null;
  dateFormat: string;
};

export type SavedTemplate = {
  id: string;
  name: string;
  config: StampConfig;
  hasSeal: boolean;
  hasSignature: boolean;
  isDefault: boolean;
  updatedAt: string;
};

export type TemplateList = {
  templates: SavedTemplate[];
  presets: StampConfig[];
  dateFormats: { value: string; example: string }[];
  canCustomize: boolean;
};

export const LAYOUTS: { value: StampLayout; label: string; hint: string }[] = [
  { value: "imageLeft", label: "Ảnh bên trái", hint: "Dấu/chữ ký tay bên trái, chữ bên phải" },
  { value: "imageTop", label: "Ảnh phía trên", hint: "Dấu/chữ ký tay ở trên, chữ ở dưới" },
  { value: "imageBackground", label: "Ảnh làm nền", hint: "Chữ đè lên dấu (kiểu đóng dấu)" },
  { value: "textOnly", label: "Chỉ chữ", hint: "Không dùng ảnh" },
];

export const PLACEHOLDERS: { token: string; label: string }[] = [
  { token: "{name}", label: "Tên tổ chức / người ký" },
  { token: "{cn}", label: "Người ký" },
  { token: "{org}", label: "Tổ chức" },
  { token: "{date}", label: "Thời gian ký" },
  { token: "{issuer}", label: "Nhà cung cấp CA" },
  { token: "{serial}", label: "Số serial" },
  { token: "{reason}", label: "Lý do" },
  { token: "{location}", label: "Nơi ký" },
];

export const listTemplates = () => api<TemplateList>("/templates");

export function saveTemplate(id: string | null, body: Partial<{ name: string; config: StampConfig; isDefault: boolean }>) {
  return api<SavedTemplate>(id ? `/templates/${id}` : "/templates", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(body),
  });
}

export const deleteTemplate = (id: string) => api(`/templates/${id}`, { method: "DELETE" });

export async function uploadTemplateImage(id: string, slot: "seal" | "signature", file: Blob): Promise<SavedTemplate> {
  const fd = new FormData();
  fd.append("file", file, slot === "seal" ? "seal.png" : "signature.png");
  return api<SavedTemplate>(`/templates/${id}/image/${slot}`, { method: "PUT", body: fd });
}

export const deleteTemplateImage = (id: string, slot: "seal" | "signature") =>
  api<SavedTemplate>(`/templates/${id}/image/${slot}`, { method: "DELETE" });

export type PreviewRequest = {
  config?: StampConfig;
  templateId?: string;
  /** Box size in PDF points. */
  width: number;
  height: number;
  initials?: boolean;
};

const cache = new Map<string, Promise<string>>();

/** PNG data URL of the stamp, rendered at `scale` px per point. Cached per request. */
export function renderPreview(req: PreviewRequest, scale = 2, cacheBust = ""): Promise<string> {
  const body = JSON.stringify({ ...req, width: Math.round(req.width), height: Math.round(req.height) });
  const key = body + scale + cacheBust;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = (async () => {
    const res = await fetch("/api/v1/templates/preview", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!res.ok) throw new Error("Không dựng được xem trước");
    const data = await res.arrayBuffer();
    const pdf = await pdfjs.getDocument({ data }).promise;
    const page = await pdf.getPage(1);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp }).promise;
    void pdf.destroy();
    return canvas.toDataURL("image/png");
  })();
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  if (cache.size > 80) cache.delete(cache.keys().next().value as string);
  return p;
}
