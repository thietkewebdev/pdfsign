import { $, invoke, listen, dialog, opener, toast, errText, fileName, renderPdfToDataUrl } from "./api.js";
import { Viewer } from "./viewer.js";
import { state } from "./state.js";
import { refreshSelect } from "./select.js";

/** Queue rows: { path, pages, size, signatures, error, status, result }.
 *  status: idle | signing | ok | err | skip */
const files = [];
const rows = new Map(); // path -> <li>
let active = -1;
let viewer;
let pageMode = "one"; // one | every
let filter = "all";
let running = false;
const previewCache = new Map();

const ICON = {
  doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 10 17.5 19 7"/></svg>',
  err: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 7v6M12 17v.5"/></svg>',
  skip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M7 12h10"/></svg>',
};

const nf = new Intl.NumberFormat("vi-VN");

function sizeText(bytes) {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0).replace(".", ",")} MB`;
}

function durationText(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  return `${m} phút ${String(s % 60).padStart(2, "0")} giây`;
}

function setStatus(text, kind = "") {
  const el = $("sign-status");
  el.textContent = text;
  el.className = `status ${kind}`;
}

function currentTemplate() {
  return state.templates.find((t) => t.id === $("template-select").value) || state.templates[0];
}

function selectedCert() {
  return state.certs.find((x) => x.serial === $("cert-select").value) || null;
}

async function boxImage(b) {
  const tpl = currentTemplate();
  if (!tpl || !viewer) return null;
  const pts = viewer.pointsOf(b);
  const key = `${tpl.id}|${JSON.stringify(tpl)}|${Math.round(pts.w)}x${Math.round(pts.h)}|${selectedCert()?.serial || ""}`;
  if (!previewCache.has(key)) {
    previewCache.set(
      key,
      invoke("template_preview", { template: tpl, width: pts.w, height: pts.h, signer: selectedCert()?.displayName || null })
        .then((bytes) => renderPdfToDataUrl(bytes, 2))
        .catch(() => null),
    );
  }
  return previewCache.get(key);
}

function redrawBoxes() {
  if (viewer?.doc && viewer.boxes?.length) viewer.drawBoxes();
}

/* ---------- queue ---------- */

/** Errors come as "CODE: câu tiếng Việt"; the code is for the app, the sentence for people. */
const plainError = (s) => String(s || "").replace(/^[A-Z][A-Z_]+: /, "");

function metaText(f) {
  if (f.status === "err" || f.status === "skip") return plainError(f.result?.error || f.error) || "Chưa ký";
  if (f.status === "ok") {
    const r = f.result;
    const warn = r.warnings?.length ? ` · ${r.warnings.length} cảnh báo` : "";
    return `Đã ký · ${r.level}${r.millis ? ` · ${(r.millis / 1000).toFixed(1).replace(".", ",")} giây` : ""}${warn}`;
  }
  if (f.status === "signing") return "Đang ký…";
  if (f.error) return "Không đọc được file này";
  const parts = [];
  if (f.pages) parts.push(`${nf.format(f.pages)} trang`);
  if (f.size) parts.push(sizeText(f.size));
  if (f.signatures) parts.push(`đã có ${f.signatures} chữ ký`);
  return parts.join(" · ");
}

function paintRow(f) {
  const li = rows.get(f.path);
  if (!li) return;
  const i = files.indexOf(f);
  li.className = `q-row is-${f.status}${i === active ? " active" : ""}${f.error ? " is-bad" : ""}`;
  li.querySelector(".q-ico").innerHTML =
    f.status === "signing" ? '<span class="spin"></span>' : ICON[f.status === "idle" ? "doc" : f.status] || ICON.doc;
  li.querySelector(".q-meta").textContent = metaText(f);
  li.querySelector(".q-meta").title = f.result?.warnings?.join("\n") || f.result?.error || "";
  const acts = li.querySelector(".q-acts");
  acts.innerHTML = "";
  if (f.status === "ok" && f.result?.output) {
    const out = f.result.output;
    acts.append(
      rowBtn("Mở", () => opener.openPath(out)),
      rowBtn("Xác minh", () => window.dispatchEvent(new CustomEvent("verify-file", { detail: out }))),
    );
  } else if (!running) {
    const x = rowBtn("×", () => removeFile(f), "Bỏ file này");
    x.classList.add("q-x");
    acts.append(x);
  }
  const hide = (filter === "ok" && f.status !== "ok") || (filter === "err" && f.status !== "err" && f.status !== "skip");
  li.hidden = hide;
}

function rowBtn(text, onClick, title) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  if (title) b.title = title;
  b.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  return b;
}

function makeRow(f, animate) {
  const li = document.createElement("li");
  li.innerHTML = '<span class="q-ico"></span><div class="q-text"><b></b><span class="q-meta"></span></div><span class="q-acts"></span>';
  const name = li.querySelector("b");
  name.textContent = fileName(f.path);
  name.title = f.path;
  li.onclick = () => showFile(files.indexOf(f));
  if (animate) li.classList.add("enter");
  rows.set(f.path, li);
  return li;
}

function renderFiles(newOnes = []) {
  const ul = $("file-list");
  if (!newOnes.length) {
    ul.innerHTML = "";
    rows.clear();
    const frag = document.createDocumentFragment();
    files.forEach((f) => frag.append(makeRow(f, false)));
    ul.append(frag);
  } else {
    const frag = document.createDocumentFragment();
    // Stagger only short batches: a few hundred animated rows would just be noise.
    newOnes.forEach((f, k) => {
      const li = makeRow(f, newOnes.length <= 24);
      li.style.animationDelay = `${Math.min(k, 12) * 22}ms`;
      frag.append(li);
    });
    ul.append(frag);
  }
  files.forEach(paintRow);
  summarize();
}

function summarize() {
  const n = files.length;
  $("drop-files").hidden = n > 0;
  $("clear-files").hidden = n === 0 || running;
  const count = $("file-count");
  count.hidden = n === 0;
  count.textContent = nf.format(n);
  const pages = files.reduce((s, f) => s + (f.pages || 0), 0);
  const bytes = files.reduce((s, f) => s + (f.size || 0), 0);
  const foot = $("queue-foot");
  foot.hidden = n === 0;
  foot.textContent = n ? `${nf.format(n)} file · ${nf.format(pages)} trang${bytes ? " · " + sizeText(bytes) : ""}` : "";
  const ok = files.filter((f) => f.status === "ok").length;
  const bad = files.filter((f) => f.status === "err" || f.status === "skip").length;
  $("queue-filter").hidden = ok + bad === 0;
  $("count-ok").textContent = nf.format(ok);
  $("count-err").textContent = nf.format(bad);
  updateReady();
}

function removeFile(f) {
  const i = files.indexOf(f);
  if (i < 0) return;
  files.splice(i, 1);
  rows.get(f.path)?.remove();
  rows.delete(f.path);
  if (i === active) {
    active = -1;
    if (files.length) showFile(Math.min(i, files.length - 1));
    else resetViewer();
  } else if (i < active) active--;
  summarize();
}

function clearFiles() {
  files.length = 0;
  rows.clear();
  active = -1;
  filter = "all";
  syncFilter();
  $("file-list").innerHTML = "";
  resetViewer();
  viewer.clearBoxes();
  setStatus("");
  summarize();
}

function resetViewer() {
  if (viewer?.doc) {
    viewer.doc.destroy();
    viewer.doc = null;
  }
  $("viewer").innerHTML = `
    <div class="empty-state">
      <div class="empty-art" aria-hidden="true"><i></i><i></i><i></i></div>
      <strong>Thêm PDF để bắt đầu</strong>
      <span>Kéo file hoặc cả thư mục vào cửa sổ này. Sau đó kéo chuột trên trang để đặt ô chữ ký.</span>
      <div class="row">
        <button type="button" class="primary" data-act="files">Chọn file PDF</button>
        <button type="button" data-act="folder">Chọn thư mục</button>
      </div>
    </div>`;
  $("viewer").querySelector('[data-act="files"]').onclick = () => addFiles().catch(showErr);
  $("viewer").querySelector('[data-act="folder"]').onclick = () => addFolder().catch(showErr);
  $("viewer-file").textContent = "Chưa mở tài liệu";
  $("page-label").textContent = "—";
  $("prev-page").disabled = true;
  $("next-page").disabled = true;
  const rail = $("thumb-rail");
  rail.hidden = true;
  rail.innerHTML = "";
}

const showErr = (e) => {
  setStatus(errText(e), "err");
  toast(errText(e), 5000);
};

async function showFile(i) {
  if (i < 0 || i >= files.length) return;
  const prev = files[active];
  active = i;
  if (prev) paintRow(prev);
  const f = files[i];
  paintRow(f);
  // After signing, look at the signed copy.
  const path = f.status === "ok" && f.result?.output ? f.result.output : f.path;
  $("viewer").classList.add("loading");
  try {
    const bytes = await invoke("read_pdf", { path });
    if (files[active] !== f) return;
    const keep = viewer.boxes;
    await viewer.load(bytes);
    viewer.boxes = keep;
    viewer.drawBoxes();
    $("viewer-file").textContent = fileName(path);
    $("viewer-file").title = path;
    renderBoxes(viewer.boxes);
  } catch (e) {
    showErr(e);
  } finally {
    $("viewer").classList.remove("loading");
  }
}

async function addFiles(paths) {
  let list = paths;
  if (!list) {
    const picked = await dialog.open({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!picked) return;
    list = Array.isArray(picked) ? picked : [picked];
  }
  await addPaths(list);
}

async function addFolder() {
  const dir = await dialog.open({ directory: true });
  if (dir) await addPaths([dir]);
}

/** Files and folders (dropped or picked): folders contribute every PDF inside them. */
async function addPaths(list) {
  if (running) return;
  const pdfs = [];
  for (const p of list) {
    if (String(p).toLowerCase().endsWith(".pdf")) pdfs.push(p);
    else pdfs.push(...(await invoke("list_pdfs", { dir: p, recursive: true }).catch(() => [])));
  }
  const fresh = [...new Set(pdfs)].filter((p) => !files.some((f) => f.path === p));
  if (!fresh.length) {
    toast(pdfs.length ? "Các file này đã có trong danh sách" : "Không thấy file PDF nào", 3000);
    return;
  }
  setStatus(`Đang đọc ${nf.format(fresh.length)} file…`);
  const added = [];
  for (let k = 0; k < fresh.length; k += 40) {
    const infos = await invoke("inspect_files", { paths: fresh.slice(k, k + 40) });
    const batch = infos.map((x) => ({ ...x, status: "idle", result: null }));
    files.push(...batch);
    added.push(...batch);
    renderFiles(batch);
  }
  setStatus("");
  const unreadable = added.filter((f) => f.error).length;
  toast(
    `Đã thêm ${nf.format(added.length)} file${unreadable ? `, ${unreadable} file không đọc được` : ""}`,
    unreadable ? 5000 : 2500,
  );
  if (active < 0 && files.length) await showFile(0);
}

/* ---------- boxes / page mode ---------- */

function renderBoxes(boxes) {
  const ul = $("box-list");
  ul.innerHTML = "";
  boxes.forEach((b, i) => {
    const li = document.createElement("li");
    const every = pageMode === "every" && i === 0;
    const lastRule = !every && $("last-page-rule").checked && viewer.numPages && b.page === viewer.numPages;
    const span = document.createElement("span");
    span.textContent = every ? `Ô ${i + 1} · mọi trang` : `Ô ${i + 1} · trang ${lastRule ? "cuối" : b.page}`;
    const go = document.createElement("button");
    go.className = "x";
    go.textContent = "↗";
    go.title = "Đi tới trang";
    go.onclick = () => viewer.goto(b.page);
    const x = document.createElement("button");
    x.className = "x";
    x.textContent = "×";
    x.title = "Xóa ô này";
    x.onclick = () => viewer.removeBox(b.id);
    li.append(span, go, x);
    ul.append(li);
  });
  if (!boxes.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = files.length ? "Kéo chuột trên trang để đặt ô chữ ký" : "Thêm file rồi kéo chuột trên trang để đặt ô";
    ul.append(li);
  }
  $("last-page-wrap").hidden = pageMode === "every" || !boxes.length;
  updateReady();
}

function setPageMode(mode) {
  pageMode = mode;
  document.querySelectorAll("#page-mode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  $("page-mode-hint").textContent =
    mode === "every"
      ? "Token ký một lần cho mỗi file. Hình chữ ký hiện ở cùng vị trí trên tất cả các trang."
      : "Hình chữ ký hiện ở trang bạn đặt ô. Đặt nhiều ô nếu cần nhiều chữ ký.";
  if (viewer) {
    viewer.everyPage = mode === "every";
    viewer.drawBoxes();
    renderBoxes(viewer.boxes);
  }
}

/* ---------- readiness ---------- */

function updateReady() {
  const hasToken = !!($("token-select").value && $("cert-select").value);
  const signable = files.filter((f) => !f.error && f.status !== "ok");
  const boxes = viewer?.boxes?.length || 0;
  const items = [
    [files.length > 0, files.length ? `${nf.format(signable.length)} file sẵn sàng ký` : "Chưa có file"],
    [boxes > 0, boxes ? (pageMode === "every" ? "Hình chữ ký trên mọi trang" : `${boxes} ô chữ ký`) : "Chưa đặt ô: chữ ký sẽ không hiện hình", boxes ? "" : "soft"],
    [hasToken, hasToken ? selectedCert()?.displayName || "Đã chọn chứng thư" : "Chưa thấy USB Token"],
  ];
  const ul = $("ready-list");
  ul.innerHTML = "";
  for (const [ok, text, cls] of items) {
    const li = document.createElement("li");
    li.className = `${ok ? "ok" : "todo"} ${cls || ""}`;
    li.textContent = text;
    ul.append(li);
  }
  const btn = $("sign-btn");
  btn.disabled = running || !(signable.length && hasToken);
  btn.textContent = signable.length > 1 ? `Ký ${nf.format(signable.length)} file` : "Ký số";
  $("adv-sum").textContent = `${$("level-select").value}${$("reason").value ? " · " + $("reason").value : ""}`;
}

/* ---------- token ---------- */

function paintTokenCard(kind, title, sub) {
  $("token-dot").className = `token-dot ${kind}`;
  $("token-card-title").textContent = title;
  $("token-card-sub").textContent = sub;
}

export async function scanTokens() {
  $("scan-tokens").disabled = true;
  paintTokenCard("busy", "Đang dò token…", "Chờ một chút");
  try {
    state.modules = await invoke("list_tokens", { extraModule: state.extraModule || null });
  } finally {
    $("scan-tokens").disabled = false;
  }
  const sel = $("token-select");
  sel.innerHTML = "";
  for (const m of state.modules) {
    for (const s of m.slots) {
      const opt = document.createElement("option");
      opt.value = JSON.stringify({ module: m.path, slot: s.index });
      opt.textContent = `${s.label || "Token"} · ${m.vendor || fileName(m.path)}${s.pinLocked ? " · PIN BỊ KHÓA" : s.pinFinalTry ? " · còn 1 lần PIN" : ""}`;
      if (state.settings.lastModule === m.path && state.settings.lastSlot === s.index) opt.selected = true;
      sel.append(opt);
    }
  }
  const found = sel.options.length > 0;
  sel.disabled = !found;
  if (!found) {
    sel.innerHTML = "<option value=''>Không tìm thấy token</option>";
    paintTokenCard(
      "off",
      "Chưa thấy USB Token",
      state.modules.length ? "Cắm token rồi bấm để dò lại" : "Chưa cài driver của token",
    );
    $("cert-select").innerHTML = "<option value=''>—</option>";
    $("cert-select").disabled = true;
    state.certs = [];
    refreshSelect(sel);
    refreshSelect($("cert-select"));
    updateReady();
    return;
  }
  refreshSelect(sel);
  await loadCerts();
}

async function loadCerts() {
  const v = $("token-select").value;
  if (!v) return;
  const { module, slot } = JSON.parse(v);
  const sel = $("cert-select");
  try {
    state.certs = await invoke("list_certs", { module, slot });
  } catch (e) {
    paintTokenCard("off", "Không đọc được token", errText(e));
    setStatus(`${e.code || ""} ${errText(e)}`, "err");
    return;
  }
  sel.innerHTML = "";
  for (const c of state.certs) {
    const opt = document.createElement("option");
    opt.value = c.serial;
    opt.disabled = !c.validNow || c.isCa;
    const note = c.isCa ? " (CA)" : c.validNow ? "" : " (hết hạn)";
    opt.textContent = `${c.displayName} · ${c.validTo}${note}`;
    if (c.serial === state.settings.lastCertSerial && !opt.disabled) opt.selected = true;
    sel.append(opt);
  }
  if (sel.selectedOptions[0]?.disabled) {
    const firstOk = [...sel.options].find((o) => !o.disabled);
    if (firstOk) firstOk.selected = true;
  }
  sel.disabled = !state.certs.length;
  refreshSelect(sel);
  certChanged();
}

function certChanged() {
  const c = selectedCert();
  if (c) paintTokenCard("on", c.displayName, `Chứng thư hạn đến ${c.validTo}`);
  else paintTokenCard("off", "Token chưa có chứng thư", "Bấm để dò lại");
  previewCache.clear();
  redrawBoxes();
  updateReady();
}

/* ---------- signing ---------- */

function buildJob(inputs) {
  const lastRule = $("last-page-rule").checked;
  const every = pageMode === "every" && viewer.boxes.length > 0;
  const placements = viewer.boxes.map((b, i) => ({
    // "Every page" anchors the signature itself on the last page of each file.
    page: (every && i === 0) || (lastRule && b.page === viewer.numPages) ? 0 : b.page,
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
  }));
  const level = $("level-select").value;
  const outDir = $("out-dir").value.trim();
  return {
    inputs,
    output: { kind: "folder", dir: outDir || null, suffix: $("suffix").value || "-da-ky" },
    placements,
    everyPage: every,
    level,
    tsaUrl: level === "B-B" ? null : $("tsa-select").value || null,
    reason: $("reason").value || null,
    location: $("location").value || null,
    overwrite: false,
  };
}

let pending = []; // files the PIN dialog is about to sign

function openPinModal(opts = {}) {
  pending = opts.files || files.filter((f) => !f.error && f.status !== "ok");
  const pin = $("pin");
  pin.value = "";
  pin.type = "password";
  $("pin-title").textContent = opts.title || "Nhập mã PIN";
  const c = selectedCert();
  $("pin-sub").textContent = `Ký ${pending.length > 1 ? nf.format(pending.length) + " file" : fileName(pending[0]?.path || "tài liệu")} bằng chứng thư ${c?.displayName || ""}`.trim();
  $("pin-confirm").textContent = pending.length > 1 ? `Ký ${nf.format(pending.length)} file` : "Ký";
  const err = $("pin-error");
  err.hidden = !opts.error;
  err.textContent = opts.error || "";
  $("pin-modal").hidden = false;
  $("pin-modal").classList.toggle("shake", !!opts.error);
  setTimeout(() => pin.focus(), 60);
}

function closePinModal() {
  $("pin-modal").hidden = true;
  $("pin").value = "";
}

const RING = 2 * Math.PI * 52;
let runTimer = null;
let lastResults = [];

function runState(kind) {
  $("run-ring").className = `run-ring ${kind}`;
}

function setRing(done, total) {
  $("run-arc").style.strokeDasharray = String(RING);
  $("run-arc").style.strokeDashoffset = String(RING * (1 - done / Math.max(total, 1)));
  $("run-done").textContent = nf.format(done);
  $("run-total").textContent = `/ ${nf.format(total)}`;
}

function runActions(buttons) {
  const box = $("run-actions");
  box.innerHTML = "";
  for (const [text, cls, fn] of buttons) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = text;
    b.onclick = fn;
    box.append(b);
  }
}

async function doSign(pin) {
  const batch = pending.slice();
  if (!pin) {
    openPinModal({ files: batch, error: "Nhập mã PIN của token để ký." });
    return;
  }
  if (!batch.length) return;
  const { module, slot } = JSON.parse($("token-select").value);
  const byPath = new Map(batch.map((f) => [f.path, f]));
  const req = {
    job: buildJob(batch.map((f) => f.path)),
    templateId: currentTemplate()?.id || "default",
    module,
    slot,
    certSerial: $("cert-select").value,
    pin,
  };

  running = true;
  filter = "all";
  syncFilter();
  batch.forEach((f) => {
    f.status = "idle";
    f.result = null;
  });
  files.forEach(paintRow);
  summarize();
  setStatus("");

  const started = Date.now();
  let done = 0;
  let errs = 0;
  $("run-modal").hidden = false;
  runState("busy");
  $("run-title").textContent = batch.length > 1 ? `Đang ký ${nf.format(batch.length)} file` : "Đang ký";
  $("run-sub").textContent = "Giữ nguyên USB Token cho tới khi ký xong.";
  $("run-stats").hidden = false;
  $("run-errors").hidden = true;
  $("run-errs").textContent = "0";
  $("run-eta").textContent = "—";
  setRing(0, batch.length);
  runActions([
    [
      "Dừng",
      "ghost",
      (e) => {
        e.target.disabled = true;
        e.target.textContent = "Đang dừng…";
        invoke("cancel_sign").catch(() => {});
      },
    ],
  ]);
  const tick = () => {
    const ms = Date.now() - started;
    $("run-elapsed").textContent = durationText(ms);
    if (done > 0 && done < batch.length) $("run-eta").textContent = durationText((ms / done) * (batch.length - done));
  };
  tick();
  runTimer = setInterval(tick, 500);

  const offStart = await listen("sign-progress", (ev) => {
    const f = byPath.get(ev.payload.current);
    if (!f) return;
    f.status = "signing";
    paintRow(f);
    $("run-sub").textContent = fileName(f.path);
    if (batch.length > 1) rows.get(f.path)?.scrollIntoView({ block: "nearest" });
  });
  const offDone = await listen("sign-file", (ev) => {
    const r = ev.payload.result;
    const f = byPath.get(r.input);
    if (!f) return;
    f.status = r.ok ? "ok" : "err";
    f.result = r;
    done++;
    if (!r.ok) errs++;
    paintRow(f);
    setRing(done, batch.length);
    $("run-errs").textContent = nf.format(errs);
  });

  let results = null;
  let failure = null;
  try {
    results = await invoke("sign_job", { req });
  } catch (e) {
    failure = e;
  }
  clearInterval(runTimer);
  offStart?.();
  offDone?.();
  running = false;

  if (failure) {
    $("run-modal").hidden = true;
    batch.forEach((f) => {
      if (f.status === "signing") f.status = "idle";
    });
    files.forEach(paintRow);
    summarize();
    const code = failure.code || "";
    if (code.startsWith("PIN_")) {
      openPinModal({ files: batch, error: errText(failure) });
      if (code === "PIN_LOCKED") scanTokens().catch(() => {});
    } else {
      setStatus(errText(failure), "err");
      toast(errText(failure), 6000);
    }
    return;
  }

  // The result list is the source of truth (covers files skipped after a stop or a token error).
  for (const r of results) {
    const f = byPath.get(r.input);
    if (!f) continue;
    f.result = r;
    f.status = r.ok ? "ok" : r.signatures === 0 && /dừng|bỏ qua/.test(r.error || "") ? "skip" : "err";
  }
  lastResults = results;
  files.forEach(paintRow);
  summarize();
  finishRun(batch, results, Date.now() - started);
  state.settings = await invoke("get_settings").catch(() => state.settings);
  if (files[active]?.status === "ok") showFile(active);
}

function finishRun(batch, results, ms) {
  const ok = results.filter((r) => r.ok);
  const bad = results.filter((r) => !r.ok);
  const all = bad.length === 0;
  setRing(ok.length, results.length);
  runState(all ? "done" : ok.length ? "partial" : "failed");
  $("run-title").textContent = all
    ? results.length > 1
      ? `Đã ký xong ${nf.format(ok.length)} file`
      : "Đã ký xong"
    : `Đã ký ${nf.format(ok.length)} trên ${nf.format(results.length)} file`;
  const perFile = ok.length && ms / ok.length >= 100 ? ` (${(ms / 1000 / ok.length).toFixed(1).replace(".", ",")} giây mỗi file)` : "";
  $("run-sub").textContent = all
    ? `Mất ${durationText(ms)}${results.length > 1 ? perFile : ""}. File đã ký nằm ${$("out-dir").value ? "trong thư mục bạn chọn" : "cạnh file gốc"}.`
    : `${nf.format(bad.length)} file chưa ký được. Xem lý do bên dưới rồi ký lại riêng các file này.`;
  $("run-stats").hidden = true;
  const ul = $("run-errors");
  ul.hidden = all;
  ul.innerHTML = "";
  bad.slice(0, 4).forEach((r) => {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = fileName(r.input);
    const s = document.createElement("span");
    s.textContent = plainError(r.error) || "Lỗi không rõ";
    li.append(b, s);
    ul.append(li);
  });
  if (bad.length > 4) {
    const li = document.createElement("li");
    li.className = "more";
    li.textContent = `và ${nf.format(bad.length - 4)} file khác, xem ở danh sách bên trái (lọc "Chưa ký")`;
    ul.append(li);
  }
  const close = () => {
    $("run-modal").hidden = true;
    if (bad.length) {
      filter = "err";
      syncFilter();
      files.forEach(paintRow);
    }
  };
  const buttons = [];
  if (ok.length) buttons.push(["Mở thư mục", "ghost", () => opener.revealItemInDir(ok[0].output)]);
  if (results.length > 1) buttons.push(["Lưu báo cáo", "ghost", saveReport]);
  if (bad.length) {
    buttons.push([
      `Ký lại ${nf.format(bad.length)} file lỗi`,
      "primary",
      () => {
        close();
        openPinModal({ files: batch.filter((f) => f.status !== "ok") });
      },
    ]);
  }
  buttons.push(["Xong", bad.length ? "ghost" : "primary", close]);
  runActions(buttons);
}

async function saveReport() {
  try {
    const path = await window.__TAURI__.dialog.save({
      defaultPath: `bao-cao-ky-so-${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: "CSV (mở bằng Excel)", extensions: ["csv"] }],
    });
    if (!path) return;
    await invoke("save_report", { path, results: lastResults });
    toast("Đã lưu báo cáo", 2500);
  } catch (e) {
    toast(errText(e), 5000);
  }
}

