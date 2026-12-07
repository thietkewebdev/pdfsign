import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, ApiError, Doc, uploadPdf, type User } from "../api";
import Icon from "../components/Icon";
import PdfPages, { clampRect, PageBox, Rect } from "../components/PdfPages";
import { Box, DOC_TYPES, DocType, Envelope, isContract, METHOD_LABEL, partiesFor, SIGN_BASE, SIGNER_COLORS, SignMethod, vnd, withParty } from "../envelopes";
import { useToast } from "../toast";
import "../envelopes.css";

/** party: undefined = not chosen yet (filled with a default on the signers step), "" = no party. */
type Draft = { key: string; name: string; email: string; method: SignMethod; org: string; taxCode: string; jobTitle: string; forOrg: boolean; party?: string; boxes: Box[] };
type Cc = { key: string; name: string; email: string };
type Contact = { name: string; email: string; method: SignMethod; org?: string | null; taxCode?: string | null; jobTitle?: string | null };
type PickedFile = { publicId: string; title: string };
type Step = 1 | 2 | 3 | 4 | 5;
type Snapshot = {
  step: number; files: PickedFile[]; docType: DocType; autoNumber: boolean; docNumber: string; title: string; counterparty: string; value: string;
  effective: string; expiry: string; parentId: string; stamp: boolean; message: string; days: number; mode: "sequential" | "parallel"; signers: Draft[]; cc: Cc[];
};

const STEPS: { n: Step; label: string }[] = [
  { n: 1, label: "Tài liệu" },
  { n: 2, label: "Thông tin" },
  { n: 3, label: "Người ký" },
  { n: 4, label: "Vị trí ký" },
  { n: 5, label: "Gửi" },
];
const BOX_W = 0.3;
const BOX_H = 0.09;
const MAX_FILES = 10;
let seq = 1;
const newSigner = (p: Partial<Draft> = {}): Draft => ({
  key: `s${seq++}`,
  name: "",
  email: "",
  method: "electronic",
  org: "",
  taxCode: "",
  jobTitle: "",
  forOrg: false,
  boxes: [],
  ...p,
});
/** The first default party of this document type that nobody has yet. */
function nextParty(t: DocType, taken: (string | undefined)[]): string {
  const { defaults } = partiesFor(t);
  return defaults.find((p) => !taken.includes(p)) ?? "";
}

