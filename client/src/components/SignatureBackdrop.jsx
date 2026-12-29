import { useEffect, useId, useState } from "react";

// ============================================================
//   SIGNATURE BACKDROP — faint handwritten signatures behind My 2026
//   ------------------------------------------------------------
//   Invented names set in handwriting typefaces: nobody's real signature is
//   ever used. The typefaces load only when the story opens; until they arrive,
//   or if they cannot, nothing is drawn.
// ============================================================
const FONTS = ["Mrs Saint Delafield", "Herr Von Muellerhoff", "Mr De Haviland"];
const HREF = "https://fonts.googleapis.com/css2?" + FONTS.map(f => "family=" + f.replace(/ /g, "+")).join("&") + "&display=swap";
let loading = null;
function loadFonts() {
  return loading ??= new Promise((done, fail) => {
    const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: HREF, onload: done, onerror: fail });
    document.head.appendChild(link);
  }).then(() => Promise.all(FONTS.map(f => document.fonts.load(`40px "${f}"`))))
    .then(got => got.every(g => g.length))
    .catch(() => { loading = null; return false; });
}

const W = 760, H = 540;   // every signature lies wholly inside the tile, or it would be cut
// text, x, y, size, typeface, tilt, stroke drawn under it
const SIGNED = [
  ["H. Sampleton", 24, 94, 62, 0, -7, "M10 16C70 2 150 -2 232 6"],
  ["A. Penwright", 372, 74, 50, 1, -5, "M0 14C60 6 140 4 214 10C170 12 120 16 84 24"],
  ["Y. Quillman", 196, 172, 56, 2, -8, null],
  ["Z. Inkwell", 478, 186, 60, 0, -4, "M4 14C60 22 130 4 170 8"],
  ["M. Exemplar", 20, 276, 52, 1, -6, "M8 12C80 0 160 2 226 4"],
  ["T. Scriven", 300, 290, 64, 0, -9, null],
  ["F. Nibley", 536, 326, 54, 2, -6, "M0 14C50 4 110 6 158 2C120 8 90 14 70 22"],
  ["R. Sampleworth", 96, 392, 52, 2, -5, "M6 14C90 4 190 2 262 8"],
  ["N. Folio", 452, 446, 66, 1, -8, "M0 16C50 8 110 6 160 10"],
  ["S. Deckle", 24, 500, 58, 0, -6, null],
];

/** `ink`: how dark the signatures are, 0 to 1. */
export function SignatureBackdrop({ ink = 0.2, scale = 1 }) {
  const id = "sig" + useId().replace(/\W/g, "");
  const [ready, setReady] = useState(false);
  useEffect(() => { let alive = true; loadFonts().then(ok => alive && setReady(ok)); return () => { alive = false; }; }, []);
  return (
    <svg className="absolute inset-0 w-full h-full pointer-events-none select-none" aria-hidden="true" style={{ opacity: ready ? ink : 0, transition: "opacity .8s ease-out" }}>
      <defs>
        <pattern id={id} width={W} height={H} patternUnits="userSpaceOnUse" patternTransform={`scale(${scale})`}>
          {SIGNED.map(([text, x, y, size, font, tilt, line], i) => (
            <g key={text} transform={`translate(${x} ${y}) rotate(${tilt})`} fill={i % 4 === 3 ? "var(--c-gold-deep)" : "var(--c-ink)"} stroke="none">
              <text fontFamily={`"${FONTS[font]}"`} fontSize={size}>{text}</text>
              {line && <path d={line} fill="none" stroke={i % 4 === 3 ? "var(--c-gold-deep)" : "var(--c-ink)"} strokeWidth="1.3" strokeLinecap="round" />}
            </g>
          ))}
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}
