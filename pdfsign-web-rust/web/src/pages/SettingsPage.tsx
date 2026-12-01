import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type User } from "../api";
import { checkoutEnabled, useCheckoutEnabled } from "../checkout";
import BrandingCard from "../components/BrandingCard";
import SecurityCard from "../components/SecurityCard";
import ApiCard from "../components/ApiCard";
import ContactPlanModal from "../components/ContactPlanModal";
import { BillingPeriod, CONTACT_PLAN, formatBytes, formatVnd, periodSuffix, Plan, planLabel, PLANS, priceFor, YEARLY_BONUS } from "../plans";
import { HOME_FACTS } from "../homeContent";
import "../billing.css";

const CheckoutModal = lazy(() => import("../components/CheckoutModal"));

const planName = planLabel;

type Quota = NonNullable<User["quota"]> & {
  plan?: string;
  remaining?: number | null;
  trialRemaining?: number;
  monthlyFileQuota?: number | null;
  quotaUsed?: number;
  planExpiresAt?: string | null;
  keepsFiles?: boolean;
  storageUsedBytes?: number;
  storageLimitBytes?: number | null;
  filesDeleteAfter?: string | null;
};

type Payment = {
  id: string;
  amountVnd: number;
  planName: string;
  months: number;
  method: string;
  reference?: string | null;
  paidAt: string;
};

const METHOD: Record<string, string> = {
  sepay: "Chuyển khoản VietQR",
  bank_transfer: "Chuyển khoản",
  cash: "Tiền mặt",
  other: "Khác",
};

function vnDate(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";
}

function quotaLine(q: Quota | undefined): string {
  if (!q) return "—";
  const used = q.quotaUsed ?? 0;
  const limit = q.monthlyFileQuota;
  if (limit != null) return `Đã ký ${used}/${limit} file tháng này`;
  return q.remaining == null ? "—" : `Còn ${q.remaining} file`;
}

