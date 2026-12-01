import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, type User } from "../api";
import AuthShell from "../components/AuthShell";
import Icon from "../components/Icon";

/** Landing page of the emailed verification link: posts the token, then shows the result. */
export default function VerifyEmailPage({ user, onUser }: { user: User | null; onUser: (u: User) => void }) {
  const [sp] = useSearchParams();
  const [state, setState] = useState<"working" | "ok" | "bad">("working");
  const [message, setMessage] = useState("");
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    api<{ email: string }>("/auth/verify-email", { method: "POST", body: JSON.stringify({ token: sp.get("t") || "" }) })
      .then(async (r) => {
        setMessage(r.email);
        setState("ok");
        const me = await api<User>("/auth/me").catch(() => null);
        if (me) onUser(me);
      })
      .catch((e) => {
        setMessage(e instanceof Error ? e.message : "Link xác minh không dùng được");
        setState("bad");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AuthShell>
      <div className="a-done">
        {state === "working" ? (
          <p className="a-sub">Đang xác minh email…</p>
        ) : state === "ok" ? (
          <>
            <span className="a-done-ico">
              <Icon name="check" size={22} />
            </span>
            <h1 className="a-title">Email đã được xác minh</h1>
            <p className="a-sub">
              <b>{message}</b> đã sẵn sàng để gửi văn bản cho đối tác ký.
            </p>
            <Link className="btn btn-primary a-submit" to={user ? "/dashboard" : "/login"}>
              {user ? "Vào PDFSign" : "Đăng nhập"}
            </Link>
          </>
        ) : (
          <>
            <h1 className="a-title">Chưa xác minh được</h1>
            <p className="a-sub">{message}</p>
            <Link className="btn btn-primary a-submit" to={user ? "/settings" : "/login"}>
              {user ? "Gửi lại email xác minh trong Cài đặt" : "Đăng nhập"}
            </Link>
          </>
        )}
      </div>
    </AuthShell>
  );
}
