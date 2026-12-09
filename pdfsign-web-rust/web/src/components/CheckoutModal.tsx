import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { HOME_FACTS } from "../homeContent";
import { BillingPeriod, formatVnd, Plan } from "../plans";
import { BankLogo, bankIdFromCode, bankName, BankStrip } from "./BankLogos";
import Icon from "./Icon";
import "../checkout.css";

export type Order = {
  id: string;
  code: string;
  plan: string;
  planName: string;
  planPeriod: BillingPeriod;
  months: number;
  amountVnd: number;
  status: "pending" | "paid" | "expired" | "cancelled";
  expiresAt: string;
  paidAt?: string | null;
  planExpiresAt?: string | null;
  qrUrl: string;
  bank: { code?: string | null; account?: string | null; accountName?: string | null };
};

function left(ms: number): string {
  if (ms <= 0) return "00:00";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

function vnDate(iso?: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function CopyRow({ label, value, display, strong }: { label: string; value: string; display?: string; strong?: boolean }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setDone(true);
    window.setTimeout(() => setDone(false), 1600);
  }
  return (
    <div className={`co-row ${strong ? "co-row-key" : ""}`}>
      <span className="co-label">{label}</span>
      <span className="co-value">{display ?? value}</span>
      <button type="button" className="co-copy" onClick={copy} aria-label={`Sao chép ${label.toLowerCase()}`}>
        <Icon name={done ? "check" : "copy"} size={15} />
        <span>{done ? "Đã chép" : "Chép"}</span>
      </button>
    </div>
  );
}

export default function CheckoutModal({
  plan,
  period,
  onClose,
  onPaid,
}: {
  plan: Plan;
  period: BillingPeriod;
  onClose: () => void;
  onPaid?: (order: Order) => void;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const paidOnce = useRef(false);
  const dialog = useRef<HTMLDivElement>(null);

  const start = useCallback(() => {
    setError("");
    setOrder(null);
    api<{ order: Order }>("/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: plan.id, planPeriod: period }),
    })
      .then((r) => setOrder(r.order))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Không tạo được mã thanh toán"));
  }, [plan.id, period]);

  useEffect(start, [start]);

  // Poll the order while waiting for the bank transfer to land.
  useEffect(() => {
    if (!order || order.status !== "pending") return;
    const t = window.setInterval(() => {
      if (document.hidden) return;
      api<{ order: Order }>(`/billing/orders/${order.id}`)
        .then((r) => {
          if (r.order.status !== order.status) setOrder(r.order);
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(t);
  }, [order]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (order?.status === "paid" && !paidOnce.current) {
      paidOnce.current = true;
      onPaid?.(order);
    }
  }, [order, onPaid]);

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const periodText = period === "yearly" ? "12 tháng" : "1 tháng";
  const remaining = order ? new Date(order.expiresAt).getTime() - now : 0;
  const expired = order?.status === "expired" || (order?.status === "pending" && remaining <= 0);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="co-modal" role="dialog" aria-modal="true" aria-labelledby="co-title" tabIndex={-1} ref={dialog}>
        <button type="button" className="co-close" onClick={onClose} aria-label="Đóng">
          ×
        </button>

        {order?.status === "paid" ? (
          <div className="co-done">
            <div className="co-done-mark" aria-hidden>
              <Icon name="check" size={34} />
            </div>
            <h2 id="co-title">Đã nhận tiền, gói {order.planName} đã bật</h2>
            <p>
              Tài khoản của bạn dùng gói {order.planName}
              {order.planExpiresAt ? ` đến hết ngày ${vnDate(order.planExpiresAt)}` : ""}. Biên nhận đã gửi qua email.
            </p>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              Tiếp tục ký
            </button>
          </div>
        ) : (
          <>
            <header className="co-head">
              <p className="co-kicker">Nâng cấp tài khoản</p>
              <h2 id="co-title">
                Gói {plan.name}, {periodText}
              </h2>
            </header>

            {error && (
              <div className="co-error">
                <p>{error}</p>
                <div className="co-error-actions">
                  <button type="button" className="btn btn-primary" onClick={start}>
                    Thử lại
                  </button>
                  <a className="btn btn-ghost" href={HOME_FACTS.zaloUrl || "https://zalo.me/0984056777"} target="_blank" rel="noreferrer">
                    Nhắn Zalo hỗ trợ
                  </a>
                </div>
              </div>
            )}

            {!error && !order && <div className="co-loading">Đang tạo mã thanh toán…</div>}

            {order && (
              <div className={`co-body ${expired ? "is-expired" : ""}`}>
                <div className="co-qr">
                  <div className="co-qr-frame">
                    <img src={order.qrUrl} alt={`Mã VietQR chuyển ${formatVnd(order.amountVnd)} với nội dung ${order.code}`} width={260} height={260} />
                    {expired && (
                      <div className="co-qr-over">
                        <p>Mã đã hết hạn</p>
                        <button type="button" className="btn btn-primary" onClick={start}>
                          Tạo mã mới
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="co-qr-hint">Mở app ngân hàng, chọn quét QR. Số tiền và nội dung đã điền sẵn.</p>
                  <BankStrip ids={["vcb", "bidv", "ctg", "agribank", "tcb", "acb", "vpb", "tpb"]} height={14} className="co-banks" />
                  <a className="co-qr-save" href={`${order.qrUrl}&download=true`} target="_blank" rel="noreferrer">
                    <Icon name="download" size={15} /> Lưu ảnh QR để mở trong app ngân hàng
                  </a>
                </div>

                <div className="co-info">
                  <div className="co-amount">
                    <span>Số tiền</span>
                    <strong>{formatVnd(order.amountVnd)}</strong>
                  </div>
                  <div className="co-rows">
                    <div className="co-row">
                      <span className="co-label">Ngân hàng</span>
                      <span className="co-value co-bank">
                        {bankIdFromCode(order.bank.code) && <BankLogo id={bankIdFromCode(order.bank.code)!} height={20} />}
                        {bankName(bankIdFromCode(order.bank.code)) ?? order.bank.code}
                      </span>
                    </div>
                    {order.bank.account && <CopyRow label="Số tài khoản" value={order.bank.account} />}
                    {order.bank.accountName && (
                      <div className="co-row">
                        <span className="co-label">Chủ tài khoản</span>
                        <span className="co-value">{order.bank.accountName}</span>
                      </div>
                    )}
                    <CopyRow label="Số tiền" value={String(order.amountVnd)} display={formatVnd(order.amountVnd)} />
                    <CopyRow label="Nội dung" value={order.code} strong />
                  </div>
                  <p className="co-note">
                    Chuyển khoản tay thì ghi đúng nội dung <b>{order.code}</b> để hệ thống tự nhận ra. Thiếu mã, cần liên hệ để kích hoạt.
                  </p>
                  <div className="co-wait" aria-live="polite">
                    {expired ? (
                      <span>Mã này đã hết hạn. Nếu bạn đã chuyển, gói vẫn được bật khi tiền về.</span>
                    ) : (
                      <>
                        <span className="co-pulse" aria-hidden />
                        <span>
                          Đang chờ tiền về, trang tự cập nhật. Mã còn hiệu lực <b>{left(remaining)}</b>
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
