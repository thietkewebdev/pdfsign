import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, Doc, uploadPdf, type User } from "../api";
import Icon from "../components/Icon";
import PdfPages, { clampRect, PageBox, Rect } from "../components/PdfPages";
import { Box, Envelope, METHOD_LABEL, SIGNER_COLORS, SignMethod } from "../envelopes";
import { useToast } from "../toast";
import "../envelopes.css";

type Draft = { key: string; name: string; email: string; method: SignMethod; boxes: Box[] };
type Step = 1 | 2 | 3 | 4;

const STEPS: { n: Step; label: string }[] = [
  { n: 1, label: "Tài liệu" },
  { n: 2, label: "Người ký" },
  { n: 3, label: "Vị trí ký" },
  { n: 4, label: "Gửi" },
];
const BOX_W = 0.3;
const BOX_H = 0.09;
let seq = 1;
const newSigner = (p: Partial<Draft> = {}): Draft => ({ key: `s${seq++}`, name: "", email: "", method: "electronic", boxes: [], ...p });
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

export default function EnvelopeNewPage({ user }: { user: User }) {
  const nav = useNavigate();
  const toast = useToast();
  const [sp] = useSearchParams();
  const [step, setStep] = useState<Step>(1);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [doc, setDoc] = useState<{ publicId: string; title: string } | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(14);
  const [signers, setSigners] = useState<Draft[]>([newSigner()]);
  const [active, setActive] = useState<string>("");
  const [selectedBox, setSelectedBox] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ msg: string; upgrade?: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<{ documents: Doc[] }>("/documents")
      .then((r) => {
        setDocs(r.documents);
        const pre = sp.get("doc");
        const d = pre && r.documents.find((x) => x.publicId === pre);
        if (d) pick(d.publicId, d.title || "Tài liệu");
      })
      .catch(() => setDocs([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(publicId: string, t: string) {
    setDoc({ publicId, title: t });
    setTitle((cur) => cur || t.replace(/\.pdf$/i, ""));
    setSigners((ss) => ss.map((s) => ({ ...s, boxes: [] })));
    setStep(2);
  }

  async function upload(f: File) {
    try {
      setUploading(0);
      const r = await uploadPdf(f, setUploading);
      pick(r.publicId, r.title || f.name);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Tải lên lỗi", "err");
    } finally {
      setUploading(null);
    }
  }

  const color = (i: number) => SIGNER_COLORS[i % SIGNER_COLORS.length];
  const update = (key: string, p: Partial<Draft>) => setSigners((ss) => ss.map((s) => (s.key === key ? { ...s, ...p } : s)));
  const move = (i: number, d: -1 | 1) =>
    setSigners((ss) => {
      const j = i + d;
      if (j < 0 || j >= ss.length) return ss;
      const out = [...ss];
      [out[i], out[j]] = [out[j], out[i]];
      return out;
    });

  const signerErrors = useMemo(() => {
    const seen = new Set<string>();
    return signers.map((s) => {
      if (!s.name.trim()) return "Nhập họ tên";
      if (!emailOk(s.email)) return "Email chưa đúng";
      const e = s.email.trim().toLowerCase();
      if (seen.has(e)) return "Email bị trùng";
      seen.add(e);
      return "";
    });
  }, [signers]);
  const step2Ok = title.trim() !== "" && signers.length > 0 && signerErrors.every((e) => !e);
  const step3Ok = signers.every((s) => s.boxes.length > 0);

  function goPlace() {
    // Start everyone with one box near the bottom of the last page.
    setSigners((ss) =>
      ss.map((s, i) =>
        s.boxes.length
          ? s
          : { ...s, boxes: [{ page: "LAST", rectPct: { x: i % 2 === 0 ? 0.06 : 0.6, y: 0.06 + Math.floor(i / 2) * (BOX_H + 0.03), w: BOX_W, h: BOX_H } }] },
      ),
    );
    setActive((a) => a || signers[0]?.key || "");
    setStep(3);
  }

  const boxes: PageBox[] = signers.flatMap((s, i) =>
    s.boxes.map((b, j) => ({
      key: `${s.key}:${j}`,
      page: b.page,
      rect: b.rectPct,
      color: color(i),
      label: s.name || `Người ký ${i + 1}`,
      editable: true,
    })),
  );

  function changeBox(key: string, rect: Rect, page: number) {
    const [sk, j] = key.split(":");
    setSigners((ss) => ss.map((s) => (s.key === sk ? { ...s, boxes: s.boxes.map((b, k) => (k === Number(j) ? { page: b.page === "LAST" && page === numPages ? "LAST" : page, rectPct: rect } : b)) } : s)));
  }
  function removeBox(key: string) {
    const [sk, j] = key.split(":");
    setSigners((ss) => ss.map((s) => (s.key === sk ? { ...s, boxes: s.boxes.filter((_, k) => k !== Number(j)) } : s)));
    setSelectedBox(null);
  }
  function addBox(page: number, x: number, y: number) {
    const s = signers.find((d) => d.key === active);
    if (!s) return;
    if (s.boxes.length >= 10) {
      toast.push("Mỗi người tối đa 10 ô ký", "err");
      return;
    }
    const rect = clampRect({ x: x - BOX_W / 2, y: y - BOX_H / 2, w: BOX_W, h: BOX_H });
    update(s.key, { boxes: [...s.boxes, { page, rectPct: rect }] });
    setSelectedBox(`${s.key}:${s.boxes.length}`);
  }

  async function send() {
    if (!doc) return;
    setSending(true);
    setError(null);
    try {
      const env = await api<Envelope>("/envelopes", {
        method: "POST",
        body: JSON.stringify({
          documentId: doc.publicId,
          title: title.trim(),
          message: message.trim() || undefined,
          expiresDays: days,
          signers: signers.map((s) => ({ name: s.name.trim(), email: s.email.trim(), method: s.method, boxes: s.boxes })),
        }),
      });
      toast.push(`Đã gửi email mời ${env.signers[0]?.name} ký`, "ok");
      nav(`/yeu-cau-ky/${env.id}`);
    } catch (e) {
      const upgrade = e instanceof ApiError && (e.code === "ENVELOPE_LIMIT" || e.code === "PLAN_QUOTA_REACHED");
      setError({ msg: e instanceof Error ? e.message : "Không gửi được", upgrade });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="env env-new">
      <Link to="/yeu-cau-ky" className="env-back">
        ← Yêu cầu ký
      </Link>
      <h1 className="h1">Gửi yêu cầu ký</h1>
      <ol className="env-stepper">
        {STEPS.map((s) => (
          <li key={s.n} className={step === s.n ? "is-on" : step > s.n ? "is-done" : ""}>
            <button
              type="button"
              disabled={s.n > step && !(s.n === 2 && doc) && !(s.n === 3 && step2Ok) && !(s.n === 4 && step2Ok && step3Ok)}
              onClick={() => (s.n === 3 ? goPlace() : setStep(s.n))}
            >
              <span>{step > s.n ? <Icon name="check" size={13} /> : s.n}</span>
              {s.label}
            </button>
          </li>
        ))}
      </ol>

      {step === 1 && (
        <section className="card card-pad">
          <h2 className="h3">Chọn tài liệu cần ký</h2>
          <div
            className="env-drop"
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileInput.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) void upload(f);
            }}
          >
            <Icon name="upload" size={22} />
            <strong>{uploading != null ? `Đang tải lên ${Math.round(uploading * 100)}%` : "Tải PDF mới lên"}</strong>
            <span className="muted">Kéo thả hoặc bấm để chọn, tối đa 50MB</span>
            <input ref={fileInput} type="file" accept="application/pdf" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
          </div>
          {docs && docs.length > 0 && (
            <>
              <h3 className="env-sub">Hoặc chọn file đã tải lên</h3>
              <ul className="env-docs">
                {docs.slice(0, 30).map((d) => (
                  <li key={d.id}>
                    <button type="button" onClick={() => pick(d.publicId, d.title || "Tài liệu")}>
                      <Icon name="file" size={16} />
                      <span>{d.title || d.publicId}</span>
                      <span className="muted">v{d.version}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {step === 2 && (
        <section className="card card-pad">
          <div className="env-field">
            <label htmlFor="env-title">Tên tài liệu trong email</label>
            <input id="env-title" className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="VD: Hợp đồng dịch vụ số 12/2026" />
          </div>
          <h2 className="h3 env-sub">Người ký, ký lần lượt theo thứ tự</h2>
          <ul className="env-signers">
            {signers.map((s, i) => (
              <li key={s.key} style={{ ["--c" as string]: color(i) }}>
                <span className="env-step">{i + 1}</span>
                <div className="env-signer-fields">
                  <input className="input" aria-label={`Họ tên người ký ${i + 1}`} placeholder="Họ tên hoặc tên công ty" value={s.name} onChange={(e) => update(s.key, { name: e.target.value })} />
                  <input className="input" aria-label={`Email người ký ${i + 1}`} type="email" placeholder="email@congty.vn" value={s.email} onChange={(e) => update(s.key, { email: e.target.value })} />
                  <div className="seg env-method" role="group" aria-label="Cách ký">
                    {(["digital", "electronic"] as SignMethod[]).map((m) => (
                      <button key={m} type="button" className={s.method === m ? "active" : ""} onClick={() => update(s.key, { method: m })}>
                        {m === "digital" ? "USB Token" : "Ký điện tử OTP"}
                      </button>
                    ))}
                  </div>
                  {signerErrors[i] && (s.name || s.email) && <span className="env-err">{signerErrors[i]}</span>}
                </div>
                <div className="env-signer-tools">
                  <button type="button" className="icon-btn" aria-label="Lên" disabled={i === 0} onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button type="button" className="icon-btn" aria-label="Xuống" disabled={i === signers.length - 1} onClick={() => move(i, 1)}>
                    ↓
                  </button>
                  <button type="button" className="icon-btn" aria-label="Xóa người ký" disabled={signers.length === 1} onClick={() => setSigners((ss) => ss.filter((x) => x.key !== s.key))}>
                    ×
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <div className="toolbar">
            <button type="button" className="btn btn-ghost btn-sm" disabled={signers.length >= 10} onClick={() => setSigners((ss) => [...ss, newSigner()])}>
              + Thêm người ký
            </button>
            {!signers.some((s) => s.email.trim().toLowerCase() === user.email.toLowerCase()) && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSigners((ss) => [...ss.filter((x) => x.name || x.email), newSigner({ name: user.name || "", email: user.email, method: "digital" })])}>
                + Thêm tôi
              </button>
            )}
          </div>
          <p className="tiny env-method-help">
            <b>USB Token:</b> chữ ký số có giá trị pháp lý cao nhất, người ký cần token và app PDFSign cho Windows. <b>Ký điện tử OTP:</b> ai cũng ký được trên điện thoại hay máy tính, xác thực bằng mã gửi về email.
          </p>
          <div className="env-row2">
            <div className="env-field">
              <label htmlFor="env-msg">Lời nhắn trong email (không bắt buộc)</label>
              <textarea id="env-msg" className="input" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="VD: Anh chị xem điều 3 về thanh toán và ký giúp em trong tuần này." />
            </div>
            <div className="env-field">
              <label htmlFor="env-days">Hạn ký</label>
              <select id="env-days" className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {[3, 7, 14, 30].map((d) => (
                  <option key={d} value={d}>
                    {d} ngày
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="env-nav">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(1)}>
              Quay lại
            </button>
            <button type="button" className="btn btn-primary" disabled={!step2Ok} onClick={goPlace}>
              Tiếp: đặt vị trí ký
            </button>
          </div>
        </section>
      )}

      {step === 3 && doc && (
        <section className="env-place">
          <aside className="card card-pad env-place-side">
            <h2 className="h3">Đặt ô ký cho từng người</h2>
            <p className="tiny">Chọn người, rồi bấm vào chỗ cần ký trên tài liệu để thêm ô. Kéo ô để di chuyển, kéo góc để đổi cỡ.</p>
            <ul className="env-pick">
              {signers.map((s, i) => (
                <li key={s.key}>
                  <button type="button" className={active === s.key ? "on" : ""} style={{ ["--c" as string]: color(i) }} onClick={() => setActive(s.key)}>
                    <span className="env-step">{i + 1}</span>
                    <span className="env-pick-name">
                      {s.name}
                      <small>
                        {s.boxes.length ? `${s.boxes.length} ô ký` : "Chưa có ô ký"}, {s.method === "digital" ? "USB Token" : "OTP"}
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="env-nav">
              <button type="button" className="btn btn-ghost" onClick={() => setStep(2)}>
                Quay lại
              </button>
              <button type="button" className="btn btn-primary" disabled={!step3Ok} onClick={() => setStep(4)}>
                Tiếp: xem lại
              </button>
            </div>
            {!step3Ok && <p className="env-err">Mỗi người cần ít nhất một ô ký.</p>}
          </aside>
          <div className="env-place-doc">
            <PdfPages
              url={`/api/v1/documents/${doc.publicId}/file`}
              boxes={boxes}
              selected={selectedBox}
              onSelect={setSelectedBox}
              onChange={changeBox}
              onRemove={removeBox}
              onPageClick={addBox}
              onLoaded={setNumPages}
              maxWidth={760}
              scrollToBoxes
            />
          </div>
        </section>
      )}

      {step === 4 && doc && (
        <section className="card card-pad env-review">
          <h2 className="h3">Xem lại trước khi gửi</h2>
          <dl>
            <div>
              <dt>Tài liệu</dt>
              <dd>{title}</dd>
            </div>
            <div>
              <dt>Hạn ký</dt>
              <dd>{days} ngày</dd>
            </div>
          </dl>
          <ol className="env-review-list">
            {signers.map((s, i) => (
              <li key={s.key} style={{ ["--c" as string]: color(i) }}>
                <span className="env-step">{i + 1}</span>
                <div>
                  <strong>{s.name}</strong> <span className="muted">{s.email}</span>
                  <div className="tiny">
                    {METHOD_LABEL[s.method]}, {s.boxes.length} ô ký
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <p className="tiny">
            PDFSign gửi email mời người thứ nhất ngay khi bạn bấm gửi. Ký xong người này mới đến người tiếp theo. Bạn nhận email khi mỗi người ký và khi tất cả ký xong.
          </p>
          {error && (
            <div className="error">
              {error.msg} {error.upgrade && <Link to="/settings">Nâng cấp Pro</Link>}
            </div>
          )}
          <div className="env-nav">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(3)}>
              Quay lại
            </button>
            <button type="button" className="btn btn-primary" disabled={sending} onClick={() => void send()}>
              {sending ? "Đang gửi…" : `Gửi yêu cầu ký cho ${signers.length} người`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
