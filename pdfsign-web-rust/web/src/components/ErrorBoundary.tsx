import { Component, type ReactNode } from "react";

/** Last line of defence: a crash in any screen shows a way out instead of a blank page. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    // A stale tab after a deploy fails to load a renamed chunk: one reload fixes it.
    const msg = String((error as Error)?.message || error);
    if (/dynamically imported module|Loading chunk|Importing a module script failed/i.test(msg)) {
      try {
        if (!sessionStorage.getItem("pdfsign-reloaded")) {
          sessionStorage.setItem("pdfsign-reloaded", "1");
          window.location.reload();
        }
      } catch {
        /* storage blocked: fall through to the message */
      }
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" style={{ maxWidth: 460, margin: "18vh auto", padding: 24, textAlign: "center", fontFamily: "inherit" }}>
        <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Trang gặp lỗi khi hiển thị</h1>
        <p style={{ color: "#64748b", lineHeight: 1.6, margin: "0 0 20px" }}>
          Dữ liệu và file của bạn không bị ảnh hưởng. Tải lại trang để tiếp tục. Nếu vẫn lỗi, nhắn Zalo 0984.056.777.
        </p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>
          Tải lại trang
        </button>{" "}
        <a className="btn btn-ghost" href="/dashboard">
          Về trang tổng quan
        </a>
      </div>
    );
  }
}
