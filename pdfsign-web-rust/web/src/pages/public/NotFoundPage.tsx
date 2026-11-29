import { Link } from "react-router-dom";
import "../../public.css";

export default function NotFoundPage() {
  return (
    <div className="pub-wrap nf">
      <p className="nf-code">404</p>
      <h1>Không tìm thấy trang này</h1>
      <p className="pub-lead">Đường dẫn có thể đã đổi hoặc gõ nhầm. Bạn có thể bắt đầu từ một trong các trang dưới đây.</p>
      <div className="pub-cta-actions">
        <Link className="btn btn-primary" to="/">
          Về trang chủ
        </Link>
        <Link className="btn btn-ghost" to="/sign-pdf">
          Ký PDF online
        </Link>
        <Link className="btn btn-ghost" to="/blog">
          Hướng dẫn
        </Link>
      </div>
    </div>
  );
}
