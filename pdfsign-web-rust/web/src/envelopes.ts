import type { PageRef, Rect } from "./components/PdfPages";

export type SignMethod = "digital" | "electronic";
export type EnvStatus = "in_progress" | "completed" | "declined" | "cancelled" | "expired";
export type SignerStatus = "waiting" | "pending" | "signed" | "declined";

/** `doc` is the file's position in the document (0 = first file). */
export type Box = { doc?: number; page: PageRef; rectPct: Rect };

export type DocType = "hop_dong" | "phu_luc" | "bao_gia" | "bb_nghiem_thu" | "bb_ban_giao" | "bb_thanh_ly" | "bb_lam_viec" | "khac";

export const DOC_TYPES: { id: DocType; label: string; prefix: string }[] = [
  { id: "hop_dong", label: "Hợp đồng", prefix: "HĐ" },
  { id: "phu_luc", label: "Phụ lục hợp đồng", prefix: "PLHĐ" },
  { id: "bao_gia", label: "Báo giá", prefix: "BG" },
  { id: "bb_nghiem_thu", label: "Biên bản nghiệm thu", prefix: "BBNT" },
  { id: "bb_ban_giao", label: "Biên bản bàn giao", prefix: "BBBG" },
  { id: "bb_thanh_ly", label: "Biên bản thanh lý", prefix: "BBTL" },
  { id: "bb_lam_viec", label: "Biên bản làm việc", prefix: "BBLV" },
  { id: "khac", label: "Văn bản khác", prefix: "VB" },
];

/** Party names offered for each document type; the first ones are the defaults, in order. */
export function partiesFor(t: DocType): { defaults: string[]; more: string[] } {
  switch (t) {
    case "bao_gia":
      return { defaults: ["Bên báo giá", "Bên mua"], more: ["Bên A", "Bên B"] };
    case "bb_ban_giao":
      return { defaults: ["Bên giao", "Bên nhận"], more: ["Bên A", "Bên B", "Bên C"] };
    case "bb_lam_viec":
    case "khac":
      return { defaults: ["Bên A", "Bên B", "Bên C", "Bên D"], more: ["Người lập", "Người làm chứng"] };
    case "bb_nghiem_thu":
    case "bb_thanh_ly":
      return { defaults: ["Bên A", "Bên B", "Bên C", "Bên D"], more: ["Bên giao", "Bên nhận"] };
    default:
      return { defaults: ["Bên A", "Bên B", "Bên C", "Bên D"], more: ["Bên mua", "Bên bán", "Bên thuê", "Bên cho thuê"] };
  }
}

/** "Bên A: Nguyễn Văn An", or just the name. */
export const withParty = (name: string, party?: string | null) => (party ? `${party}: ${name}` : name);

/** Contracts and appendices carry a value and an expiry date. */
export const isContract = (t: DocType) => t === "hop_dong" || t === "phu_luc";

export type EnvFile = {
  position: number;
  title?: string | null;
  stamped?: boolean;
  publicId?: string | null;
  version?: number | null;
  originalSha256?: string | null;
  finalSha256?: string | null;
};

export type EnvBrief = { id: string; title: string; docNumber?: string | null; docTypeLabel: string; status: EnvStatus; createdAt: string };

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
  org?: string | null;
  taxCode?: string | null;
  jobTitle?: string | null;
  party?: string | null;
  boxes: Box[];
  cert?: { cn?: string | null; org?: string | null; issuer?: string | null; serial?: string | null } | null;
};

export type Envelope = {
  id: string;
  title: string;
  message?: string | null;
  status: EnvStatus;
  currentOrder: number;
  signingMode?: "sequential" | "parallel";
  createdAt: string;
  expiresAt: string;
  completedAt?: string | null;
  document?: EnvFile | null;
  documents?: EnvFile[];
  files?: number;
  signers: Signer[];
  cc?: { id: string; name: string; email: string }[];
  signedCount: number;
  docType: DocType;
  docTypeLabel: string;
  docNumber?: string | null;
  counterparty?: string | null;
  valueVnd?: number | null;
  effectiveDate?: string | null;
  expiryDate?: string | null;
  parentId?: string | null;
  parent?: EnvBrief | null;
  related?: EnvBrief[];
  verifyCode?: string | null;
  verifyUrl?: string | null;
  /** Expiry reminders switched off for this document. */
  reminderMuted?: boolean;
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
  // Plain dates (2026-12-31) are calendar days, not instants.
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function vnd(n?: number | null): string {
  if (n == null) return "";
  return n.toLocaleString("vi-VN") + " đ";
}

/** Days from today until a plain date (negative when past). */
export function daysUntil(date?: string | null): number | null {
  if (!date) return null;
  const [y, mo, d] = date.split("-").map(Number);
  const end = Date.UTC(y, mo - 1, d);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((end - today) / 86400000);
}

export const SIGN_BASE = "/van-ban-ky";

export function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Không đọc được ảnh"));
    r.readAsDataURL(b);
  });
}
