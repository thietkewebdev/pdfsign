import { useEffect, useState } from "react";
import { PreviewRequest, renderPreview } from "../stamp";

/** Exact stamp preview (server-rendered with the signer's code). Debounced while editing. */
export default function StampPreview({
  req,
  scale = 2,
  debounceMs = 250,
  cacheBust = "",
  className,
  style,
  alt = "Xem trước chữ ký",
}: {
  req: PreviewRequest | null;
  scale?: number;
  debounceMs?: number;
  cacheBust?: string;
  className?: string;
  style?: React.CSSProperties;
  alt?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const key = req ? JSON.stringify(req) + cacheBust : "";

  useEffect(() => {
    if (!req) return;
    let alive = true;
    const t = window.setTimeout(() => {
      renderPreview(req, scale, cacheBust)
        .then((url) => {
          if (alive) {
            setSrc(url);
            setFailed(false);
          }
        })
        .catch(() => alive && setFailed(true));
    }, debounceMs);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, scale, debounceMs]);

  if (failed && !src) return <div className={`stamp-preview-empty ${className || ""}`} style={style}>Không xem trước được</div>;
  if (!src) return <div className={`skeleton ${className || ""}`} style={style} />;
  return <img className={className} style={style} src={src} alt={alt} draggable={false} />;
}
