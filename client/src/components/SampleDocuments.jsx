// ============================================================
//   SAMPLE DOCUMENTS — three made-up papers for the opening of My 2026
//   ------------------------------------------------------------
//   Drawn here, not taken from anywhere: no real document, person, supplier or
//   amount is ever shown. Marked SAMPLE so nobody takes them for one of theirs.
//   Uses the my-* animations of MyYear.jsx.
// ============================================================
const INK = "#1D2636", SOFT = "#5C6472", RULE = "#C9CDD4";
const T = ({ x, y, s = 9, w = 400, a = "start", c = INK, children }) => <text x={x} y={y} fontSize={s} fontWeight={w} textAnchor={a} fill={c}>{children}</text>;
const Rule = ({ y, x = 34, to = 386, c = RULE, w = 0.8 }) => <line x1={x} x2={to} y1={y} y2={y} stroke={c} strokeWidth={w} />;
const money = n => n.toLocaleString("en-IN");

const ITEMS = [["A4 copier paper, 80 gsm (ream)", 40, 285], ["Box file, blue", 60, 95], ["Printer toner, black", 4, 3150], ["Whiteboard marker, pack of 10", 5, 180]];
const SUB = ITEMS.reduce((t, [, q, r]) => t + q * r, 0), GST = Math.round(SUB * 0.18);

function Paper({ children, className = "", style }) {
  return (
    <svg viewBox="0 0 420 560" className={"absolute inset-0 w-full h-full " + className} style={{ filter: "drop-shadow(0 6px 10px rgba(15,26,46,.16))", fontFamily: "'IBM Plex Sans', Arial, sans-serif", ...style }}>
      <rect x=".5" y=".5" width="419" height="559" rx="2" fill="#FFFEFB" stroke="rgba(15,26,46,.16)" />
      {children}
    </svg>
  );
}
function Letterhead({ name, line, title }) {
  return (
    <>
      <rect x="34" y="30" width="26" height="26" rx="3" fill="#33506F" /><path d="M39 45L47 37L55 45M42 44V50H52V44" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <T x={68} y={42} s={13} w={600}>{name}</T><T x={68} y={54} s={7.5} c={SOFT}>{line}</T>
      <T x={386} y={42} s={12} w={600} a="end" c="#33506F">{title}</T><T x={386} y={54} s={7.5} a="end" c={SOFT}>SAMPLE</T>
      <Rule y={68} c="#33506F" w={1.4} />
    </>
  );
}

