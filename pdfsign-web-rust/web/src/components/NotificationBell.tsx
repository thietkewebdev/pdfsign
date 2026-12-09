import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";

type Item = { id: number; kind: string; title: string; body?: string | null; link?: string | null; read: boolean; at: string };
type Feed = { unread: number; items: Item[] };

function ago(s: string) {
  const m = Math.max(0, Math.round((Date.now() - new Date(s).getTime()) / 60000));
  if (m < 1) return "Vừa xong";
  if (m < 60) return `${m} phút trước`;
  if (m < 1440) return `${Math.round(m / 60)} giờ trước`;
  return new Date(s).toLocaleDateString("vi-VN");
}

/** Bell in the sidebar: who signed, declined, what finished. */
export default function NotificationBell() {
  const [feed, setFeed] = useState<Feed>({ unread: 0, items: [] });
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const nav = useNavigate();

  const load = () =>
    api<Feed>("/notifications")
      .then(setFeed)
      .catch(() => undefined);

  useEffect(() => {
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 60000);
    const focus = () => void load();
    window.addEventListener("focus", focus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", focus);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && feed.unread) {
      // Opening the list counts as reading it; rows keep their dot until it closes.
      api("/notifications/read", { method: "POST" })
        .then(() => setFeed((f) => ({ ...f, unread: 0 })))
        .catch(() => undefined);
    }
    if (!next) setFeed((f) => ({ ...f, items: f.items.map((i) => ({ ...i, read: true })) }));
  }

  return (
    <div className="bell" ref={box}>
      <button type="button" className="icon-btn bell-btn" onClick={toggle} aria-haspopup="true" aria-expanded={open} aria-label={feed.unread ? `Thông báo, ${feed.unread} chưa đọc` : "Thông báo"} title="Thông báo">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9zM10 20a2 2 0 0 0 4 0" />
        </svg>
        {feed.unread > 0 && <span className="bell-count">{feed.unread > 9 ? "9+" : feed.unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="region" aria-label="Thông báo">
          <p className="bell-head">Thông báo</p>
          {feed.items.length === 0 ? (
            <p className="bell-empty">Chưa có thông báo. Khi có người ký hoặc từ chối văn bản bạn gửi, tin sẽ hiện ở đây.</p>
          ) : (
            <ul>
              {feed.items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={n.read ? "" : "unread"}
                    onClick={() => {
                      setOpen(false);
                      if (n.link) nav(n.link);
                    }}
                  >
                    <strong>{n.title}</strong>
                    {n.body && <span>{n.body}</span>}
                    <time dateTime={n.at}>{ago(n.at)}</time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
