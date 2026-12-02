/**
 * Hero animation: one 10s loop of a real signing — the box lands on the
 * contract, the PIN window asks for the PIN, the stamp is drawn, Adobe-style
 * validation confirms. Pure CSS (prerenders, no JS); static final frame when
 * the visitor prefers reduced motion.
 */
export default function SigningDemo() {
  return (
    <div className="demo" aria-label="Minh họa: đặt ô chữ ký, nhập PIN, chữ ký số hợp lệ" role="img">
      <div className="demo-window">
        <div className="demo-chrome">
          <span />
          <span />
          <span />
          <em>pdfsign.vn/d/hop-dong-dich-vu.pdf</em>
        </div>
        <div className="demo-doc">
          <div className="demo-page">
            <div className="demo-title">HỢP ĐỒNG DỊCH VỤ</div>
            <div className="demo-sub">Số 18/2026/HĐDV</div>
            <i className="ln" />
            <i className="ln s" />
            <i className="ln" />
            <i className="ln m" />
            <i className="ln" />
            <i className="ln s" />
            <div className="demo-parties">
              <span>ĐẠI DIỆN BÊN A</span>
              <span>ĐẠI DIỆN BÊN B</span>
            </div>
            <div className="demo-box">
              <div className="demo-stamp">
                <svg viewBox="0 0 44 44" className="demo-seal" aria-hidden="true">
                  <circle cx="22" cy="22" r="19" />
                  <path d="M13 22.5l6 6 12-13" />
                </svg>
                <div className="demo-stamp-text">
                  <b>Ký bởi: CÔNG TY TNHH AN PHÁT</b>
                  <span>Thời gian: 29/11/2026 09:42</span>
                </div>
                <svg viewBox="0 0 160 40" className="demo-ink" aria-hidden="true">
                  <path d="M6 28c10-14 18-20 22-12s-8 16-4 14 14-22 20-18-6 18 0 16 10-14 16-12 0 10 6 9 12-8 18-9 10 4 16 2 14-6 22-6" />
                </svg>
              </div>
            </div>
            <span className="demo-cursor" aria-hidden="true" />
          </div>
        </div>
      </div>

      <div className="demo-pin">
        <div className="demo-pin-head">
          <span className="demo-pin-logo">✓</span>
          <div>
            <b>Ký bằng USB Token</b>
            <span>Nguyễn Văn An, EasyCA</span>
          </div>
        </div>
        <div className="demo-pin-dots">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <i key={i} style={{ animationDelay: `${i * 0.18}s` }} />
          ))}
        </div>
        <div className="demo-pin-btn">Ký</div>
      </div>

      <div className="demo-valid">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3 4 6v6c0 5 3.4 8.6 8 9 4.6-.4 8-4 8-9V6zM9 12l2 2 4-4" />
        </svg>
        <div>
          <b>Chữ ký hợp lệ</b>
          <span>PAdES B-LT, file chưa bị sửa sau khi ký</span>
        </div>
      </div>
    </div>
  );
}
