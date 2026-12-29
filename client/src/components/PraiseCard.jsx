import { useEffect, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { api } from "../api.js";
import { isHqhbBox } from "../lib/deployment.js";
import { praiseFor } from "../lib/praise.js";

// ============================================================
//   PRAISE — a note of thanks on a top performer's own dashboard (HQHB)
//   ------------------------------------------------------------
//   Only the person praised ever sees it; nobody is shown a list or anyone
//   else's place. It stays until they close it, or until the end of January.
// ============================================================
export function usePraise(user) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    if (!isHqhbBox()) return;
    api.myPraise().then(d => alive && setData(d.awards?.length ? d : null)).catch(() => {});
    return () => { alive = false; };
  }, [user.id]);
  return { data, close: () => { if (data?.id) api.markFeatureSeen(data.id).catch(() => {}); setData(null); } };
}

const CSS = `
.btn-primary.praise-go { padding: 11px 20px; color: #F0D3A2; border-color: var(--c-gold); box-shadow: inset 0 0 0 2px var(--c-ink), inset 0 0 0 3px var(--c-gold), 0 8px 18px -8px var(--c-gold-deep); }
.btn-primary.praise-go:hover:not(:disabled) { color: #FBE9CB; box-shadow: inset 0 0 0 2px var(--c-ink-soft), inset 0 0 0 3px #D9AE72, 0 10px 22px -8px var(--c-gold-deep); }
.btn-primary.praise-go:focus-visible { outline: 2px solid var(--c-gold-deep); outline-offset: 3px; }
.btn-primary.praise-go svg { transition: transform .15s; }
.btn-primary.praise-go:hover svg { transform: translateX(3px); }
.praise-seal { animation: praiseSeal .7s cubic-bezier(.16,1,.3,1) .25s both; }
.praise-star { transform-box: fill-box; transform-origin: center; animation: praiseStar .6s cubic-bezier(.16,1,.3,1) .7s both; }
@keyframes praiseSeal { from { transform: scale(1.7) rotate(-14deg); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes praiseStar { from { transform: scale(0) rotate(-40deg); } to { transform: none; } }
@media (prefers-reduced-motion: reduce) { .praise-seal, .praise-star { animation-duration: .01ms; animation-delay: 0ms; } .praise-go svg { transition: none; } }
`;

// A gold paper seal with a star and two ribbons.
const EDGE = Array.from({ length: 48 }, (_, i) => {
  const a = i / 48 * 2 * Math.PI, r = i % 2 ? 42 : 46;
  return `${(60 + r * Math.sin(a)).toFixed(1)} ${(52 - r * Math.cos(a)).toFixed(1)}`;
}).join("L");
const STAR = Array.from({ length: 10 }, (_, i) => {
  const a = i / 10 * 2 * Math.PI, r = i % 2 ? 8.6 : 21;
  return `${(60 + r * Math.sin(a)).toFixed(1)} ${(53.5 - r * Math.cos(a)).toFixed(1)}`;
}).join("L");
function Seal() {
  return (
    <svg viewBox="0 0 120 134" className="praise-seal w-[68px] sm:w-[124px] shrink-0" aria-hidden="true">
      <path d="M42 84L30 130L45 121L55 132L62 88Z" fill="var(--c-ink-soft)" />
      <path d="M78 84L90 130L75 121L65 132L58 88Z" fill="var(--c-ink)" />
      <path d={`M${EDGE}Z`} fill="var(--c-gold)" stroke="var(--c-gold-deep)" strokeWidth="1" strokeLinejoin="round" />
      <circle cx="60" cy="52" r="34" fill="#C99C5E" stroke="#8C6430" strokeWidth="1" />
      <circle cx="60" cy="52" r="30.5" fill="none" stroke="#8C6430" strokeWidth=".8" strokeDasharray="1.2 2.4" />
      <path className="praise-star" d={`M${STAR}Z`} fill="var(--c-paper)" stroke="#8C6430" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  );
}

export function PraiseCard({ data, user, onClose, onMyYear }) {
  const p = praiseFor(data?.awards, data?.year);
  if (!p) return null;
  return (
    <section className="card relative mt-6 p-1.5 sm:p-2" aria-label="A note of thanks">
      <style>{CSS}</style>
      <div className="rounded-md border flex flex-col lg:flex-row lg:items-center gap-5 lg:gap-10 p-4 sm:p-7" style={{ borderColor: "rgba(184,137,74,.55)" }}>
        <div className="flex items-start sm:items-center gap-4 sm:gap-7 flex-1 min-w-0">
          <Seal />
          <div className="min-w-0">
            <h2 className="font-display text-xl sm:text-3xl lg:text-4xl leading-tight [text-wrap:balance] pr-7 lg:pr-0">Well done, {user.name}</h2>
            <p className="mt-1.5 text-base sm:text-lg leading-snug [text-wrap:balance]">{p.text}</p>
            <p className="mt-1.5 text-sm" style={{ color: "rgba(15,26,46,.72)" }}>{p.thanks}</p>
            {onMyYear && <button className="btn-primary praise-go text-sm mt-4 max-sm:!hidden" onClick={onMyYear}>See my {data.year} <ArrowRight size={14} /></button>}
          </div>
        </div>
        <dl className="flex flex-wrap gap-x-8 gap-y-4 lg:pr-10">
          {p.figures.map(f => (
            <div key={f.kind} className="flex flex-col-reverse justify-end">
              <dt className="text-sm" style={{ color: "rgba(15,26,46,.72)" }}>{f.label}<span className="block text-xs mt-0.5" style={{ color: "var(--c-earth)" }}>{f.place}</span></dt>
              <dd className="font-display text-3xl sm:text-4xl leading-tight tabular-nums">{f.value}</dd>
            </div>
          ))}
        </dl>
        {onMyYear && <button className="btn-primary praise-go text-sm self-start sm:!hidden" onClick={onMyYear}>See my {data.year} <ArrowRight size={14} /></button>}
      </div>
      <button className="absolute top-3.5 right-3.5 sm:top-4 sm:right-4 w-8 h-8 rounded-md flex items-center justify-center opacity-70 hover:opacity-100" onClick={onClose} aria-label="Close this note"><X size={16} /></button>
    </section>
  );
}