function syncFilter() {
  document.querySelectorAll("#queue-filter button").forEach((b) => b.classList.toggle("active", b.dataset.filter === filter));
}

/* ---------- settings-driven selects ---------- */

export function refreshTemplates() {
  const sel = $("template-select");
  const keep = sel.value || state.settings.templateId;
  sel.innerHTML = "";
  for (const t of state.templates) {
    const opt = document.createElement("option");
    opt.value = t.id;
    opt.textContent = t.name;
    if (t.id === keep) opt.selected = true;
    sel.append(opt);
  }
  refreshSelect(sel);
  previewCache.clear();
  redrawBoxes();
}

export function refreshTsas() {
  const sel = $("tsa-select");
  sel.innerHTML = "";
  for (const t of state.settings.tsas.filter((x) => x.enabled)) {
    const opt = document.createElement("option");
    opt.value = t.url;
    opt.textContent = `${t.name}`;
    if (t.url === state.settings.tsaUrl) opt.selected = true;
    sel.append(opt);
  }
  $("level-select").value = state.settings.level;
  $("suffix").value = state.settings.outputSuffix;
  $("location").value = $("location").value || state.settings.location || "";
  $("out-dir").value = state.settings.outputDir || "";
  refreshSelect(sel);
  refreshSelect($("level-select"));
  syncTsaEnabled();
}

