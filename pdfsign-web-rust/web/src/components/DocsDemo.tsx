import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "./Icon";

/**
 * Home page: "Văn bản ký" walkthrough. Four steps of one contract going from
 * upload to fully signed, played automatically while the section is on screen
 * (paused on hover/focus, never with reduced motion) and clickable.
 */
const STEPS = [
  {
    title: "Tải file lên, số và mã QR có sẵn",
    body: "Hợp đồng, phụ lục, báo giá, biên bản nghiệm thu… của chính công ty bạn. PDFSign tự đánh số HĐ-2026-0001 và in mã QR xác minh lên từng trang.",
  },
  {
    title: "Đối tác không có token: ký bằng mã OTP",
    body: "Mở email trên điện thoại, nhập mã 6 số, vẽ chữ ký là xong. Không cài phần mềm, không cần tài khoản.",
  },
  {
    title: "Ký số USB Token, đúng MST công ty",
    body: "Người ký thay mặt công ty phải dùng đúng token có mã số thuế đã khai. Cắm nhầm token của công ty khác là bị chặn ngay.",
  },
  {
    title: "Xong: mọi bên nhận bản đã ký",
    body: "Các bên và người nhận bản sao nhận file kèm chứng từ ký. Ai cầm bản in chỉ cần quét QR là biết văn bản thật hay đã bị sửa.",
  },
];

const EXTRAS = [
  { icon: "file", text: "Một văn bản nhiều file, ký một lần" },
  { icon: "copy", text: "Bộ hồ sơ: hợp đồng, phụ lục, biên bản" },
  { icon: "clock", text: "Nhắc trước khi hợp đồng hết hạn" },
  { icon: "download", text: "Sổ văn bản, xuất Excel" },
  { icon: "shield", text: "Dấu thời gian trên mọi chữ ký" },
];

const STEP_MS = 4600;

export default function DocsDemo({ loggedIn, variant = "home" }: { loggedIn: boolean; variant?: "home" | "page" }) {
  const home = variant === "home";
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const el = root.current;
    if (!el || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const playing = visible && !paused && !reduced;
  useEffect(() => {
    if (!playing) return;
    const t = window.setTimeout(() => setStep((s) => (s + 1) % STEPS.length), STEP_MS);
    return () => window.clearTimeout(t);
  }, [playing, step]);

  const start = loggedIn ? "/van-ban-ky/moi" : `/register?next=${encodeURIComponent("/van-ban-ky/moi")}`;

  return (
    <section className={`lp-section lp-docs ${home ? "" : "is-page"}`} id={home ? "van-ban-ky" : "demo"} ref={root}>
      <div className="home-wrap">
        {home && (
        <div className="lp-docs-head">
          <p className="lp-docs-new">Văn bản ký</p>
          <h2 className="lp-h2">Gửi hợp đồng cho đối tác ký, không cần gặp mặt</h2>
          <p className="lp-sub">
            Hợp đồng và biên bản hai bên ký trọn trên mạng: PDFSign mời từng bên qua email theo thứ tự, người có USB Token ký số, người không có ký
            điện tử bằng mã OTP.
          </p>
        </div>
        )}

        <div className="dd" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
          <ol className="dd-steps">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <button type="button" className={i === step ? "on" : i < step ? "done" : ""} aria-pressed={i === step} onClick={() => setStep(i)}>
                  <span className="dd-n">{i < step ? <Icon name="check" size={13} /> : i + 1}</span>
                  <span className="dd-txt">
                    <b>{s.title}</b>
                    <span>{s.body}</span>
                  </span>
                  {i === step && playing && <span className="dd-bar" key={`bar-${step}`} style={{ animationDuration: `${STEP_MS}ms` }} />}
                </button>
              </li>
            ))}
          </ol>

          <div className={`dd-stage s${step}`} aria-hidden="true">
            <Paper step={step} />
            {step === 0 && <SentToast key="t0" />}
            {step === 1 && <Phone key="p1" />}
            {step === 2 && <PinDialog key="d2" />}
            {step === 3 && <Done key="v3" />}
          </div>
        </div>

        {home && (
          <>
        <ul className="dd-extras">
          {EXTRAS.map((e) => (
            <li key={e.text}>
              <Icon name={e.icon} size={16} /> {e.text}
            </li>
          ))}
        </ul>
        <div className="dd-cta">
          <Link className="btn btn-primary btn-lg" to={start}>
            <Icon name="send" size={18} /> Gửi văn bản ký miễn phí
          </Link>
          <Link className="btn btn-ghost btn-lg" to="/ky-hop-dong-online">
            Tìm hiểu thêm
          </Link>
        </div>
          </>
        )}
      </div>
    </section>
  );
}