function PartyPicker({ value, docType, onChange, n }: { value: string; docType: DocType; onChange: (v: string) => void; n: number }) {
  const { defaults, more } = partiesFor(docType);
  const known = [...defaults, ...more];
  const custom = value !== "" && !known.includes(value);
  return (
    <div className="env-party">
      <select
        className="input"
        aria-label={`Người ký ${n} ký cho bên nào`}
        value={custom ? "__custom" : value}
        onChange={(e) => onChange(e.target.value === "__custom" ? "Bên " : e.target.value)}
      >
        <optgroup label="Thường dùng">
          {defaults.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </optgroup>
        <optgroup label="Khác">
          {more.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
          <option value="__custom">Tự nhập tên bên…</option>
          <option value="">Không ghi bên</option>
        </optgroup>
      </select>
      {custom && (
        <input className="input" aria-label="Tên bên" maxLength={40} autoFocus value={value} onChange={(e) => onChange(e.target.value)} placeholder="VD: Bên đặt hàng" />
      )}
    </div>
  );
}

const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const taxOk = (t: string) => /^(\d{10}|\d{12}|\d{10}-\d{3})$/.test(t.trim());

export default function EnvelopeNewPage({ user }: { user: User }) {
  const nav = useNavigate();
  const toast = useToast();
  const [sp] = useSearchParams();
  const [step, setStep] = useState<Step>(1);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [uploading, setUploading] = useState<number | null>(null);
  // Details
  const [docType, setDocType] = useState<DocType>((sp.get("type") as DocType) || "hop_dong");
  const [autoNumber, setAutoNumber] = useState(true);
  const [docNumber, setDocNumber] = useState("");
  const [title, setTitle] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const [value, setValue] = useState("");
  const [effective, setEffective] = useState("");
  const [expiry, setExpiry] = useState("");
  const [parentId, setParentId] = useState(sp.get("parent") || "");
  const [contracts, setContracts] = useState<Envelope[]>([]);
  const [stamp, setStamp] = useState(true);
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(14);
  // People
  const [signers, setSigners] = useState<Draft[]>([newSigner()]);
  const [cc, setCc] = useState<Cc[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  // Placement
  const [active, setActive] = useState<string>("");
  const [fileIdx, setFileIdx] = useState(0);
  const [selectedBox, setSelectedBox] = useState<string | null>(null);
  const [numPages, setNumPages] = useState<Record<number, number>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ msg: string; upgrade?: boolean } | null>(null);
  const [mode, setMode] = useState<"sequential" | "parallel">("sequential");
  // Draft: the wizard saves itself, so a closed tab loses nothing.
  const [draftId] = useState(() => sp.get("draft") || `dr_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`);
  const [restored, setRestored] = useState(!sp.get("draft"));
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const sent = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const resume = sp.get("draft");
    if (resume)
      api<{ data: Snapshot }>(`/envelope-drafts/${resume}`)
        .then(({ data: d }) => {
          setFiles(d.files || []);
          setDocType(d.docType || "hop_dong");
          setAutoNumber(d.autoNumber ?? true);
          setDocNumber(d.docNumber || "");
          setTitle(d.title || "");
          setCounterparty(d.counterparty || "");
          setValue(d.value || "");
          setEffective(d.effective || "");
          setExpiry(d.expiry || "");
          setParentId(d.parentId || "");
          setStamp(d.stamp ?? true);
          setMessage(d.message || "");
          setDays(d.days || 14);
          setMode(d.mode === "parallel" ? "parallel" : "sequential");
          if (d.signers?.length) {
            // Keep the saved keys (boxes point at them) and move the counter past them.
            seq = Math.max(seq, ...[...d.signers, ...(d.cc || [])].map((s) => Number(String(s.key).replace(/\D/g, "")) + 1 || 0));
            setSigners(d.signers);
            setActive(d.signers[0].key);
          }
          setCc(d.cc || []);
          setStep(d.files?.length ? ((Math.min(5, Math.max(1, d.step || 1)) as Step)) : 1);
        })
        .catch(() => toast.push("Không mở được bản nháp này. Bạn có thể soạn văn bản mới.", "err"))
        .finally(() => setRestored(true));
    api<{ documents: Doc[] }>("/documents?limit=200")
      .then((r) => {
        setDocs(r.documents);
        const pre = !resume && sp.get("doc");
        const d = pre && r.documents.find((x) => x.publicId === pre);
        if (d) addFile(d.publicId, d.title || "Tài liệu");
      })
      .catch(() => setDocs([]));
    api<{ contacts: Contact[] }>("/envelope-contacts")
      .then((r) => setContacts(r.contacts))
      .catch(() => setContacts([]));
    api<{ envelopes: Envelope[] }>("/envelopes?type=hop_dong&limit=200")
      .then((r) => setContracts(r.envelopes.filter((e) => e.status === "completed" || e.status === "in_progress")))
      .catch(() => setContracts([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function addFile(publicId: string, t: string) {
    setFiles((fs) => (fs.some((f) => f.publicId === publicId) || fs.length >= MAX_FILES ? fs : [...fs, { publicId, title: t }]));
    setTitle((cur) => cur || t.replace(/\.pdf$/i, ""));
  }
  function removeFile(i: number) {
    setFiles((fs) => fs.filter((_, k) => k !== i));
    // Boxes point at file positions: drop the removed file's, shift the rest.
    setSigners((ss) =>
      ss.map((s) => ({
        ...s,
        boxes: s.boxes.filter((b) => (b.doc ?? 0) !== i).map((b) => ((b.doc ?? 0) > i ? { ...b, doc: (b.doc ?? 0) - 1 } : b)),
      })),
    );
    setFileIdx(0);
  }

  async function upload(list: FileList | null) {
    const room = MAX_FILES - files.length;
    for (const f of Array.from(list ?? []).slice(0, room)) {
      try {
        setUploading(0);
        const r = await uploadPdf(f, setUploading);
        addFile(r.publicId, r.title || f.name);
      } catch (e) {
        toast.push(e instanceof Error ? e.message : "Tải lên lỗi", "err");
      } finally {
        setUploading(null);
      }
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

  /** Typing or picking the email of someone who signed before fills in the rest. */
  function setEmail(s: Draft, email: string) {
    const c = contacts.find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
    if (!c || s.email.trim().toLowerCase() === c.email.toLowerCase()) return update(s.key, { email });
    update(s.key, {
      email: c.email,
      name: s.name.trim() ? s.name : c.name,
      method: c.method,
      forOrg: s.forOrg || !!c.org,
      org: s.org || c.org || "",
      taxCode: s.taxCode || c.taxCode || "",
      jobTitle: s.jobTitle || c.jobTitle || "",
    });
  }

  const contract = isContract(docType);
  const typeInfo = DOC_TYPES.find((t) => t.id === docType)!;
  const valueNum = value.replace(/\D/g, "") ? Number(value.replace(/\D/g, "")) : null;
  const step2Ok = title.trim() !== "" && (autoNumber || docNumber.trim() !== "") && !(contract && effective && expiry && expiry < effective);

  const signerErrors = useMemo(() => {
    const seen = new Set<string>();
    return signers.map((s) => {
      if (!s.name.trim()) return "Nhập họ tên";
      if (!emailOk(s.email)) return "Email chưa đúng";
      const e = s.email.trim().toLowerCase();
      if (seen.has(e)) return "Email bị trùng";
      seen.add(e);
      if (s.forOrg && !s.org.trim()) return "Nhập tên tổ chức";
      if (s.forOrg && s.taxCode.trim() && !taxOk(s.taxCode)) return "MST gồm 10 số, hoặc 10 số-3 số cho chi nhánh";
      return "";
    });
  }, [signers]);
  const ccErrors = cc.map((c) => (c.email.trim() && !emailOk(c.email) ? "Email chưa đúng" : ""));
  const step3Ok = signers.length > 0 && signerErrors.every((e) => !e) && ccErrors.every((e) => !e);
  const fileHasBox = files.map((_, i) => signers.some((s) => s.boxes.some((b) => (b.doc ?? 0) === i)));
  const step4Ok = signers.every((s) => s.boxes.length > 0) && fileHasBox.every(Boolean);

  /** Give everyone without a party the next default one (Bên A, Bên B…). */
  function goSigners() {
    setSigners((ss) => {
      const out: Draft[] = [];
      for (const s of ss) out.push(s.party === undefined ? { ...s, party: nextParty(docType, out.map((x) => x.party)) } : s);
      return out;
    });
    setStep(3);
  }

  function goPlace() {
    // Start everyone with one box near the bottom of the last page of every file.
    setSigners((ss) =>
      ss.map((s, i) =>
        s.boxes.length
          ? s
          : {
              ...s,
              boxes: files.map((_, d) => ({
                doc: d,
                page: "LAST" as const,
                rectPct: { x: i % 2 === 0 ? 0.06 : 0.6, y: 0.06 + Math.floor(i / 2) * (BOX_H + 0.03), w: BOX_W, h: BOX_H },
              })),
            },
      ),
    );
    setActive((a) => a || signers[0]?.key || "");
    setStep(4);
  }

  const boxes: PageBox[] = signers.flatMap((s, i) =>
    s.boxes
      .map((b, j) => ({ b, j }))
      .filter(({ b }) => (b.doc ?? 0) === fileIdx)
      .map(({ b, j }) => ({
        key: `${s.key}:${j}`,
        page: b.page,
        rect: b.rectPct,
        color: color(i),
        label: withParty(s.name || `Người ký ${i + 1}`, s.party),
        editable: true,
      })),
  );

  function changeBox(key: string, rect: Rect, page: number) {
    const [sk, j] = key.split(":");
    const last = numPages[fileIdx];
    setSigners((ss) =>
      ss.map((s) =>
        s.key === sk ? { ...s, boxes: s.boxes.map((b, k) => (k === Number(j) ? { ...b, page: b.page === "LAST" && page === last ? "LAST" : page, rectPct: rect } : b)) } : s,
      ),
    );
  }
  function removeBox(key: string) {
    const [sk, j] = key.split(":");
    setSigners((ss) => ss.map((s) => (s.key === sk ? { ...s, boxes: s.boxes.filter((_, k) => k !== Number(j)) } : s)));
    setSelectedBox(null);
  }
  function addBox(page: number, x: number, y: number) {
    const s = signers.find((d) => d.key === active);
    if (!s) return;
    if (s.boxes.length >= 20) {
      toast.push("Mỗi người tối đa 20 ô ký", "err");
      return;
    }
    const rect = clampRect({ x: x - BOX_W / 2, y: y - BOX_H / 2, w: BOX_W, h: BOX_H });
    update(s.key, { boxes: [...s.boxes, { doc: fileIdx, page, rectPct: rect }] });
    setSelectedBox(`${s.key}:${s.boxes.length}`);
  }

  // A draft can outlive its files (Free keeps unsigned files 2 days): drop the missing ones.
  useEffect(() => {
    if (!sp.get("draft") || !restored || !docs) return;
    const kept = files.filter((f) => docs.some((d) => d.publicId === f.publicId));
    if (kept.length === files.length) return;
    setFiles(kept);
    setSigners((list) => list.map((s) => ({ ...s, boxes: [] })));
    setStep(1);
    toast.push("Một số file trong bản nháp đã hết hạn lưu. Chọn lại file rồi đặt lại ô chữ ký.", "err");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, docs]);

  const snapshot: Snapshot = { step, files, docType, autoNumber, docNumber, title, counterparty, value, effective, expiry, parentId, stamp, message, days, mode, signers, cc };
  const snapJson = JSON.stringify(snapshot);
  useEffect(() => {
    if (!restored || !files.length || sending || sent.current) return;
    const t = setTimeout(() => {
      api(`/envelope-drafts/${draftId}`, { method: "PUT", body: JSON.stringify({ title: title.trim() || files[0].title, data: snapshot }) })
        .then(() => setSavedAt(new Date()))
        .catch(() => undefined);
    }, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapJson, restored]);

  async function send() {
    setSending(true);
    setError(null);
    try {
      const env = await api<Envelope>("/envelopes", {
        method: "POST",
        body: JSON.stringify({
          documentIds: files.map((f) => f.publicId),
          title: title.trim(),
          docType,
          docNumber: autoNumber ? undefined : docNumber.trim(),
          counterparty: counterparty.trim() || undefined,
          valueVnd: contract ? valueNum ?? undefined : undefined,
          effectiveDate: effective || undefined,
          expiryDate: contract ? expiry || undefined : undefined,
          parentId: parentId || undefined,
          stamp,
          message: message.trim() || undefined,
          expiresDays: days,
          signingMode: mode,
          cc: cc.filter((c) => c.email.trim()).map((c) => ({ name: c.name.trim() || undefined, email: c.email.trim() })),
          signers: signers.map((s) => ({
            name: s.name.trim(),
            email: s.email.trim(),
            method: s.method,
            org: s.forOrg ? s.org.trim() : undefined,
            taxCode: s.forOrg ? s.taxCode.trim() || undefined : undefined,
            jobTitle: s.jobTitle.trim() || undefined,
            party: s.party?.trim() || undefined,
            boxes: s.boxes,
          })),
        }),
      });
      sent.current = true;
      void api(`/envelope-drafts/${draftId}`, { method: "DELETE" }).catch(() => undefined);
      toast.push(mode === "parallel" && signers.length > 1 ? `Đã gửi ${env.docNumber}, mời ${signers.length} người ký cùng lúc` : `Đã gửi ${env.docNumber}, mời ${env.signers[0]?.name} ký`, "ok");
      nav(`${SIGN_BASE}/${env.id}`);
    } catch (e) {
      const upgrade = e instanceof ApiError && (e.code === "ENVELOPE_LIMIT" || e.code === "PLAN_QUOTA_REACHED");
      setError({ msg: e instanceof Error ? e.message : "Không gửi được", upgrade });
    } finally {
      setSending(false);
    }
  }

  const canGo = (n: Step) =>
    n <= step || (n === 2 && files.length > 0) || (n === 3 && files.length > 0 && step2Ok) || (n === 4 && files.length > 0 && step2Ok && step3Ok) || (n === 5 && files.length > 0 && step2Ok && step3Ok && step4Ok);

  return (
    <div className="env env-new">
      <Link to={SIGN_BASE} className="env-back">
        ← Sổ văn bản
      </Link>
      <div className="env-new-head">
        <h1 className="h1">Gửi văn bản ký</h1>
        {savedAt && <span className="tiny" role="status">Đã lưu nháp lúc {savedAt.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}</span>}
      </div>
      <ol className="env-stepper">
        {STEPS.map((s) => (
          <li key={s.n} className={step === s.n ? "is-on" : step > s.n ? "is-done" : ""}>
            <button type="button" disabled={!canGo(s.n)} onClick={() => (s.n === 4 ? goPlace() : s.n === 3 ? goSigners() : setStep(s.n))}>
              <span>{step > s.n ? <Icon name="check" size={13} /> : s.n}</span>
              {s.label}
            </button>
          </li>
        ))}
      </ol>

      {step === 1 && (
        <section className="card card-pad">
          <h2 className="h3">File cần ký</h2>
          <p className="tiny">Một văn bản có thể gồm nhiều file, VD hợp đồng kèm phụ lục. Người ký xác thực một lần là ký được tất cả.</p>
          {files.length > 0 && (
            <ol className="env-files">
              {files.map((f, i) => (
                <li key={f.publicId}>
                  <Icon name="file" size={16} />
                  <span>{f.title}</span>
                  <button type="button" className="icon-btn" aria-label={`Bỏ ${f.title}`} onClick={() => removeFile(i)}>
                    ×
                  </button>
                </li>
              ))}
            </ol>
          )}
          {files.length < MAX_FILES && (
            <div
              className="env-drop"
              role="button"
              tabIndex={0}
              onClick={() => fileInput.current?.click()}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && fileInput.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void upload(e.dataTransfer.files);
              }}
            >
              <Icon name="upload" size={22} />
              <strong>{uploading != null ? `Đang tải lên ${Math.round(uploading * 100)}%` : files.length ? "Thêm file PDF" : "Tải PDF lên"}</strong>
              <span className="muted">Kéo thả hoặc bấm để chọn, mỗi file tối đa 50MB</span>
              <input ref={fileInput} type="file" accept="application/pdf" multiple hidden onChange={(e) => void upload(e.target.files)} />
            </div>
          )}
          {docs && docs.filter((d) => !files.some((f) => f.publicId === d.publicId)).length > 0 && (
            <>
              <h3 className="env-sub">Hoặc chọn file đã tải lên</h3>
              <ul className="env-docs">
                {docs
                  .filter((d) => !files.some((f) => f.publicId === d.publicId))
                  .slice(0, 30)
                  .map((d) => (
                    <li key={d.id}>
                      <button type="button" disabled={files.length >= MAX_FILES} onClick={() => addFile(d.publicId, d.title || "Tài liệu")}>
                        <Icon name="file" size={16} />
                        <span>{d.title || d.publicId}</span>
                        <span className="muted">v{d.version}</span>
                      </button>
                    </li>
                  ))}
              </ul>
            </>
          )}
          <div className="env-nav">
            <span />
            <button type="button" className="btn btn-primary" disabled={!files.length} onClick={() => setStep(2)}>
              Tiếp: thông tin văn bản
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="card card-pad">
          <div className="env-field">
            <span className="env-label" id="env-type-l">
              Loại văn bản
            </span>
            <div className="env-types" role="radiogroup" aria-labelledby="env-type-l">
              {DOC_TYPES.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={docType === t.id} className={docType === t.id ? "on" : ""} onClick={() => setDocType(t.id)}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="env-grid2">
            <div className="env-field">
              <label htmlFor="env-title">Tên văn bản</label>
              <input id="env-title" className="input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="VD: Hợp đồng cung cấp dịch vụ phần mềm" />
            </div>
            <div className="env-field">
              <label htmlFor="env-num">Số văn bản</label>
              <div className="env-num">
                <select className="input" aria-label="Cách đánh số" value={autoNumber ? "auto" : "manual"} onChange={(e) => setAutoNumber(e.target.value === "auto")}>
                  <option value="auto">Tự đánh số</option>
                  <option value="manual">Tự nhập</option>
                </select>
                {autoNumber ? (
                  <span className="env-num-preview">
                    {typeInfo.prefix}-{new Date().getFullYear()}-xxxx
                  </span>
                ) : (
                  <input id="env-num" className="input" value={docNumber} maxLength={60} onChange={(e) => setDocNumber(e.target.value)} placeholder="VD: 12/2026/HĐDV-AP" />
                )}
              </div>
            </div>
            <div className="env-field">
              <label htmlFor="env-cp">Đối tác</label>
              <input id="env-cp" className="input" value={counterparty} maxLength={200} onChange={(e) => setCounterparty(e.target.value)} placeholder="Tên công ty hoặc người ký phía bên kia" />
            </div>
            {contract && (
              <div className="env-field">
                <label htmlFor="env-val">Giá trị hợp đồng (đồng)</label>
                <input
                  id="env-val"
                  className="input"
                  inputMode="numeric"
                  value={valueNum != null ? valueNum.toLocaleString("vi-VN") : ""}
                  onChange={(e) => setValue(e.target.value)}
                  placeholder="Không bắt buộc"
                />
              </div>
            )}
            <div className="env-field">
              <label htmlFor="env-eff">Ngày hiệu lực</label>
              <input id="env-eff" type="date" className="input" value={effective} onChange={(e) => setEffective(e.target.value)} />
            </div>
            {contract && (
              <div className="env-field">
                <label htmlFor="env-exp">Hiệu lực đến</label>
                <input id="env-exp" type="date" className="input" value={expiry} min={effective || undefined} onChange={(e) => setExpiry(e.target.value)} />
                <span className="tiny">PDFSign nhắc bạn trước 30 ngày và 7 ngày.</span>
              </div>
            )}
          </div>
          {contract && effective && expiry && expiry < effective && <p className="env-err">Ngày hết hiệu lực phải sau ngày có hiệu lực.</p>}
          {docType !== "hop_dong" && (
            <div className="env-field">
              <label htmlFor="env-parent">Thuộc hợp đồng (bộ hồ sơ)</label>
              <select id="env-parent" className="input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
                <option value="">Không gắn với hợp đồng nào</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.docNumber ? `${c.docNumber}: ` : ""}
                    {c.title}
                  </option>
                ))}
              </select>
              <span className="tiny">Biên bản, phụ lục gắn vào hợp đồng sẽ nằm chung một bộ hồ sơ để tra lại.</span>
            </div>
          )}
          <label className="env-check">
            <input type="checkbox" checked={stamp} onChange={(e) => setStamp(e.target.checked)} />
            <span>
              <b>In số văn bản và mã QR xác minh lên file.</b> Dòng nhỏ ở chân mỗi trang, mã QR ở trang cuối. Ai cầm bản in hay file đều quét được để kiểm tra văn bản thật trên PDFSign.
            </span>
          </label>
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
            <button type="button" className="btn btn-primary" disabled={!step2Ok} onClick={goSigners}>
              Tiếp: người ký
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="card card-pad">
          <div className="env-mode-head">
            <h2 className="h3">Người ký</h2>
            {signers.length > 1 && (
              <div className="seg" role="group" aria-label="Trình tự ký">
                <button type="button" className={mode === "sequential" ? "active" : ""} onClick={() => setMode("sequential")}>
                  Ký lần lượt
                </button>
                <button type="button" className={mode === "parallel" ? "active" : ""} onClick={() => setMode("parallel")}>
                  Ký cùng lúc
                </button>
              </div>
            )}
          </div>
          <p className="tiny env-party-help">
            {mode === "parallel" && signers.length > 1
              ? "Mọi người nhận email mời ký cùng lúc, ai ký trước cũng được. Chọn mỗi người ký cho bên nào."
              : "Mỗi người nhận email mời khi người trước ký xong. Chọn mỗi người ký cho bên nào; thứ tự ký không cần theo thứ tự bên, ví dụ Bên B ký trước rồi Bên A ký sau."}
          </p>
          <ul className="env-signers">
            {signers.map((s, i) => (
              <li key={s.key} style={{ ["--c" as string]: color(i) }}>
                <span className="env-step">{i + 1}</span>
                <div className="env-signer-fields">
                  <PartyPicker n={i + 1} docType={docType} value={s.party ?? ""} onChange={(v) => update(s.key, { party: v })} />
                  <input className="input" aria-label={`Họ tên người ký ${i + 1}`} placeholder="Họ tên người ký" value={s.name} onChange={(e) => update(s.key, { name: e.target.value })} />
                  <input className="input" aria-label={`Email người ký ${i + 1}`} type="email" list="env-contacts" placeholder="email@congty.vn" value={s.email} onChange={(e) => setEmail(s, e.target.value)} />
                  <div className="seg env-method" role="group" aria-label="Cách ký">
                    {(["digital", "electronic"] as SignMethod[]).map((m) => (
                      <button key={m} type="button" className={s.method === m ? "active" : ""} onClick={() => update(s.key, { method: m })}>
                        {m === "digital" ? "USB Token" : "Ký điện tử OTP"}
                      </button>
                    ))}
                  </div>
                  <label className="env-check env-org-toggle">
                    <input type="checkbox" checked={s.forOrg} onChange={(e) => update(s.key, { forOrg: e.target.checked })} />
                    <span>Ký thay mặt tổ chức</span>
                  </label>
                  {s.forOrg && (
                    <div className="env-org">
                      <input className="input" aria-label="Tên tổ chức" placeholder="Tên công ty" value={s.org} onChange={(e) => update(s.key, { org: e.target.value })} />
                      <input className="input" aria-label="Mã số thuế" inputMode="numeric" placeholder="Mã số thuế" value={s.taxCode} onChange={(e) => update(s.key, { taxCode: e.target.value })} />
                      <input className="input" aria-label="Chức vụ" placeholder="Chức vụ, VD Giám đốc" value={s.jobTitle} onChange={(e) => update(s.key, { jobTitle: e.target.value })} />
                      {s.method === "digital" && s.taxCode.trim() && <span className="tiny">PDFSign chỉ nhận chữ ký từ USB Token có đúng MST này.</span>}
                    </div>
                  )}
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
          <datalist id="env-contacts">
            {contacts.map((c) => (
              <option key={c.email} value={c.email}>
                {c.name}
                {c.org ? `, ${c.org}` : ""}
              </option>
            ))}
          </datalist>
          {contacts.length > 0 && <p className="tiny">Gõ email người đã từng ký, PDFSign tự điền tên, công ty và MST.</p>}
          <div className="toolbar">
            <button type="button" className="btn btn-ghost btn-sm" disabled={signers.length >= 10} onClick={() => setSigners((ss) => [...ss, newSigner({ party: nextParty(docType, ss.map((x) => x.party)) })])}>
              + Thêm người ký
            </button>
            {!signers.some((s) => s.email.trim().toLowerCase() === user.email.toLowerCase()) && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSigners((ss) => [...ss.filter((x) => x.name || x.email), newSigner({ name: user.name || "", email: user.email, method: "digital", party: nextParty(docType, ss.filter((x) => x.name || x.email).map((x) => x.party)) })])}>
                + Thêm tôi
              </button>
            )}
          </div>
          <p className="tiny env-method-help">
            <b>USB Token:</b> chữ ký số, giá trị pháp lý cao nhất, người ký cần token và app PDFSign cho Windows. <b>Ký điện tử OTP:</b> ai cũng ký được trên điện thoại hay máy tính, xác thực bằng mã gửi về email.
          </p>

          <h2 className="h3 env-sub">Gửi bản sao khi ký xong</h2>
          <p className="tiny">Kế toán, pháp chế hay người cần lưu: không phải ký, nhận file đã ký đầy đủ qua email.</p>
          {cc.map((c, i) => (
            <div key={c.key} className="env-cc">
              <input className="input" aria-label="Tên người nhận bản sao" placeholder="Tên (không bắt buộc)" value={c.name} onChange={(e) => setCc((l) => l.map((x) => (x.key === c.key ? { ...x, name: e.target.value } : x)))} />
              <input className="input" type="email" aria-label="Email người nhận bản sao" placeholder="email@congty.vn" value={c.email} onChange={(e) => setCc((l) => l.map((x) => (x.key === c.key ? { ...x, email: e.target.value } : x)))} />
              <button type="button" className="icon-btn" aria-label="Bỏ người nhận" onClick={() => setCc((l) => l.filter((x) => x.key !== c.key))}>
                ×
              </button>
              {ccErrors[i] && <span className="env-err">{ccErrors[i]}</span>}
            </div>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" disabled={cc.length >= 10} onClick={() => setCc((l) => [...l, { key: `c${seq++}`, name: "", email: "" }])}>
            + Thêm người nhận bản sao
          </button>
          <div className="env-nav">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(2)}>
              Quay lại
            </button>
            <button type="button" className="btn btn-primary" disabled={!step3Ok} onClick={goPlace}>
              Tiếp: đặt vị trí ký
            </button>
          </div>
        </section>
      )}

      {step === 4 && files.length > 0 && (
        <section className="env-place">
          <aside className="card card-pad env-place-side">
            <h2 className="h3">Đặt ô ký cho từng người</h2>
            <p className="tiny">Chọn người, rồi bấm vào chỗ cần ký trên file để thêm ô. Kéo ô để di chuyển, kéo góc để đổi cỡ.</p>
            <ul className="env-pick">
              {signers.map((s, i) => {
                const here = s.boxes.filter((b) => (b.doc ?? 0) === fileIdx).length;
                return (
                  <li key={s.key}>
                    <button type="button" className={active === s.key ? "on" : ""} style={{ ["--c" as string]: color(i) }} onClick={() => setActive(s.key)}>
                      <span className="env-step">{i + 1}</span>
                      <span className="env-pick-name">
                        {withParty(s.name, s.party)}
                        <small>
                          {here ? `${here} ô ở file này` : "Chưa có ô ở file này"}, {s.method === "digital" ? "USB Token" : "OTP"}
                        </small>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="env-nav">
              <button type="button" className="btn btn-ghost" onClick={() => setStep(3)}>
                Quay lại
              </button>
              <button type="button" className="btn btn-primary" disabled={!step4Ok} onClick={() => setStep(5)}>
                Tiếp: xem lại
              </button>
            </div>
            {!step4Ok && <p className="env-err">Mỗi người cần ít nhất một ô ký, và file nào cũng cần có người ký.</p>}
          </aside>
          <div className="env-place-doc">
            {files.length > 1 && (
              <div className="env-filetabs" role="tablist" aria-label="File">
                {files.map((f, i) => (
                  <button key={f.publicId} type="button" role="tab" aria-selected={fileIdx === i} className={fileIdx === i ? "on" : ""} onClick={() => setFileIdx(i)}>
                    {!fileHasBox[i] && <span className="env-dot-warn" aria-label="Chưa có ô ký" />}
                    {i + 1}. {f.title}
                  </button>
                ))}
              </div>
            )}
            <PdfPages
              key={files[fileIdx].publicId}
              url={`/api/v1/documents/${files[fileIdx].publicId}/file`}
              boxes={boxes}
              selected={selectedBox}
              onSelect={setSelectedBox}
              onChange={changeBox}
              onRemove={removeBox}
              onPageClick={addBox}
              onLoaded={(n) => setNumPages((m) => ({ ...m, [fileIdx]: n }))}
              maxWidth={760}
              scrollToBoxes
            />
          </div>
        </section>
      )}

      {step === 5 && (
        <section className="card card-pad env-review">
          <h2 className="h3">Xem lại trước khi gửi</h2>
          <dl>
            {signers.length > 1 && (
              <div>
                <dt>Trình tự ký</dt>
                <dd>{mode === "parallel" ? "Ký cùng lúc, ai ký trước cũng được" : "Ký lần lượt theo thứ tự"}</dd>
              </div>
            )}
            <div>
              <dt>Văn bản</dt>
              <dd>
                {typeInfo.label}: {title}
              </dd>
            </div>
            <div>
              <dt>Số</dt>
              <dd>{autoNumber ? `Tự đánh (${typeInfo.prefix}-${new Date().getFullYear()}-xxxx)` : docNumber}</dd>
            </div>
            {counterparty && (
              <div>
                <dt>Đối tác</dt>
                <dd>{counterparty}</dd>
              </div>
            )}
            {contract && valueNum != null && (
              <div>
                <dt>Giá trị</dt>
                <dd>{vnd(valueNum)}</dd>
              </div>
            )}
            <div>
              <dt>File</dt>
              <dd>{files.map((f) => f.title).join(", ")}</dd>
            </div>
            <div>
              <dt>Hạn ký</dt>
              <dd>{days} ngày</dd>
            </div>
            <div>
              <dt>Mã QR xác minh</dt>
              <dd>{stamp ? "Có, in lên file trước khi ký" : "Không in"}</dd>
            </div>
          </dl>
          <ol className="env-review-list">
            {signers.map((s, i) => (
              <li key={s.key} style={{ ["--c" as string]: color(i) }}>
                <span className="env-step">{i + 1}</span>
                <div>
                  <strong>{withParty(s.name, s.party)}</strong> <span className="muted">{s.email}</span>
                  {s.forOrg && (
                    <div className="tiny">
                      {[s.jobTitle, s.org, s.taxCode && `MST ${s.taxCode}`].filter(Boolean).join(", ")}
                    </div>
                  )}
                  <div className="tiny">
                    {METHOD_LABEL[s.method]}, {s.boxes.length} ô ký
                  </div>
                </div>
              </li>
            ))}
          </ol>
          {cc.some((c) => c.email.trim()) && (
            <p className="tiny">
              Bản sao gửi tới:{" "}
              {cc
                .filter((c) => c.email.trim())
                .map((c) => c.name || c.email)
                .join(", ")}
            </p>
          )}
          <p className="tiny">PDFSign gửi email mời người thứ nhất ngay khi bạn bấm gửi. Ký xong người này mới đến người tiếp theo. Bạn nhận email khi mỗi người ký và khi tất cả ký xong.</p>
          {error && (
            <div className="error">
              {error.msg} {error.upgrade && <Link to="/settings">Nâng cấp Pro</Link>}
            </div>
          )}
          <div className="env-nav">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(4)}>
              Quay lại
            </button>
            <button type="button" className="btn btn-primary" disabled={sending} onClick={() => void send()}>
              {sending ? "Đang gửi…" : `Gửi cho ${signers.length} người ký`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
