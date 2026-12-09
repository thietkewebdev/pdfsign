// Vietnamese bank logos from vnlogos (github.com/RinNguyens/vnlogos, commit 46c7d01).
// Logos are the banks' trademarks: used only to show which banking apps can pay
// by VietQR and which bank receives the transfer. Never recoloured.

const FILES = import.meta.glob("../assets/banks/*.{png,svg}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

const URLS: Record<string, string> = Object.fromEntries(
  Object.entries(FILES).map(([path, url]) => [path.split("/").pop()!.replace(/\.(png|svg)$/, ""), url]),
);

const NAMES: Record<string, string> = {
  vcb: "Vietcombank",
  bidv: "BIDV",
  ctg: "VietinBank",
  agribank: "Agribank",
  mbb: "MB Bank",
  tcb: "Techcombank",
  acb: "ACB",
  vpb: "VPBank",
  tpb: "TPBank",
  stb: "Sacombank",
  vib: "VIB",
  hdb: "HDBank",
  shb: "SHB",
  ocb: "OCB",
  msb: "MSB",
  seab: "SeABank",
  lpb: "LPBank",
  eib: "Eximbank",
};

/** SePay / qr.sepay.vn bank short names → vnlogos ids. */
const SEPAY_CODES: Record<string, string> = {
  mbbank: "mbb",
  mb: "mbb",
  vietcombank: "vcb",
  vcb: "vcb",
  bidv: "bidv",
  vietinbank: "ctg",
  icb: "ctg",
  agribank: "agribank",
  vba: "agribank",
  techcombank: "tcb",
  acb: "acb",
  vpbank: "vpb",
  tpbank: "tpb",
  sacombank: "stb",
  vib: "vib",
  hdbank: "hdb",
  shb: "shb",
  ocb: "ocb",
  msb: "msb",
  seabank: "seab",
  lpbank: "lpb",
  eximbank: "eib",
};

/** Banks shown in "pay from any banking app" strips. */
export const POPULAR_BANKS = ["vcb", "bidv", "ctg", "agribank", "mbb", "tcb", "acb", "vpb", "tpb", "stb"];

export function bankIdFromCode(code?: string | null): string | null {
  if (!code) return null;
  return SEPAY_CODES[code.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
}

export function bankName(id?: string | null): string | null {
  return id ? (NAMES[id] ?? null) : null;
}

export function BankLogo({ id, height = 22, className }: { id: string; height?: number; className?: string }) {
  const src = URLS[id];
  if (!src) return null;
  return <img className={className} src={src} alt={NAMES[id] ?? id} title={NAMES[id] ?? id} height={height} style={{ height, width: "auto" }} loading="lazy" decoding="async" />;
}

/** A quiet row of bank logos: banking apps that can scan the VietQR code. */
export function BankStrip({ ids = POPULAR_BANKS, height = 20, className = "" }: { ids?: string[]; height?: number; className?: string }) {
  return (
    <ul className={`bank-strip ${className}`} aria-label="Ứng dụng ngân hàng quét được mã VietQR">
      {ids.map((id) =>
        URLS[id] ? (
          <li key={id}>
            <BankLogo id={id} height={height} />
          </li>
        ) : null,
      )}
    </ul>
  );
}
