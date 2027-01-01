import { useState } from "react";

const GREEN = "#1F6B3A";

const Tick = ({ size, disc, mark }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" style={{ flex: "none", display: "block" }}>
    <circle cx="10" cy="10" r="10" fill={disc} />
    <path d="M5.5 10.3l3.2 3.2 6-6.4" fill="none" stroke={mark} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/**
 * What the signer will get, before they sign: their signature with the button
 * under it, sized the way the server sizes it (server/src/verifiedTag.js). `w`
 * and `h` are the box in points; `scale` is screen pixels per point. The sign
 * number does not exist yet, so its line says so.
 */
export function VerifiedPreview({ src, w, h: full, scale }) {
  const [aspect, setAspect] = useState(null);
  const edge = Math.min(1.5, full * 0.05), h = full - 2 * edge, gap = Math.min(3, h * 0.045);
  const most = Math.max(Math.min(7.5, h * 0.4), Math.min(22, h * 0.27));
  const inkH = Math.min(h - most - gap, aspect ? w / aspect : Infinity);
  const H = Math.min(most, Math.max(9, inkH * 0.62), w);
  const two = H >= 13 && w * 0.96 >= H * 4.6, one = H >= 8.5 && w * 0.96 >= H * 6, short = H >= 6.8 && w * 0.96 >= H * 4;
  const line = { display: "block", whiteSpace: "nowrap", lineHeight: 1.12 };
  return (
    <span style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", width: "100%", height: "100%", gap: gap * scale, pointerEvents: "none" }}>
      <img src={src} alt="signature" onLoad={(e) => setAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
        style={{ height: inkH * scale, maxWidth: "100%", objectFit: "contain", minHeight: 0 }} />
      <span style={{ display: "inline-flex", alignItems: "center", flex: "none", height: H * scale, gap: H * 0.2 * scale, padding: two || one || short ? `0 ${H * 0.27 * scale}px` : 0,
        borderRadius: H * 0.2 * scale, backgroundColor: GREEN, color: "#fff", fontFamily: "Helvetica, Arial, sans-serif", fontWeight: 700 }}>
        <Tick size={H * (two ? 0.6 : 0.64) * scale} disc="#fff" mark={GREEN} />
        {two ? (
          <span>
            <span style={{ ...line, fontSize: H * 0.385 * scale }}>Digitally verified</span>
            <span style={{ ...line, fontSize: H * 0.295 * scale, fontWeight: 400, opacity: .9 }}>Number on signing</span>
          </span>
        ) : (one || short) && <span style={{ ...line, fontSize: H * (one ? 0.58 : 0.62) * scale }}>{one ? "Digitally verified" : "Verified"}</span>}
      </span>
    </span>
  );
}

/** The places to click over the buttons drawn on a page (lib/verifyLinks.js). */
export function VerifyLinks({ links }) {
  return links.map((l, i) => (
    <a key={l.no + i} href={`/verify/${l.no}`} target="_blank" rel="noreferrer" title="Check this signature" aria-label={`Check signature ${l.no}`}
      className="sf-verify-link" style={{ position: "absolute", left: `${l.x}%`, top: `${l.y}%`, width: `${l.w}%`, height: `${l.h}%`, borderRadius: 4, zIndex: 2 }} />
  ));
}