function PurchaseOrder() {
  return (
    <>
      <Letterhead name="Sampleton Community Centre" line="14 Example Street, Sample Town 400000" title="PURCHASE ORDER" />
      <T x={34} y={90} s={8} c={SOFT}>Supplier</T><T x={34} y={103} w={600}>Placeholder Office Supplies</T><T x={34} y={115}>7 Specimen Road, Sample Town</T>
      {[["Order no.", "PO-0147"], ["Date", "12 March 2026"], ["Deliver by", "20 March 2026"]].map(([k, v], i) => <g key={k}><T x={268} y={90 + i * 13} s={8} c={SOFT}>{k}</T><T x={386} y={90 + i * 13} a="end">{v}</T></g>)}
      <T x={34} y={142}>Please supply the items below at the agreed rates. Goods will be checked</T><T x={34} y={154}>on arrival and the invoice settled within 30 days.</T>
      <rect x="34" y="168" width="352" height="19" fill="#EEF1F5" />
      <T x={41} y={181} s={8} w={600}>Item</T><T x={262} y={181} s={8} w={600} a="end">Qty</T><T x={318} y={181} s={8} w={600} a="end">Rate (₹)</T><T x={379} y={181} s={8} w={600} a="end">Amount (₹)</T>
      {ITEMS.map(([n, q, r], i) => <g key={n}><T x={41} y={201 + i * 21}>{n}</T><T x={262} y={201 + i * 21} a="end">{q}</T><T x={318} y={201 + i * 21} a="end">{money(r)}</T><T x={379} y={201 + i * 21} a="end">{money(q * r)}</T><Rule y={208.5 + i * 21} /></g>)}
      {[["Subtotal", SUB], ["GST at 18%", GST]].map(([k, v], i) => <g key={k}><T x={262} y={290 + i * 15} c={SOFT}>{k}</T><T x={379} y={290 + i * 15} a="end">{money(v)}</T></g>)}
      <Rule y={312} x={255} c={INK} /><T x={262} y={327} s={10.5} w={600}>Total</T><T x={379} y={327} s={10.5} w={600} a="end">₹ {money(SUB + GST)}</T><Rule y={334} x={255} c={INK} />
      <T x={34} y={358} s={8} w={600}>Terms</T>
      {["1. Quote the order number on every invoice and delivery note.", "2. Damaged or incorrect goods will be returned at the supplier's cost.", "3. No change to this order is valid unless agreed in writing."].map((l, i) => <T key={l} x={34} y={371 + i * 12} s={8}>{l}</T>)}
      <T x={34} y={428} s={8} c={SOFT}>Prepared by</T><Rule y={478} to={160} c={SOFT} /><T x={34} y={490} s={8}>Purchase desk</T>
      <path d="M44 470C50 452 56 450 55 462C54 472 62 458 67 456C71 455 66 470 73 466C80 461 82 456 87 460C92 465 98 462 116 455" fill="none" stroke="#3C4657" strokeWidth="1.3" strokeLinecap="round" />
      <T x={236} y={428} s={8} c={SOFT}>Approved by</T><Rule y={478} x={236} c={SOFT} /><T x={236} y={490} s={8}>Authorised signatory</T>
      <Rule y={522} /><T x={34} y={535} s={7} c={SOFT}>Sample document for illustration only</T><T x={386} y={535} s={7} a="end" c={SOFT}>Page 1 of 1</T>
      {/* the signature, written while the page is open */}
      <g transform="translate(44 98) scale(.8)" fill="none" stroke="#1B3A8A" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path className="my-draw" pathLength="1" style={{ "--d": "1100ms", "--t": ".9s" }} d="M250 470C254 440 268 424 272 434C276 446 256 466 262 466C270 466 276 446 282 448C286 450 278 466 285 464C292 461 294 449 299 451C303 453 297 466 305 463C314 458 318 436 325 430C330 427 326 446 322 460C328 448 337 448 336 455C335 464 346 461 372 446" />
        <path className="my-draw" pathLength="1" style={{ "--d": "1950ms", "--t": ".3s" }} d="M256 484C288 473 330 468 366 468" />
      </g>
    </>
  );
}

function Letter() {
  return (
    <>
      <Letterhead name="Sampleton Town Hall" line="2 Specimen Avenue, Sample Town 400000" title="LETTER" />
      <T x={34} y={94}>4 February 2026</T><T x={34} y={118}>To the Events Committee</T><T x={34} y={144} w={600}>Subject: Use of the main hall on 28 February</T>
      {["Thank you for your letter. We are pleased to confirm the main hall for", "your programme from 4 pm to 10 pm. Seating for 250 guests, lighting and", "sound are included. Please send the final guest count one week before.", "", "The hall will be open for setting up from noon. Kindly return the keys to", "the office the same evening."].map((l, i) => <T key={i} x={34} y={168 + i * 14}>{l}</T>)}
      <T x={34} y={276}>With regards,</T><Rule y={326} to={170} c={SOFT} /><T x={34} y={338} s={8}>Hall office</T>
    </>
  );
}
function LeaveForm() {
  return (
    <>
      <Letterhead name="Sampleton School" line="31 Dummy Lane, Sample Town 400000" title="LEAVE FORM" />
      {[["Name", "A. Sample"], ["Department", "Library"], ["Type of leave", "Annual"], ["From", "5 May 2026"], ["To", "9 May 2026"], ["Working days", "5"], ["Work covered by", "B. Sample"]].map(([k, v], i) => <g key={k}><T x={41} y={98 + i * 24} c={SOFT}>{k}</T><T x={170} y={98 + i * 24}>{v}</T><Rule y={106 + i * 24} /></g>)}
      <T x={34} y={284} s={8} c={SOFT}>Reason</T><T x={34} y={298}>Family visit. All pending returns will be cleared before leaving.</T>
    </>
  );
}

/** A small fan of papers; the top one is signed as the page opens. */
export function SampleDocuments() {
  const back = "my-fan origin-bottom";
  return (
    <div className="relative mx-auto h-[min(100%,480px)] lg:h-[min(58vh,470px)] aspect-[3/4] max-w-[60%] sm:max-w-full" aria-hidden="true">
      <Paper className={back} style={{ "--r": "7deg", "--x": "13%", "--d": "250ms" }}><LeaveForm /></Paper>
      <Paper className={back} style={{ "--r": "-6deg", "--x": "-12%", "--d": "150ms" }}><Letter /></Paper>
      <Paper><PurchaseOrder /></Paper>
    </div>
  );
}
