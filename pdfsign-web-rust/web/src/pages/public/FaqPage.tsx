import { FAQ_ITEMS } from "../../content/faq";
import { HOME, HOME_FACTS } from "../../homeContent";
import { CtaPanel, PageHeader } from "./parts";

export default function FaqPage() {
  return (
    <>
      <PageHeader
        crumbs={[{ name: "Trang chủ", to: "/" }, { name: "Câu hỏi thường gặp" }]}
        title="Câu hỏi thường gặp"
        lead="USB Token nào dùng được, chữ ký có giá trị pháp lý không, Adobe có xác minh được không, dữ liệu lưu bao lâu, phí bao nhiêu."
      />
      <div className="pub-wrap pub-body">
        <div className="faq-list">
          {FAQ_ITEMS.map((f, i) => (
            <details key={f.question} className="faq-item" open={i === 0}>
              <summary>
                <h2>{f.question}</h2>
              </summary>
              <p>{f.answer}</p>
            </details>
          ))}
        </div>
        <section className="pub-contact">
          <h2>Còn thắc mắc?</h2>
          <p>
            Gọi hoặc nhắn Zalo {HOME_FACTS.hotline}, hoặc gửi email <a href={`mailto:${HOME.company.email}`}>{HOME.company.email}</a>. Chúng
            tôi trả lời trong giờ hành chính.
          </p>
          <div className="pub-cta-actions">
            {HOME_FACTS.zaloUrl && (
              <a className="btn btn-primary" href={HOME_FACTS.zaloUrl} target="_blank" rel="noreferrer">
                Nhắn Zalo {HOME_FACTS.hotline}
              </a>
            )}
            <a className="btn btn-ghost" href={`mailto:${HOME.company.email}`}>
              Gửi email
            </a>
          </div>
        </section>
        <CtaPanel />
      </div>
    </>
  );
}
