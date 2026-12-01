import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, Doc, documentStatusLabel, formatRemaining, uploadPdf } from "../api";
import { useToast } from "../toast";

export default function DocumentsPage() {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [retentionLabel, setRetentionLabel] = useState("Tự xóa sau 2 ngày");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "today" | "week">("all");
  const [drag, setDrag] = useState(false);
  const [pageDrag, setPageDrag] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [keeps, setKeeps] = useState(false);
  const [removing, setRemoving] = useState<Doc | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const toast = useToast();

  const PAGE = 50;
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [more, setMore] = useState(false);
  const [term, setTerm] = useState("");
  const seq = useRef(0);

  // Search and date filter run on the server; the list loads 50 at a time.
  async function load(offset: number) {
    const mine = ++seq.current;
    const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (term) p.set("q", term);
    if (filter !== "all") p.set("since", filter);
    const data = await api<{ documents: Doc[]; total: number; hasMore: boolean; retentionLabel?: string; keepsFiles?: boolean }>(`/documents?${p}`);
    if (mine !== seq.current) return;
    setDocs((list) => (offset ? [...(list || []), ...data.documents] : data.documents || []));
    setTotal(data.total);
    setHasMore(data.hasMore);
    if (data.retentionLabel) setRetentionLabel(data.retentionLabel);
    setKeeps(!!data.keepsFiles);
  }

  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    load(0).catch((e) => setError(e.message));
  }, [term, filter]);

  const filtered = docs || [];
  const searching = !!term || filter !== "all";

  async function remove(d: Doc) {
    try {
      await api(`/documents/${d.publicId}`, { method: "DELETE" });
      setDocs((list) => (list || []).filter((x) => x.id !== d.id));
      setTotal((n) => Math.max(0, n - 1));
      toast.push("Đã xóa tài liệu", "ok");
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Không xóa được", "err");
    } finally {
      setRemoving(null);
    }
  }

  async function onFile(file: File) {
    setBusy(true);
    setError("");
    try {
      setProgress(0);
      const res = await uploadPdf(file, setProgress);
      toast.push("Đã tải lên", "ok");
      nav(`/d/${res.publicId}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Tải lên lỗi";
      setError(msg);
      toast.push(msg, "err");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const onFileRef = useRef(onFile);
  onFileRef.current = onFile;

  // Drop a PDF anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setPageDrag(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setPageDrag(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setPageDrag(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) void onFileRef.current(f);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="h1">Tài liệu</h1>
          <span className={`badge ${keeps ? "badge-ok" : "badge-warn"}`} style={{ marginTop: 8 }}>
            {retentionLabel}
          </span>
          {!keeps && (
            <Link className="linkish tiny" to="/settings" style={{ marginLeft: 10 }}>
              Lưu file lâu dài với gói Pro
            </Link>
          )}
        </div>
      </div>

      <div className="toolbar">
        <button className="btn btn-primary" disabled={busy} onClick={() => inputRef.current?.click()}>
          {busy ? `Đang tải… ${progress != null ? Math.round(progress * 100) + "%" : ""}` : "Tải PDF lên"}
        </button>
        <div className="search">
          <input
            type="search"
            placeholder="Tìm theo tên tài liệu"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Tìm kiếm"
          />
        </div>
        <select
          value={filter}
          onChange={(e) => setFilter(e.target.value as typeof filter)}
          aria-label="Bộ lọc"
          style={{
            border: "1px solid var(--line)",
            borderRadius: 8,
            padding: "10px 12px",
            background: "#fff",
          }}
        >
          <option value="all">Tất cả</option>
          <option value="today">Hôm nay</option>
          <option value="week">7 ngày</option>
        </select>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
          }}
        />
      </div>

      <div
        className={`drop ${drag ? "drag" : ""}`}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") inputRef.current?.click();
        }}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void onFile(f);
        }}
      >
        {progress != null ? (
          <>
            <strong>Đang tải lên… {Math.round(progress * 100)}%</strong>
            <div className="progress" style={{ width: "min(320px, 100%)", margin: "10px auto 0" }}>
              <i style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
          </>
        ) : (
          <>
            <strong>Kéo PDF vào đây</strong>
            <span className="muted">hoặc chọn file · tối đa 50MB</span>
          </>
        )}
      </div>
      {pageDrag && <div className="drop-overlay">Thả PDF để tải lên và ký</div>}

      {error && <div className="error" role="alert">{error}</div>}

      {removing && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Xóa tài liệu" onMouseDown={(e) => e.target === e.currentTarget && setRemoving(null)}>
          <div className="card card-pad modal">
            <h3 className="h3">Xóa “{removing.title || removing.publicId}”?</h3>
            <p className="muted" style={{ margin: "8px 0 16px", fontSize: 14 }}>
              Xóa vĩnh viễn mọi phiên bản của tài liệu này, kể cả bản đã ký. Không khôi phục được.
            </p>
            <div className="toolbar" style={{ marginBottom: 0, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setRemoving(null)}>
                Hủy
              </button>
              <button type="button" className="btn btn-danger" onClick={() => void remove(removing)}>
                Xóa vĩnh viễn
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        {docs === null ? (
          <div className="card-pad">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton" style={{ height: 44, marginBottom: 8 }} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty">
            <strong>{searching ? "Không có tài liệu nào khớp" : "Chưa có tài liệu"}</strong>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Tên</th>
                  <th>Trạng thái</th>
                  <th>Phiên bản</th>
                  <th>Ngày</th>
                  <th>Lưu trữ</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((d) => (
                  <tr key={d.id}>
                    <td>{d.title || d.publicId}</td>
                    <td>
                      <span
                        className={`badge ${
                          (d.version || 1) > 1 ? "badge-ok" : "badge-warn"
                        }`}
                      >
                        {d.statusLabel || documentStatusLabel(d.status, d.version)}
                      </span>
                    </td>
                    <td>v{d.version}</td>
                    <td className="muted">
                      {d.createdAt ? new Date(d.createdAt).toLocaleString("vi-VN") : ""}
                    </td>
                    <td className="muted" style={{ fontSize: 13 }}>
                      <div>{d.retentionLabel || retentionLabel}</div>
                      <div>{formatRemaining(d.remainingSeconds)}</div>
                    </td>
                    <td className="doc-actions">
                      <Link to={`/d/${d.publicId}`}>Mở</Link>
                      <Link to={`/van-ban-ky/moi?doc=${d.publicId}`} className="doc-send">
                        Gửi ký
                      </Link>
                      <button type="button" className="linkish doc-del" onClick={() => setRemoving(d)}>
                        Xóa
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="list-more">
              <span className="muted">
                Đang hiện {filtered.length} / {total} tài liệu
              </span>
              {hasMore && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={more}
                  onClick={() => {
                    setMore(true);
                    load(filtered.length)
                      .catch((e) => toast.push(e instanceof Error ? e.message : "Không tải thêm được", "err"))
                      .finally(() => setMore(false));
                  }}
                >
                  {more ? "Đang tải…" : "Xem thêm"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
