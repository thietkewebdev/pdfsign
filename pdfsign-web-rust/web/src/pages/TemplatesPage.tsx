import { useEffect, useMemo, useRef, useState } from "react";
import StampPreview from "../components/StampPreview";
import SignaturePad from "../components/SignaturePad";
import { prepareStampImage } from "../imageTools";
import {
  deleteTemplate,
  deleteTemplateImage,
  LAYOUTS,
  listTemplates,
  PLACEHOLDERS,
  SavedTemplate,
  saveTemplate,
  StampConfig,
  TemplateList,
  uploadTemplateImage,
} from "../stamp";
import { useToast } from "../toast";

type Slot = "seal" | "signature";

const COLORS = ["#e11d48", "#1d4ed8", "#047857", "#b45309", "#111827"];

function imageUrl(t: SavedTemplate, slot: Slot) {
  return `/api/v1/templates/${t.id}/image/${slot}?v=${encodeURIComponent(t.updatedAt)}`;
}

export default function TemplatesPage() {
  const [data, setData] = useState<TemplateList | null>(null);
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<StampConfig | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();

  async function reload(selectId?: string) {
    const d = await listTemplates();
    setData(d);
    const pick = selectId ?? (selected && selected !== "new" ? selected : d.templates[0]?.id);
    const t = d.templates.find((x) => x.id === pick);
    if (t) {
      setSelected(t.id);
      setDraft(t.config);
      setName(t.name);
    } else if (!d.templates.length) {
      startNew(d.presets[0], d);
    }
  }

  useEffect(() => {
    reload().catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const current = data?.templates.find((t) => t.id === selected) || null;
  const dirty = useMemo(() => {
    if (selected === "new") return true;
    if (!current || !draft) return false;
    return name !== current.name || JSON.stringify(draft) !== JSON.stringify(current.config);
  }, [current, draft, name, selected]);

  function startNew(preset: StampConfig, d = data) {
    setSelected("new");
    setDraft({ ...preset, id: "", name: "" });
    setName(`Mẫu ${(d?.templates.length ?? 0) + 1}`);
  }

  function pick(t: SavedTemplate) {
    if (dirty && !window.confirm("Bỏ các thay đổi chưa lưu?")) return;
    setSelected(t.id);
    setDraft(t.config);
    setName(t.name);
  }

  async function save(extra: { isDefault?: boolean } = {}, quiet = false) {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      const t = await saveTemplate(selected === "new" ? null : selected, { name, config: draft, ...extra });
      await reload(t.id);
      if (!quiet) toast.push("Đã lưu mẫu chữ ký", "ok");
      return t;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lỗi");
    } finally {
      setSaving(false);
    }
  }

  /** Images need a saved template: a new one is created silently on the first image. */
  async function ensureSaved(): Promise<SavedTemplate | null> {
    if (current && selected !== "new") return current;
    return (await save({}, true)) || null;
  }

  async function remove() {
    if (!current || !window.confirm(`Xóa mẫu "${current.name}"? Ảnh dấu và chữ ký tay của mẫu cũng bị xóa.`)) return;
    await deleteTemplate(current.id);
    setSelected(null);
    await reload();
    toast.push("Đã xóa mẫu", "ok");
  }

  if (!data || !draft) {
    return (
      <div>
        <div className="page-head">
          <h1 className="h1">Mẫu chữ ký</h1>
        </div>
        {error ? <div className="error">{error}</div> : <div className="skeleton" style={{ height: 320 }} />}
      </div>
    );
  }

  return (
    <div>
      <div className="page-head page-head-row">
        <div>
          <h1 className="h1">Mẫu chữ ký</h1>
          <p className="lead">Hình chữ ký hiện trên PDF khi ký. Xem trước dưới đây là đúng hình sẽ ký.</p>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      <div className="tpl-layout">
        <aside className="tpl-list">
          {data.templates.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`tpl-item ${selected === t.id ? "active" : ""}`}
              onClick={() => pick(t)}
            >
              <StampPreview
                req={{ templateId: t.id, width: 220, height: 70 }}
                cacheBust={t.updatedAt}
                scale={1.4}
                debounceMs={0}
                className="tpl-thumb"
              />
              <span className="tpl-item-name">
                {t.name}
                {t.isDefault && <span className="badge badge-ok">Mặc định</span>}
              </span>
            </button>
          ))}
          <div className="tpl-new">
            <div className="tiny" style={{ marginBottom: 6 }}>Tạo mẫu mới từ</div>
            {data.presets.map((p) => (
              <button key={p.id} type="button" className="btn btn-ghost btn-sm" onClick={() => startNew(p)}>
                + {p.name}
              </button>
            ))}
          </div>
        </aside>

        <section className="card card-pad tpl-editor">
          <div className="tpl-preview-pane">
            <div className="tiny">Xem trước</div>
            <div className="tpl-preview-paper">
              <StampPreview
                req={{
                  config: draft,
                  templateId: current?.id,
                  width: 240,
                  height: 80,
                }}
                cacheBust={current?.updatedAt}
                className="tpl-preview-img"
              />
            </div>
            <div className="tpl-preview-initials">
              <div className="tiny">Ô ký nháy</div>
              <div className="tpl-preview-paper small">
                <StampPreview
                  req={{ config: draft, templateId: current?.id, width: 96, height: 32, initials: true }}
                  cacheBust={current?.updatedAt}
                  className="tpl-preview-img"
                />
              </div>
            </div>
          </div>

          <div className="tpl-form">
            <div className="field">
              <label htmlFor="tpl-name">Tên mẫu</label>
              <input id="tpl-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </div>

            <div className="field">
              <label>Bố cục</label>
              <div className="layout-grid">
                {LAYOUTS.map((l) => (
                  <button
                    key={l.value}
                    type="button"
                    className={`layout-opt ${draft.layout === l.value ? "active" : ""}`}
                    onClick={() => setDraft({ ...draft, layout: l.value })}
                    title={l.hint}
                  >
                    <span className={`layout-ico layout-${l.value}`} aria-hidden="true">
                      <i />
                      <b />
                      <b />
                    </span>
                    {l.label}
                  </button>
                ))}
              </div>
            </div>

            <LinesEditor lines={draft.lines} onChange={(lines) => setDraft({ ...draft, lines })} />

            <div className="field-row">
              <div className="field">
                <label>Căn chữ</label>
                <div className="seg">
                  {(["left", "center"] as const).map((a) => (
                    <button key={a} type="button" className={draft.align === a ? "active" : ""} onClick={() => setDraft({ ...draft, align: a })}>
                      {a === "left" ? "Trái" : "Giữa"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label htmlFor="tpl-date">Định dạng thời gian</label>
                <select id="tpl-date" value={draft.dateFormat} onChange={(e) => setDraft({ ...draft, dateFormat: e.target.value })}>
                  {data.dateFormats.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.example}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field-row">
              <ColorField label="Màu nhấn (viền, tick)" value={draft.accentColor} onChange={(accentColor) => setDraft({ ...draft, accentColor })} />
              <ColorField label="Màu chữ" value={draft.textColor} onChange={(textColor) => setDraft({ ...draft, textColor })} />
            </div>

            <div className="field-row">
              <div className="field">
                <label>Cỡ chữ</label>
                <div className="font-size-row">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.fontSize == null}
                      onChange={(e) => setDraft({ ...draft, fontSize: e.target.checked ? null : 9 })}
                    />
                    Tự co giãn
                  </label>
                  {draft.fontSize != null && (
                    <>
                      <input
                        type="range"
                        min={5}
                        max={20}
                        step={0.5}
                        value={draft.fontSize}
                        onChange={(e) => setDraft({ ...draft, fontSize: Number(e.target.value) })}
                      />
                      <span className="tiny">{draft.fontSize}pt</span>
                    </>
                  )}
                </div>
              </div>
              <div className="field">
                <label>Trang trí</label>
                <label className="check">
                  <input type="checkbox" checked={draft.showBorder} onChange={(e) => setDraft({ ...draft, showBorder: e.target.checked })} />
                  Khung viền
                </label>
                <label className="check">
                  <input type="checkbox" checked={draft.showCheckIcon} onChange={(e) => setDraft({ ...draft, showCheckIcon: e.target.checked })} />
                  Dấu tick khi không có ảnh
                </label>
              </div>
            </div>

            <div className="field-row">
              <ImageSlot
                slot="seal"
                label="Con dấu"
                template={current}
                disabled={draft.layout === "textOnly"}
                ensureSaved={ensureSaved}
                onChange={(id) => reload(id)}
              />
              <ImageSlot
                slot="signature"
                label="Chữ ký tay"
                template={current}
                disabled={draft.layout === "textOnly"}
                allowDraw
                ensureSaved={ensureSaved}
                onChange={(id) => reload(id)}
              />
            </div>
            {draft.layout === "textOnly" && <p className="tiny">Bố cục "Chỉ chữ" không hiện ảnh. Chọn bố cục khác để dùng dấu / chữ ký tay.</p>}

            <div className="toolbar tpl-actions">
              <button className="btn btn-primary" disabled={saving || !dirty} onClick={() => void save()}>
                {saving ? "Đang lưu…" : selected === "new" ? "Tạo mẫu" : "Lưu thay đổi"}
              </button>
              {current && !current.isDefault && (
                <button className="btn btn-ghost" disabled={saving} onClick={() => void save({ isDefault: true })}>
                  Đặt làm mặc định
                </button>
              )}
              {current && (
                <button className="btn btn-ghost btn-danger" onClick={() => void remove()}>
                  Xóa mẫu
                </button>
              )}
              {dirty && selected !== "new" && <span className="tiny">Có thay đổi chưa lưu</span>}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div className="color-row">
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`swatch ${value.toLowerCase() === c ? "active" : ""}`}
            style={{ background: c }}
            onClick={() => onChange(c)}
            aria-label={c}
          />
        ))}
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Màu khác" />
      </div>
    </div>
  );
}

