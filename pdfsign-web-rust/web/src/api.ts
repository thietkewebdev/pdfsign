const FP_KEY = "pdfsign_fp";

export function deviceFingerprint(): string {
  try {
    let fp = localStorage.getItem(FP_KEY);
    if (!fp) {
      fp =
        (typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `fp_${Date.now()}_${Math.random().toString(16).slice(2)}`) +
        `|${navigator.userAgent.slice(0, 80)}`;
      localStorage.setItem(FP_KEY, fp);
    }
    return fp;
  } catch {
    return `anon_${Date.now()}`;
  }
}

export class ApiError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function fallbackError(status: number): string {
  if (status === 401) return "Chưa đăng nhập hoặc phiên đã hết";
  if (status === 403) return "Không có quyền";
  if (status === 404) return "Không tìm thấy";
  if (status === 413) return "File quá lớn";
  if (status === 429) return "Quá nhiều yêu cầu, thử lại sau";
  if (status >= 500) return "Lỗi máy chủ, thử lại sau";
  return `Lỗi (${status})`;
}

export async function api<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (!headers.has("X-Pdfsign-Fingerprint")) {
    headers.set("X-Pdfsign-Fingerprint", deviceFingerprint());
  }
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers,
    credentials: "include",
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Non-JSON body (e.g. proxy HTML error page): don't show raw markup to users.
    data = res.ok ? { error: text } : null;
  }
  if (!res.ok) {
    const err = (data as { error?: string; errorCode?: string }) || {};
    throw new ApiError(err.error || fallbackError(res.status), res.status, err.errorCode);
  }
  return data as T;
}

export type User = {
  id: string;
  email: string;
  name?: string | null;
  plan?: string;
  role?: string;
  /** False until the emailed link is opened (needed before sending documents for signing). */
  emailVerified?: boolean;
  quota?: {
    canSign?: boolean;
    upgradeRequired?: boolean;
    trialRemaining?: number;
    remaining?: number | null;
  };
};
export type Doc = {
  id: string;
  publicId: string;
  title?: string | null;
  version: number;
  createdAt?: string;
  fileUrl?: string;
  status?: string;
  statusLabel?: string;
  expiresAt?: string | null;
  retentionHours?: number;
  retentionLabel?: string;
  remainingSeconds?: number | null;
};

/** Fallback when API has no statusLabel yet. */
export function documentStatusLabel(status?: string, version?: number): string {
  const s = (status || "ACTIVE").toUpperCase();
  if (s === "EXPIRED" || s === "PURGED") return "Đã xóa";
  if (s === "SIGNED" || (s === "ACTIVE" && (version || 1) > 1)) return "Đã ký";
  if (s === "ACTIVE") return "Chờ ký";
  return "Chờ ký";
}

export function formatRemaining(secs?: number | null): string {
  if (secs == null) return "";
  if (secs <= 0) return "Sắp xóa";
  const h = Math.floor(secs / 3600);
  const d = Math.floor(h / 24);
  if (d >= 1) return `còn ${d} ngày ${h % 24} giờ`;
  if (h >= 1) return `còn ${h} giờ`;
  const m = Math.max(1, Math.floor(secs / 60));
  return `còn ${m} phút`;
}

const MAX_PDF_BYTES = 50 * 1024 * 1024;

/** Upload a PDF with progress (fetch has no upload progress). Same errors as `api()`. */
export function uploadPdf(
  file: File,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ publicId: string; documentId: string; title: string }> {
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
    return Promise.reject(new ApiError("Chỉ nhận file PDF", 400));
  }
  if (file.size > MAX_PDF_BYTES) {
    return Promise.reject(new ApiError("PDF quá lớn (tối đa 50MB)", 413));
  }
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("title", file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/v1/documents");
    xhr.withCredentials = true;
    xhr.setRequestHeader("X-Pdfsign-Fingerprint", deviceFingerprint());
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError("Mất kết nối khi tải lên", 0));
    xhr.onabort = () => reject(new ApiError("Đã hủy tải lên", 0, "ABORTED"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.onload = () => {
      let data: { error?: string; errorCode?: string } | null = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as never);
      else reject(new ApiError(data?.error || fallbackError(xhr.status), xhr.status, data?.errorCode));
    };
    xhr.send(fd);
  });
}