function daysLeft(iso?: string | null): number | null {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

export default function SettingsPage({ user, onUser }: { user: User; onUser?: (u: User) => void }) {
  const [quota, setQuota] = useState<Quota | undefined>(user.quota);
  const [payments, setPayments] = useState<Payment[] | null>(null);
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const [buy, setBuy] = useState<Plan | null>(null);
  const [contact, setContact] = useState<Plan | null>(null);
  const [sp, setSp] = useSearchParams();
  const checkoutOn = useCheckoutEnabled();

  const load = useCallback(() => {
    api<Quota>("/billing/quota")
      .then(setQuota)
      .catch(() => setQuota(user.quota));
    api<{ payments: Payment[] }>("/billing/payments")
      .then((r) => setPayments(r.payments))
      .catch(() => setPayments([]));
  }, [user.quota]);

  useEffect(load, [load]);

  const choose = useCallback(
    async (p: Plan, per: BillingPeriod) => {
      setPeriod(per);
      const on = checkoutOn ?? (await checkoutEnabled());
      if (on) setBuy(p);
      else setContact(p);
    },
    [checkoutOn],
  );

  // Arriving from the pricing table (/settings?buy=personal&period=yearly).
  useEffect(() => {
    const id = sp.get("buy");
    if (!id) return;
    const p = PLANS.find((x) => x.id === id && x.id !== "free");
    const per: BillingPeriod = sp.get("period") === "yearly" ? "yearly" : "monthly";
    sp.delete("buy");
    sp.delete("period");
    setSp(sp, { replace: true });
    if (p) void choose(p, per);
  }, [sp, setSp, choose]);

  const plan = quota?.plan || user.plan || "free";
  const left = daysLeft(quota?.planExpiresAt);
  const paid = PLANS.filter((p) => p.id !== "free");

  function onPaid() {
    load();
    api<User>("/auth/me")
      .then((u) => onUser?.(u))
      .catch(() => {});
  }

  return (
    <div className="bill">
      <div className="page-head">
        <h1 className="h1">Cài đặt</h1>
      </div>

      <div className="bill-grid">
        <section className="card card-pad bill-current" aria-labelledby="bill-plan">
          <p className="bill-eyebrow" id="bill-plan">
            Gói đang dùng
          </p>
          <div className="bill-plan-name">{planName(plan)}</div>
          <p className="bill-plan-meta">
            {plan === "free"
              ? "Nâng cấp Pro để ký 100 file mỗi tháng và lưu file lâu dài."
              : quota?.planExpiresAt
                ? `Hết hạn ngày ${vnDate(quota.planExpiresAt)}${left != null && left >= 0 ? `, còn ${left} ngày` : ""}`
                : "Không giới hạn thời gian"}
          </p>
          {left != null && left >= 0 && left <= 7 && (
            <p className="bill-warn">Gói sắp hết hạn. Gia hạn bên dưới, thời gian mới cộng nối tiếp ngày hết hạn hiện tại.</p>
          )}
          {quota?.filesDeleteAfter && (
            <p className="bill-warn">
              Gói Pro đã hết hạn. File đã lưu sẽ bị xóa ngày <b>{vnDate(quota.filesDeleteAfter)}</b>. Gia hạn để giữ toàn bộ file, hoặc tải về
              những file cần giữ.
            </p>
          )}
          <div className="bill-usage">
            <span>File ký</span>
            <strong>{quotaLine(quota)}</strong>
          </div>
          {quota?.monthlyFileQuota ? (
            <div className="bill-meter" aria-hidden>
              <span style={{ width: `${Math.min(100, ((quota.quotaUsed ?? 0) / quota.monthlyFileQuota) * 100)}%` }} />
            </div>
          ) : null}
          {quota?.storageLimitBytes ? (
            <>
              <div className="bill-usage">
                <span>Lưu trữ</span>
                <strong>
                  {formatBytes(quota.storageUsedBytes ?? 0)} / {formatBytes(quota.storageLimitBytes)}
                </strong>
              </div>
              <div className={`bill-meter ${(quota.storageUsedBytes ?? 0) / quota.storageLimitBytes > 0.9 ? "is-full" : ""}`} aria-hidden>
                <span style={{ width: `${Math.min(100, ((quota.storageUsedBytes ?? 0) / quota.storageLimitBytes) * 100)}%` }} />
              </div>
            </>
          ) : (
            <p className="bill-note">File tự xóa sau 2 ngày. Gói Pro lưu file lâu dài.</p>
          )}
        </section>

        <section className="card card-pad bill-profile" aria-labelledby="bill-profile">
          <p className="bill-eyebrow" id="bill-profile">
            Tài khoản
          </p>
          <dl>
            <div>
              <dt>Email</dt>
              <dd>{user.email}</dd>
            </div>
            <div>
              <dt>Tên</dt>
              <dd>{user.name || <span className="muted">Chưa đặt</span>}</dd>
            </div>
          </dl>
        </section>
        <SecurityCard user={user} onUser={onUser} />
        <BrandingCard plan={plan} />
        <ApiCard />
      </div>

      <section className="bill-plans" aria-labelledby="bill-upgrade">
        <div className="bill-plans-head">
          <div>
            <h2 className="h3" id="bill-upgrade">
              {plan === "free" ? "Nâng cấp gói" : "Gia hạn hoặc đổi gói"}
            </h2>
            <p className="muted bill-plans-sub">
              {checkoutOn === false
                ? "Liên hệ để được kích hoạt gói."
                : "Thanh toán bằng chuyển khoản VietQR, gói bật tự động sau vài giây khi tiền về. Giá đã gồm VAT."}
            </p>
          </div>
          <div className="billing-toggle" role="group" aria-label="Chu kỳ thanh toán">
            <button type="button" className={period === "monthly" ? "active" : ""} onClick={() => setPeriod("monthly")}>
              Theo tháng
            </button>
            <button type="button" className={period === "yearly" ? "active" : ""} onClick={() => setPeriod("yearly")}>
              Theo năm
            </button>
          </div>
        </div>
        {period === "yearly" && <p className="bill-bonus">{YEARLY_BONUS}</p>}
        <div className="bill-plan-list">
          {paid.map((p) => {
            const current = p.id === plan;
            return (
              <article key={p.id} className={`bill-option ${current ? "is-current" : ""}`}>
                <div className="bill-option-top">
                  <h3>{p.name}</h3>
                  {current && <span className="bill-tag">Đang dùng</span>}
                </div>
                <p className="bill-option-blurb">{p.blurb}</p>
                <div className="bill-option-price">
                  {priceFor(p, period)}
                  <span>{periodSuffix(period)}</span>
                </div>
                <ul>
                  {p.features.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                <button type="button" className="btn btn-primary" onClick={() => choose(p, period)}>
                  {checkoutOn === false ? "Liên hệ nâng cấp" : current ? "Gia hạn" : `Nâng cấp ${p.name}`}
                </button>
              </article>
            );
          })}
          <article className="bill-option bill-option-contact">
            <div className="bill-option-top">
              <h3>Doanh nghiệp</h3>
            </div>
            <p className="bill-option-blurb">{CONTACT_PLAN.title}</p>
            <div className="bill-option-price">Liên hệ</div>
            <p className="bill-contact-body">{CONTACT_PLAN.body}</p>
            <a className="btn btn-ghost" href={HOME_FACTS.zaloUrl || "https://zalo.me/0984056777"} target="_blank" rel="noreferrer">
              Nhắn Zalo {HOME_FACTS.hotline || "0984.056.777"}
            </a>
          </article>
        </div>
      </section>

      <section className="card bill-history" aria-labelledby="bill-history">
        <h2 className="h3" id="bill-history">
          Lịch sử thanh toán
        </h2>
        {payments === null ? (
          <p className="muted">Đang tải…</p>
        ) : payments.length === 0 ? (
          <p className="muted">Chưa có thanh toán nào.</p>
        ) : (
          <div className="table-wrap">
            <table className="bill-table">
              <thead>
                <tr>
                  <th>Ngày</th>
                  <th>Gói</th>
                  <th>Hình thức</th>
                  <th className="num">Số tiền</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td>{vnDate(p.paidAt)}</td>
                    <td>
                      {p.planName}, {p.months} tháng
                    </td>
                    <td>{METHOD[p.method] ?? p.method}</td>
                    <td className="num">{formatVnd(p.amountVnd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {buy && (
        <Suspense fallback={null}>
          <CheckoutModal plan={buy} period={period} onClose={() => setBuy(null)} onPaid={onPaid} />
        </Suspense>
      )}
      <ContactPlanModal open={!!contact} plan={contact} periodLabel={period === "yearly" ? "năm" : "tháng"} onClose={() => setContact(null)} />
    </div>
  );
}