function Seal({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 36 36" className="dd-seal" style={{ color }}>
      <circle cx="18" cy="18" r="16" fill="currentColor" />
      <path d="M11 18.5l5 5 9-10" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The contract itself; signatures appear as the steps pass. */
function Paper({ step }: { step: number }) {
  // Each signature lands near the end of its own step.
  const aSigned = step >= 1;
  const bSigned = step >= 2;
  return (
    <div className="dd-paper">
      <div className="dd-paper-top">
        <div>
          <b>HỢP ĐỒNG CUNG CẤP DỊCH VỤ</b>
          <span className="dd-num">Số HĐ-2026-0001</span>
        </div>
        <span className="dd-files">2 file</span>
      </div>
      <i className="ln" />
      <i className="ln s" />
      <i className="ln" />
      <i className="ln m" />
      <i className="ln" />
      <div className="dd-parties">
        <span>ĐẠI DIỆN BÊN A</span>
        <span>ĐẠI DIỆN BÊN B</span>
      </div>
      <div className="dd-boxes">
        <div className={`dd-box a ${aSigned ? "is-signed" : ""} ${step === 1 ? "late" : ""}`} key={`a${step === 1}`}>
          {aSigned ? (
            <div className="dd-esign">
              <svg viewBox="0 0 120 34" className="dd-ink">
                <path d="M4 24c8-12 14-17 18-10s-6 14-3 12 11-18 16-15-5 15 0 13 8-12 13-10 0 8 5 7 10-7 15-7 9 3 13 1 11-5 18-5" />
              </svg>
              <span>
                <b>Ký điện tử: Nguyễn Văn An</b>
                Giám đốc, Công ty TNHH An Phát
              </span>
            </div>
          ) : (
            <span className="dd-ph">Bên A ký ở đây</span>
          )}
        </div>
        <div className={`dd-box b ${bSigned ? "is-signed" : ""} ${step === 2 ? "late" : ""}`} key={`b${step === 2}`}>
          {bSigned ? (
            <div className="dd-dsign">
              <Seal color="#e11d48" />
              <span>
                <b>Ký bởi: CÔNG TY CP BÌNH MINH</b>
                MST 0109998887, 29/11/2026 10:05
              </span>
            </div>
          ) : (
            <span className="dd-ph">Bên B ký ở đây</span>
          )}
        </div>
      </div>
      <div className="dd-foot">
        <span>Số: HĐ-2026-0001 | Mã xác minh 6F6KMPAD | Trang 1/2</span>
        <span className="dd-qr" />
      </div>
    </div>
  );
}

function SentToast() {
  return (
    <div className="dd-float dd-toast">
      <span className="dd-toast-ico">
        <Icon name="send" size={16} />
      </span>
      <div>
        <b>Đã gửi email mời ký</b>
        <ol>
          <li>
            <i style={{ background: "#e11d48" }}>1</i> Nguyễn Văn An, ký điện tử OTP
          </li>
          <li>
            <i style={{ background: "#2563eb" }}>2</i> Trần Văn Minh, USB Token
          </li>
          <li className="cc">
            <i>CC</i> Kế toán nhận bản sao
          </li>
        </ol>
      </div>
    </div>
  );
}

function Phone() {
  return (
    <div className="dd-float dd-phone">
      <div className="dd-phone-notch" />
      <p className="dd-phone-k">Xác thực email</p>
      <div className="dd-otp">
        {"482915".split("").map((d, i) => (
          <span key={i} style={{ animationDelay: `${0.25 + i * 0.16}s` }}>
            {d}
          </span>
        ))}
      </div>
      <p className="dd-phone-k">Chữ ký của bạn</p>
      <div className="dd-pad">
        <svg viewBox="0 0 120 34" className="dd-ink draw">
          <path d="M4 24c8-12 14-17 18-10s-6 14-3 12 11-18 16-15-5 15 0 13 8-12 13-10 0 8 5 7 10-7 15-7 9 3 13 1 11-5 18-5" />
        </svg>
      </div>
      <div className="dd-phone-btn">Ký văn bản</div>
    </div>
  );
}

function PinDialog() {
  return (
    <div className="dd-float dd-pin">
      <div className="dd-pin-head">
        <span className="dd-pin-logo">✓</span>
        <div>
          <b>Ký bằng USB Token</b>
          <span>CÔNG TY CP BÌNH MINH, Viettel-CA</span>
        </div>
      </div>
      <div className="dd-pin-dots">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <i key={i} style={{ animationDelay: `${0.2 + i * 0.14}s` }} />
        ))}
      </div>
      <div className="dd-mst">
        <Icon name="check" size={13} /> MST 0109998887 khớp với văn bản
      </div>
    </div>
  );
}

function Done() {
  return (
    <div className="dd-float dd-done">
      <div className="dd-done-head">
        <Icon name="shield" size={18} />
        <div>
          <b>Văn bản thật, đã ký đầy đủ</b>
          <span>Quét QR: pdfsign.vn/xm/6F6KMPAD</span>
        </div>
      </div>
      <ul>
        <li>
          <span>Bên A</span> Công ty TNHH An Phát
        </li>
        <li>
          <span>Bên B</span> Công ty CP Bình Minh
        </li>
        <li>
          <span>Đã gửi</span> An, Minh, Kế toán
        </li>
      </ul>
    </div>
  );
}