function syncTsaEnabled() {
  $("tsa-select").disabled = $("level-select").value === "B-B";
  refreshSelect($("tsa-select"));
  updateReady();
}

/* ---------- init ---------- */

export function initSign() {
  viewer = new Viewer($("viewer"), {
    onChange: renderBoxes,
    onPage: (n, total) => {
      $("page-label").textContent = `${n} / ${total}`;
      $("prev-page").disabled = n <= 1;
      $("next-page").disabled = n >= total;
    },
    boxLabel: (b, i) => (pageMode === "every" && i === 0 ? "Mọi trang" : `Chữ ký ${i + 1}`),
    boxImage,
    thumbRail: $("thumb-rail"),
  });
  resetViewer();
  setPageMode("one");
  renderBoxes([]);

  const drop = $("drop-files");
  drop.onclick = () => addFiles().catch(showErr);
  drop.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      addFiles().catch(showErr);
    }
  };
  $("add-files").onclick = () => addFiles().catch(showErr);
  $("add-folder").onclick = () => addFolder().catch(showErr);
  $("clear-files").onclick = clearFiles;
  document.querySelectorAll("#queue-filter button").forEach((b) => {
    b.onclick = () => {
      filter = b.dataset.filter;
      syncFilter();
      files.forEach(paintRow);
      $("file-list").scrollTop = 0;
    };
  });
  document.querySelectorAll("#page-mode button").forEach((b) => (b.onclick = () => setPageMode(b.dataset.mode)));

  $("prev-page").onclick = () => viewer.goto(viewer.pageNum - 1);
  $("next-page").onclick = () => viewer.goto(viewer.pageNum + 1);
  $("zoom-in").onclick = () => viewer.zoomBy(0.15);
  $("zoom-out").onclick = () => viewer.zoomBy(-0.15);
  $("zoom-fit").onclick = () => viewer.fitToWidth();

  $("scan-tokens").onclick = () => scanTokens().catch(showErr);
  $("token-card").onclick = () => scanTokens().catch(showErr);
  $("pick-module").onclick = async () => {
    const p = await dialog.open({ multiple: false, filters: [{ name: "PKCS#11", extensions: ["dll", "so", "dylib"] }] });
    if (!p) return;
    state.extraModule = p;
    // Remember it, so the compact window opened from the web finds this token too.
    state.settings = { ...state.settings, lastModule: p };
    await invoke("save_settings", { settings: state.settings }).catch(() => {});
    await scanTokens();
  };
  $("token-select").onchange = loadCerts;
  $("cert-select").onchange = certChanged;
  $("template-select").onchange = () => {
    previewCache.clear();
    viewer.drawBoxes();
  };
  $("level-select").onchange = syncTsaEnabled;
  $("reason").oninput = updateReady;
  $("last-page-rule").onchange = () => renderBoxes(viewer.boxes);
  $("pick-out-dir").onclick = async () => {
    const d = await dialog.open({ directory: true });
    if (d) $("out-dir").value = d;
  };

  $("sign-btn").onclick = () => {
    if (!$("sign-btn").disabled) openPinModal();
  };
  $("pin-cancel").onclick = closePinModal;
  const confirmPin = () => {
    const pin = $("pin").value;
    closePinModal();
    doSign(pin);
  };
  $("pin-confirm").onclick = confirmPin;
  $("pin-eye").onclick = () => {
    $("pin").type = $("pin").type === "password" ? "text" : "password";
    $("pin").focus();
  };
  $("pin").onkeydown = (e) => {
    if (e.key === "Enter") confirmPin();
    if (e.key === "Escape") closePinModal();
  };
  $("pin-modal").addEventListener("click", (e) => {
    if (e.target === $("pin-modal")) closePinModal();
  });
  $("pin-modal").addEventListener("animationend", () => $("pin-modal").classList.remove("shake"));

  // Files and folders dropped anywhere on the window (Tauri gives real paths).
  const veil = $("drop-veil");
  try {
    const webview = window.__TAURI__?.webview?.getCurrentWebview?.();
    webview?.onDragDropEvent?.((event) => {
      const p = event.payload;
      const onSign = $("view-sign").classList.contains("active");
      if (p?.type === "enter" || p?.type === "over") veil.hidden = !onSign || running;
      else veil.hidden = true;
      if (p?.type === "drop" && p.paths?.length && onSign) addPaths(p.paths).catch(showErr);
    });
  } catch (_) {
    /* browser demo */
  }

  let resizeTimer;
  let lastWidth = 0;
  new ResizeObserver(() => {
    const w = $("viewer").clientWidth;
    if (!viewer.doc || Math.abs(w - lastWidth) < 8) return;
    lastWidth = w;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => viewer.render(), 150);
  }).observe($("viewer"));

  // Keyboard shortcuts and the browser demo use these.
  window.__pdfsignSign = { addFiles, addPaths, openPinModal, doSign, files, getViewer: () => viewer, setPageMode, redrawBoxes, scanTokens, finishRun };
  summarize();
}
