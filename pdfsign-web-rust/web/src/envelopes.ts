import type { PageRef, Rect } from "./components/PdfPages";

export type SignMethod = "digital" | "electronic";
export type EnvStatus = "in_progress" | "completed" | "declined" | "cancelled" | "expired";
export type SignerStatus = "waiting" | "pending" | "signed" | "declined";

export type Box = { page: PageRef; rectPct: Rect };

export type Signer = {
  id: string;
  order: number;
  name: string;
  email: string;
  method: SignMethod;
  status: SignerStatus;
  invitedAt?: string | null;
  viewedAt?: string | null;
  signedAt?: string | null;
  declinedAt?: string | null;
  declineReason?: string | null;
  boxes: Box[];
  cert?: { cn?: string | null; org?: string | null; issuer?: string | null; serial?: string | null } | null;
};

export type Envelope = {
  id: string;
  title: string;
  message?: string | null;
  status: EnvStatus;
  currentOrder: number;
  createdAt: string;
  expiresAt: string;
  completedAt?: string | null;
  document?: { publicId: string; title?: string | null } | null;
  signers: Signer[];
  signedCount: number;
};

/** One colour per signer, in order (boxes, chips, timeline). */
export const SIGNER_COLORS = ["#e11d48", "#2563eb", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#4d7c0f", "#b45309", "#475569"];

export const ENV_STATUS: Record<EnvStatus, { label: string; tone: string }> = {
  in_progress: { label: "Đang chờ ký", tone: "warn" },
  completed: { label: "Đã ký xong", tone: "ok" },
  declined: { label: "Bị từ chối", tone: "bad" },
  cancelled: { label: "Đã hủy", tone: "muted" },
  expired: { label: "Hết hạn", tone: "muted" },
};

export const SIGNER_STATUS: Record<SignerStatus, string> = {
  waiting: "Chờ đến lượt",
  pending: "Đang chờ ký",
  signed: "Đã ký",
  declined: "Từ chối",
};

export const METHOD_LABEL: Record<SignMethod, string> = {
  digital: "Ký số USB Token",
  electronic: "Ký điện tử (OTP email)",
};

export function vnDateTime(iso?: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" });
}

export function vnDate(iso?: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Không đọc được ảnh"));
    r.readAsDataURL(b);
  });
}
