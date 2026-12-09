import { useEffect } from "react";
import type { AppPrompt } from "../appLaunch";
import { HOME_FACTS, WINDOWS_APP_VERSION, WINDOWS_INSTALLER_URL } from "../homeContent";
import Icon from "./Icon";

const TITLES: Record<Exclude<AppPrompt, null>, string> = {
  missing: "Chưa cài app PDFSign?",
  stuck: "App chưa mở được?",
  unsupported: "App ký hiện chỉ có cho Windows",
};

/** Asked when the signing app did not pick up the job, or this device cannot run it. */
export default function AppMissingModal({ prompt, onRelaunch, onClose }: { prompt: Exclude<AppPrompt, null>; onRelaunch: () => void; onClose: () => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  const size = HOME_FACTS.windowsAppSizeMb;
  return (
    <div className="modal-backdrop app-miss-backdrop" role="dialog" aria-modal="true" aria-labelledby="app-miss-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card app-miss" data-prompt={prompt}>
        <button type="button" className="app-guide-x" onClick={onClose} aria-label="Đóng">
          ×
        </button>
        <h2 id="app-miss-title">{TITLES[prompt]}</h2>
        <p>{prompt === "unsupported" ? "Mở link ký này trên máy tính Windows có cắm USB Token." : "Máy này cần app PDFSign để ký bằng USB Token."}</p>
        {prompt === "unsupported" ? (
          <div className="app-miss-actions">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              Đóng
            </button>
          </div>
        ) : (
          <div className="app-miss-actions">
            <a className="btn btn-primary app-miss-dl" href={WINDOWS_INSTALLER_URL}>
              <Icon name="download" size={16} />
              <span>
                Tải app cho Windows
                <small>
                  Phiên bản {WINDOWS_APP_VERSION}
                  {size ? `, ${size} MB` : ""}
                </small>
              </span>
            </a>
            <button type="button" className="btn btn-ghost" onClick={onRelaunch}>
              Đã cài, mở lại app
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
