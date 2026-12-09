import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useToast } from "../toast";

type Branding = { companyName?: string | null; hasLogo: boolean };

/** Company name and logo shown to signers and on the verification page. */
export default function BrandingCard({ plan }: { plan: string }) {
  const toast = useToast();
  const [b, setB] = useState<Branding | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [logoV, setLogoV] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const pro = plan !== "free";

  useEffect(() => {
    api<Branding>("/account/branding")
      .then((r) => {
        setB(r);
        setName(r.companyName || "");
      })
      .catch(() => setB({ hasLogo: false }));
  }, []);

  async function save(fields: Record<string, string | Blob>, msg: string) {
    setBusy(true);
    try {
      const fd = new FormData();
      Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
      const r = await api<Branding>("/account/branding", { method: "POST", body: fd });
      setB(r);
      setLogoV((v) => v + 1);
      toast.push(msg, "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Không lưu được", "err");
    } finally {
      setBusy(false);
    }
  }

  if (!b) return null;
  return (
    <section className="card card-pad bill-brand" aria-labelledby="bill-brand">
      <p className="bill-eyebrow" id="bill-brand">
        Văn bản ký
      </p>
      <p className="muted">Tên và logo công ty hiện trong email mời ký, trang ký và trang xác minh văn bản.</p>
      <div className="bill-brand-row">
        <input className="input" aria-label="Tên công ty" placeholder="VD: Công ty CP Giải pháp Công nghệ số Digitech" value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="btn btn-ghost" disabled={busy || name === (b.companyName || "")} onClick={() => void save({ companyName: name }, "Đã lưu tên công ty")}>
          Lưu
        </button>
      </div>
      <div className="bill-brand-logo">
        {b.hasLogo ? <img src={`/api/v1/account/branding/logo?v=${logoV}`} alt="Logo công ty" /> : <span className="bill-brand-empty">Chưa có logo</span>}
        {pro ? (
          <>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => input.current?.click()}>
              {b.hasLogo ? "Đổi logo" : "Tải logo"}
            </button>
            {b.hasLogo && (
              <button type="button" className="linkish tiny" disabled={busy} onClick={() => void save({ removeLogo: "1" }, "Đã bỏ logo")}>
                Bỏ logo
              </button>
            )}
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void save({ logo: f }, "Đã lưu logo");
                e.target.value = "";
              }}
            />
            <span className="tiny">PNG hoặc JPG, tối đa 512 KB, nên là logo ngang nền trong.</span>
          </>
        ) : (
          <span className="tiny">
            Logo công ty dành cho gói Pro. <Link to="/settings?buy=pro">Nâng cấp</Link>
          </span>
        )}
      </div>
    </section>
  );
}
