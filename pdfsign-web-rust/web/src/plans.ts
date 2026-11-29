/** Pricing plans — prices include VAT. Two plans; larger customers contact sales. */

export const FREE_MONTHLY_FILES = 5;
/** @deprecated kept for older imports: Free is now FREE_MONTHLY_FILES per month. */
export const REGISTERED_TRIAL_FILES = FREE_MONTHLY_FILES;
export const GUEST_FREE_FILES = 2;
export const PRO_STORAGE = "1GB";
export const GRACE_DAYS = 30;

export type BillingPeriod = "monthly" | "yearly";

export type PlanId = "free" | "pro";

export type Plan = {
  id: PlanId;
  name: string;
  blurb: string;
  monthlyVnd: number;
  yearlyVnd: number;
  monthlyFileQuota: number | null;
  maxUsers: number | null;
  featured?: boolean;
  badge?: string;
  features: string[];
  cta: string;
};

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Miễn phí",
    blurb: "Cho người thỉnh thoảng cần ký",
    monthlyVnd: 0,
    yearlyVnd: 0,
    monthlyFileQuota: FREE_MONTHLY_FILES,
    maxUsers: 1,
    cta: "Ký thử miễn phí",
    features: [
      `${FREE_MONTHLY_FILES} file mỗi tháng`,
      `Ký thử ${GUEST_FREE_FILES} file không cần đăng ký`,
      "File tự xóa sau 2 ngày",
      "Gửi 1 văn bản cho đối tác ký mỗi tháng",
      "Xác minh chữ ký không giới hạn",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    blurb: "Ký thường xuyên, lưu file lâu dài",
    monthlyVnd: 100_000,
    yearlyVnd: 1_000_000,
    monthlyFileQuota: 100,
    maxUsers: 1,
    featured: true,
    cta: "Nâng cấp Pro",
    features: [
      "100 file mỗi tháng",
      `Lưu file lâu dài, ${PRO_STORAGE} dung lượng`,
      "Gửi hợp đồng, biên bản cho đối tác ký",
      "Logo công ty trên trang ký và trang xác minh",
      "Hóa đơn VAT, hỗ trợ qua Zalo",
    ],
  },
];

/** Shown under the plans: customers who need more get custom limits. */
export const CONTACT_PLAN = {
  title: "Cần nhiều hơn 100 file hoặc thêm dung lượng?",
  body: "Doanh nghiệp ký nhiều được cấu hình hạn mức file và dung lượng riêng, xuất hóa đơn theo hợp đồng.",
};

export const PRICING_LEAD = "Giá đã gồm VAT, có hóa đơn điện tử. Thanh toán chuyển khoản VietQR, gói bật ngay.";
export const YEARLY_BONUS = "Trả theo năm, tặng 2 tháng";

export function formatVnd(n: number): string {
  if (n === 0) return "0đ";
  return `${n.toLocaleString("vi-VN")}đ`;
}

export function priceFor(plan: Plan, period: BillingPeriod): string {
  if (plan.id === "free") return "0đ";
  return formatVnd(period === "yearly" ? plan.yearlyVnd : plan.monthlyVnd);
}

export function periodSuffix(period: BillingPeriod): string {
  return period === "yearly" ? "/ năm" : "/ tháng";
}

/** Display name, including plans retired from sale. */
export function planLabel(id?: string | null): string {
  const legacy: Record<string, string> = { personal: "Cá nhân", business: "Doanh nghiệp", unlimited: "Không giới hạn" };
  if (!id) return "Miễn phí";
  return PLANS.find((p) => p.id === id)?.name ?? legacy[id] ?? id;
}

export function formatBytes(b: number): string {
  const MB = 1024 * 1024;
  if (b < MB) return `${Math.max(0, Math.round(b / 1024))} KB`;
  if (b < 1024 * MB) return `${(b / MB).toFixed(b < 10 * MB ? 1 : 0).replace(".", ",")} MB`;
  const gb = b / (1024 * MB);
  return `${Number.isInteger(gb) ? gb : gb.toFixed(1).replace(".", ",")} GB`;
}