function LinesEditor({ lines, onChange }: { lines: string[]; onChange: (l: string[]) => void }) {
  const focused = useRef<number>(0);
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  function insert(token: string) {
    const i = Math.min(focused.current, lines.length - 1);
    if (i < 0) return onChange([token]);
    const el = refs.current[i];
    const v = lines[i];
    const at = el?.selectionStart ?? v.length;
    const next = [...lines];
    next[i] = v.slice(0, at) + token + v.slice(el?.selectionEnd ?? at);
    onChange(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  }

  return (
    <div className="field">
      <label>Dòng chữ</label>
      {lines.map((l, i) => (
        <div key={i} className="line-row">
          <input
            ref={(el) => {
              refs.current[i] = el;
            }}
            value={l}
            maxLength={120}
            onFocus={() => (focused.current = i)}
            onChange={(e) => {
              const next = [...lines];
              next[i] = e.target.value;
              onChange(next);
            }}
          />
          <button type="button" className="btn btn-ghost btn-sm" aria-label="Xóa dòng" onClick={() => onChange(lines.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <div className="chips">
        {PLACEHOLDERS.map((p) => (
          <button key={p.token} type="button" className="chip" title={p.label} onClick={() => insert(p.token)}>
            {p.label}
          </button>
        ))}
        {lines.length < 8 && (
          <button type="button" className="chip chip-add" onClick={() => onChange([...lines, ""])}>
            + Thêm dòng
          </button>
        )}
      </div>
    </div>
  );
}

function ImageSlot({
  slot,
  label,
  template,
  disabled,
  allowDraw,
  ensureSaved,
  onChange,
}: {
  slot: Slot;
  label: string;
  template: SavedTemplate | null;
  disabled?: boolean;
  allowDraw?: boolean;
  ensureSaved: () => Promise<SavedTemplate | null>;
  onChange: (templateId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [removeWhite, setRemoveWhite] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const has = template && (slot === "seal" ? template.hasSeal : template.hasSignature);

  async function upload(blob: Blob, clean: boolean) {
    setBusy(true);
    try {
      const png = clean ? await prepareStampImage(blob, removeWhite) : blob;
      const t = await ensureSaved();
      if (!t) return;
      await uploadTemplateImage(t.id, slot, png);
      onChange(t.id);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Lỗi tải ảnh", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="field">
      <label>{label}</label>
      <div className={`img-slot ${disabled ? "is-disabled" : ""}`}>
        {has && template ? (
          <img src={imageUrl(template, slot)} alt={label} />
        ) : (
          <span className="tiny">Chưa có</span>
        )}
      </div>
      <div className="toolbar" style={{ marginBottom: 0, marginTop: 8 }}>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy || disabled} onClick={() => fileRef.current?.click()}>
          {busy ? "Đang tải…" : has ? "Đổi ảnh" : "Tải ảnh"}
        </button>
        {allowDraw && (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy || disabled} onClick={() => setDrawing(true)}>
            Vẽ
          </button>
        )}
        {has && template && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={async () => {
              await deleteTemplateImage(template.id, slot);
              onChange(template.id);
            }}
          >
            Bỏ
          </button>
        )}
      </div>
      <label className="check tiny" style={{ marginTop: 6 }}>
        <input type="checkbox" checked={removeWhite} onChange={(e) => setRemoveWhite(e.target.checked)} />
        Tự xóa nền trắng
      </label>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void upload(f, true);
        }}
      />
      {drawing && (
        <SignaturePad
          onCancel={() => setDrawing(false)}
          onSave={(png) => {
            setDrawing(false);
            void upload(png, false);
          }}
        />
      )}
    </div>
  );
}
