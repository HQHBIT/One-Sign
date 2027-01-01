import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Building2, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, FileText, MessageSquareText, Pause, Play, RotateCcw, Send, SkipForward, Undo2, X, XCircle } from "lucide-react";
import { api } from "../api.js";
import { isHqhbBox } from "../lib/deployment.js";
import { buildStory } from "../lib/myYear.js";
import { SampleDocuments } from "./SampleDocuments.jsx";
import { SignatureBackdrop } from "./SignatureBackdrop.jsx";
import { useEscapeKey, useScrollLock } from "../lib/useBackHandler.js";

// ============================================================
//   MY 2026 — a short animated look back at one person's own year (HQHB)
//   ------------------------------------------------------------
//   Opens by itself once after sign-in; Skip closes it at any moment and it
//   does not come back by itself. "My 2026" in the profile menu replays it.
//   A small stack of pages that turn one by one, each drawn live from the
//   person's own figures. No video file, no canvas: SVG, HTML and CSS.
// ============================================================

// Someone who arrived from an email to open a document gets the document.
// (Signing in through oneAccess reloads the page; App keeps the id meanwhile.)
const CAME_FOR_A_DOCUMENT = (() => {
  try { return new URLSearchParams(window.location.search).has("request") || !!localStorage.getItem("sf_deeplink"); }
  catch { return false; }
})();

/** The signed-in person's year. `playing`: the story is on screen. `settled`: it
    was not due this visit, so the other sign-in offers may appear. One offer per
    visit: after the story people go to their work, not to another box. */
export function useMyYear(user, hold) {
  const [data, setData] = useState(null);
  const [state, setState] = useState("checking");             // checking | due | playing | done
  const [opened, setOpened] = useState(false);               // it opened by itself this visit
  useEffect(() => {
    let alive = true;
    if (!isHqhbBox()) { setState("done"); return; }
    api.myYear()
      .then(d => { if (alive) { setData(d.available ? d : null); setState(d.show && !CAME_FOR_A_DOCUMENT ? "due" : "done"); } })
      .catch(() => alive && setState("done"));                // never in the way of signing in
    return () => { alive = false; };
  }, [user.id]);
  useEffect(() => { if (state === "due" && !hold) { setOpened(true); setState("playing"); } }, [state, hold]);
  return {
    data, playing: state === "playing" && !!data, settled: state === "done" && !opened,
    open: data ? () => setState("playing") : null,
    close: () => { setState("done"); if (data?.id) api.markFeatureSeen(data.id).catch(() => {}); },
  };
}

const COVER = 3600, CALENDAR = 5200, PAGE = 4800, TURN = 520;
const TONE = { signed: "var(--c-forest)", withdrawn: "#8C8371", rejected: "var(--c-rust)", returned: "var(--c-earth)", waiting: "var(--c-gold)", sent: "var(--c-ink-soft)" };
const OUTCOME_ICON = { signed: CheckCircle2, withdrawn: Undo2, rejected: XCircle, returned: MessageSquareText, waiting: Clock, sent: Send };
const FIGURE_ICON = { sent: FileText, signed: CheckCircle2, month: CalendarDays, quick: Clock };
// Empty, then four steps of the same gold, light to dark.
const SHADE = ["rgba(15,26,46,.055)", "#E4CFA6", "#D0AC73", "#B8894A", "#8C6430"];
const ON_SHADE = ["rgba(15,26,46,.62)", "#0F1A2E", "#0F1A2E", "#0F1A2E", "#FAF7F0"];
// The whole name, as in the profile button: a first word alone is often only a title ("Mulla").
const fullName = n => String(n || "").trim().replace(/\s+/g, " ") || "Hello";
const isLong = t => String(t).length > 14;
const initials = n => String(n).split(/\s+/).map(w => w.match(/[\p{L}\p{N}]/u)?.[0] || "").join("").slice(0, 2).toUpperCase();

const CSS = `
.my { --out: cubic-bezier(.16,1,.3,1); }
.my ::selection { background: rgba(184,137,74,.3); }
.my button:focus-visible { outline: 2px solid var(--c-gold); outline-offset: 2px; }
.my-page { animation: myPage .6s var(--out) both; }
.my-page.leaving { animation: myTurn ${TURN}ms cubic-bezier(.5,0,.75,0) both; z-index: 3; pointer-events: none; }
/* Going back, the earlier page comes back from the left and lands on top. */
.my-page.returning { animation: myReturn ${TURN}ms cubic-bezier(.22,.75,.3,1) both; z-index: 3; }
.my-page.under { animation: none; }
.my .my-side { min-height: 0 !important; padding: 0; background: var(--c-ink); color: #F0D3A2; border: 1px solid var(--c-gold); box-shadow: 0 8px 18px -8px rgba(15,26,46,.55); transition: background-color .15s, color .15s; }
.my-side:hover { background: var(--c-ink-soft); color: #FBE9CB; }
.my-side::after { content: ""; position: absolute; inset: -9px -3px; border-radius: 999px; }
.my-rise { animation: myRise .7s var(--out) both; animation-delay: calc(var(--d, 0ms) + 240ms); }
.my-cell { animation: myCell .45s var(--out) both; animation-delay: var(--d, 0ms); }
.my-grow { transform-origin: left; animation: myGrow .9s var(--out) both; animation-delay: var(--d, 0ms); }
.my-wipe { animation: myWipe 1.3s var(--out) .35s both; }
.my-draw { stroke-dasharray: 1; stroke-dashoffset: 1; animation: myDraw var(--t, .9s) ease-in-out var(--d, 0ms) forwards; }
.my-hand { transform-box: view-box; transform-origin: 120px 120px; animation: myHand 1.7s cubic-bezier(.3,.9,.3,1) .45s both; }
.my-fan { animation: myFan .9s var(--out) var(--d, 0ms) both; }
@keyframes myFan { from { transform: none; } to { transform: translateX(var(--x)) rotate(var(--r)); } }
@keyframes myPage { from { transform: translateY(10px) scale(.985); } to { transform: none; } }
/* The turned page stays solid, so two pages are never read through each other. */
@keyframes myTurn { to { transform: translate(-145%, -4%) rotate(-5deg); } }
@keyframes myReturn { from { transform: translate(-145%, -4%) rotate(-5deg); } to { transform: none; } }
@keyframes myRise { from { transform: translateY(16px); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes myCell { from { transform: scale(.3); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes myGrow { from { transform: scaleX(0); } to { transform: none; } }
@keyframes myWipe { from { clip-path: inset(0 100% 0 0 round 8px); } to { clip-path: inset(0 0 0 0 round 8px); } }
@keyframes myDraw { to { stroke-dashoffset: 0; } }
@keyframes myHand { from { transform: rotate(0deg); } to { transform: rotate(var(--turn)); } }
/* Pause stops the picture being drawn, never the turning of a page. A page that
   was read before, or is opened while paused, is shown complete ("still"). */
.my[data-paused="true"] .my-page:not(.still) * { animation-play-state: paused !important; }
.my-page.still * { animation-duration: .01ms !important; animation-delay: 0ms !important; }
@media (prefers-reduced-motion: reduce) {
  .my * { animation-duration: .01ms !important; animation-delay: 0ms !important; }
}
`;

// A number that counts up to its value when its page opens.
function Count({ to, still }) {
  const [v, setV] = useState(still ? to : 0);
  useEffect(() => {
    if (still || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setV(to); return; }
    let frame = 0; const from = performance.now();
    const tick = now => { const p = Math.min(1, Math.max(0, (now - from - 150) / 1300)); setV(Math.round((1 - (1 - p) ** 4) * to)); if (p < 1) frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, still]);
  return <span className="tabular-nums" aria-label={to.toLocaleString("en-IN")}>{v.toLocaleString("en-IN")}</span>;
}

// ---- the picture on each page ----
function YearCalendar({ months }) {
  const total = months.reduce((a, m) => a + m.days.filter(x => x?.count).length, 0), n = months.length;
  let k = 0;
  return (
    <div className="w-full">
      <div className={"grid gap-x-4 gap-y-4 sm:gap-x-7 sm:gap-y-6 " + (n === 1 ? "grid-cols-1 max-w-[260px] mx-auto" : n === 2 || n === 4 ? "grid-cols-2 max-w-[420px] mx-auto" : n > 6 ? "grid-cols-3 sm:grid-cols-4" : "grid-cols-3")}>
        {months.map(m => (
          <div key={m.name} className="min-w-0">
            <div className="flex items-baseline justify-between gap-1 mb-1.5 text-xs sm:text-sm">
              <span className="font-medium"><span className="sm:hidden">{m.name.slice(0, 3)}</span><span className="hidden sm:inline">{m.name}</span></span>
              <span className="tabular-nums opacity-70">{m.count.toLocaleString("en-IN")}</span>
            </div>
            <div className="grid grid-cols-7 gap-[2px] sm:gap-[3px]">
              {m.days.map((x, i) => !x ? <span key={i} /> : (
                <span key={i} className="block aspect-square rounded-[2px] sm:rounded-[3px] relative" style={{ backgroundColor: SHADE[0] }}>
                  {x.count > 0 && <span className="my-cell absolute inset-0 rounded-[inherit]" style={{ backgroundColor: SHADE[x.level], "--d": `${250 + Math.round(2300 * k++ / total)}ms` }} />}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 sm:mt-6 flex items-center justify-end gap-1.5 text-xs opacity-80">
        Fewer {SHADE.slice(1).map(c => <span key={c} className="w-3 h-3 rounded-[3px]" style={{ backgroundColor: c }} />)} More
      </div>
    </div>
  );
}

function OutcomeBar({ parts }) {
  const total = parts.reduce((a, p) => a + p.count, 0);
  return (
    <div className="w-full">
      <div className="my-wipe flex gap-[3px] h-14 sm:h-20 rounded-lg overflow-hidden">
        {parts.map(p => <div key={p.key} style={{ flex: `${p.count / total} 0 6px`, backgroundColor: TONE[p.key] }} />)}
      </div>
      <ul className="mt-4 sm:mt-7">
        {parts.map((p, i) => { const Icon = OUTCOME_ICON[p.key]; return (
          <li key={p.key} className="my-rise flex items-center gap-3 py-2 sm:py-3 border-b last:border-b-0" style={{ borderColor: "var(--c-ink-10)", "--d": `${500 + i * 110}ms` }}>
            <Icon size={18} className="shrink-0" style={{ color: TONE[p.key] }} />
            <span className="flex-1 text-sm sm:text-base">{p.label}</span>
            <span className="font-display text-xl sm:text-2xl tabular-nums">{p.count.toLocaleString("en-IN")}</span>
          </li>
        ); })}
      </ul>
    </div>
  );
}

function WallCalendar({ name, days, day }) {
  return (
    <div className="w-full max-w-[470px] mx-auto">
      <div className="font-display text-lg sm:text-2xl mb-2 sm:mb-3">{name}</div>
      <div className="grid grid-cols-7 gap-1 sm:gap-1.5 text-center">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(w => <div key={w} className="text-[11px] sm:text-xs opacity-70 pb-1">{w}</div>)}
        {days.map((x, i) => !x ? <span key={i} /> : (
          <div key={i} className="relative h-[clamp(26px,4.3vh,36px)] sm:h-[clamp(36px,5.6vh,50px)] rounded-md flex items-center justify-center text-xs sm:text-sm tabular-nums" style={{ backgroundColor: SHADE[0], color: ON_SHADE[0] }}>
            {x.count > 0 && <span className="my-cell absolute inset-0 rounded-md flex items-center justify-center font-medium" style={{ backgroundColor: SHADE[x.level], color: ON_SHADE[x.level], "--d": `${250 + x.day * 34}ms` }}>{x.day}</span>}
            {!x.count && x.day}
            {x.day === day && (
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute -inset-[7px] sm:-inset-[9px] z-10 overflow-visible" style={{ width: "calc(100% + 16px)", height: "calc(100% + 16px)" }} aria-hidden="true">
                <path className="my-draw" pathLength="1" style={{ "--d": "1700ms", "--t": ".85s" }} vectorEffect="non-scaling-stroke" fill="none" stroke="var(--c-ink)" strokeWidth="2.5" strokeLinecap="round"
                  d="M70 9C44 -3 8 14 6 50C5 82 34 97 58 94C86 90 97 66 93 42C89 18 62 4 36 11" />
              </svg>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// One turn of the dial is a day.
function DayClock({ share }) {
  const point = (h, r) => { const a = h / 24 * 2 * Math.PI; return [120 + r * Math.sin(a), 120 - r * Math.cos(a)]; };
  return (
    <figure className="w-full max-w-[min(210px,30vh)] sm:max-w-[min(380px,44vh)] mx-auto">
      <svg viewBox="0 0 240 240" className="w-full block" aria-hidden="true">
        <circle cx="120" cy="120" r="112" fill="var(--c-cream)" stroke="var(--c-ink-18)" />
        <g transform="rotate(-90 120 120)">
          <circle className="my-sector" cx="120" cy="120" r="34" fill="none" stroke="#DDBF8D" strokeWidth="68" pathLength="100" strokeDasharray="100 100" strokeDashoffset="100" />
        </g>
        <style>{`.my-sector { animation: mySector 1.7s cubic-bezier(.3,.9,.3,1) .45s both; } @keyframes mySector { from { stroke-dashoffset: 100; } to { stroke-dashoffset: ${100 - share * 100}; } }`}</style>
        {[...Array(24)].map((_, h) => { const [a, b] = point(h, 105), [c, d] = point(h, h % 6 ? 100 : 94); return <line key={h} x1={a} y1={b} x2={c} y2={d} stroke="var(--c-ink)" strokeWidth={h % 6 ? 1 : 2} strokeLinecap="round" opacity={h % 6 ? 0.45 : 1} />; })}
        {[[0, "24"], [6, "6"], [12, "12"], [18, "18"]].map(([h, t]) => { const [x, y] = point(h, 81); return <text key={t} x={x} y={y} textAnchor="middle" dominantBaseline="central" fontSize="13" fontWeight="500" fill="var(--c-ink)">{t}</text>; })}
        <line className="my-hand" style={{ "--turn": `${share * 360}deg` }} x1="120" y1="120" x2="120" y2="58" stroke="var(--c-ink)" strokeWidth="4" strokeLinecap="round" />
        <circle cx="120" cy="120" r="7" fill="var(--c-ink)" />
      </svg>
      <figcaption className="text-center text-xs sm:text-sm opacity-70 mt-2 sm:mt-4">Hours, one full turn is a day</figcaption>
    </figure>
  );
}

function PeopleRows({ rows, teams }) {
  return (
    <ul className="w-full space-y-4 sm:space-y-7">
      {rows.map((r, i) => (
        <li key={r.label} className="my-rise flex items-center gap-3 sm:gap-4" style={{ "--d": `${250 + i * 120}ms` }}>
          <span className="w-10 h-10 sm:w-12 sm:h-12 rounded-full shrink-0 flex items-center justify-center text-sm font-medium" aria-hidden="true"
            style={i === 0 ? { backgroundColor: "var(--c-gold)", color: "var(--c-ink)" } : { backgroundColor: "var(--c-paper-2)", color: "var(--c-ink)" }}>
            {teams || r.label === "Others" ? <Building2 size={18} /> : initials(r.label)}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm sm:text-base font-medium truncate">{r.label}</span>
              <span className="font-display text-xl sm:text-2xl tabular-nums">{r.count.toLocaleString("en-IN")}</span>
            </div>
            <div className="mt-1.5 h-2 rounded-full overflow-hidden" style={{ backgroundColor: "rgba(15,26,46,.07)" }}>
              <div className="my-grow h-full rounded-full" style={{ width: `${r.share * 100}%`, backgroundColor: i === 0 ? "var(--c-gold)" : "#CDBE9F", "--d": `${400 + i * 120}ms` }} />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Picture({ page }) {
  if (page.kind === "cover") return <SampleDocuments />;
  if (page.kind === "calendar") return <YearCalendar months={page.months} />;
  if (page.kind === "outcome") return <OutcomeBar parts={page.parts} />;
  if (page.kind === "month") return <WallCalendar {...page} />;
  if (page.kind === "clock") return <DayClock share={page.share} />;
  return <PeopleRows rows={page.rows} teams={page.teams} />;
}

// A sheet of SignFlow's paper with its corner turned down, like the mark.
// `motion`: "leaving" and "under" are the page being left, forward and back.
function Sheet({ motion, still, signed, children }) {
  return (
    <div className={"my-page absolute inset-0 z-[2] " + motion + (still ? " still" : "")} aria-hidden={motion === "leaving" || motion === "under" || undefined}>
      <div className="card relative w-full h-full overflow-hidden" style={{ boxShadow: "0 18px 44px -22px rgba(15,26,46,.32)" }}>
        {signed && <SignatureBackdrop ink={0.09} />}
        <div className="relative h-full">{children}</div>
      </div>
      <svg width="40" height="40" viewBox="0 0 40 40" className="absolute -top-px -right-px" aria-hidden="true">
        <path d="M0 0H40V40Z" fill="var(--c-cream)" />
        <path d="M.5 .5V30Q.5 39.500 10 39.500H39.500Z" fill="var(--c-paper-2)" stroke="rgba(15,26,46,.16)" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

// Beside the page: in the margin on a wide screen, on the page's edge on a small one.
function SideArrow({ side, onClick }) {
  const left = side === "left", Icon = left ? ChevronLeft : ChevronRight;
  return (
    <button onClick={onClick} aria-label={left ? "Previous page" : "Next page"}
      className={"my-side absolute top-1/2 -translate-y-1/2 z-[5] w-8 h-8 sm:w-11 sm:h-11 xl:w-12 xl:h-12 rounded-full flex items-center justify-center " + (left ? "-left-4 sm:-left-[22px] xl:-left-[72px]" : "-right-4 sm:-right-[22px] xl:-right-[72px]")}>
      <Icon className="w-[18px] h-[18px] sm:w-[22px] sm:h-[22px]" />
    </button>
  );
}

export function MyYearStory({ data, user, next, onNext, onClose }) {
  useScrollLock();
  // The page keeps a strip free for its scroll bar; this screen has none.
  useEffect(() => {
    const html = document.documentElement, was = html.style.scrollbarGutter;
    html.style.scrollbarGutter = "auto";
    return () => { html.style.scrollbarGutter = was; };
  }, []);
  const name = fullName(user.name);
  const story = useMemo(() => buildStory(data), [data]);
  const pages = useMemo(() => [{ kind: "cover", word: name + ",", line: "this was your year." }, ...story.pages, { kind: "end" }], [story, name]);
  const END = pages.length - 1;
  const [at, setAt] = useState({ now: 0, was: null, run: 0, back: false, still: false, wasStill: false });
  const [hold, setHold] = useState(null);                    // null | "pause" (asked for) | "back" (reading an earlier page)
  const paused = !!hold;
  const bars = useRef([]), stopped = useRef(false);
  stopped.current = paused;
  const go = (to, still = false) => setAt(a => (to < 0 || to > END || to === a.now ? a : { now: to, was: a.now, run: a.run + (to < a.now ? 1 : 0), back: to < a.now, still, wasStill: a.still }));
  // By hand. An earlier page waits to be read instead of moving on by itself;
  // going forward again carries on, unless the person had pressed Pause.
  const back = () => { if (at.now > 0) { setHold(h => h || "back"); go(at.now - 1, true); } };
  const forward = () => { if (at.now < END) { if (hold === "back") setHold(null); go(at.now + 1, hold === "pause"); } };
  const again = () => { setHold(null); setAt(a => ({ now: 0, was: a.now, run: a.run + 1, back: true, still: false, wasStill: a.still })); };
  // The left and right side of the page itself work like the arrows.
  const tapped = e => {
    if (at.now === END || e.target.closest("button") || String(window.getSelection?.() || "")) return;
    const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
    if (x < 1 / 3) back(); else if (x > 2 / 3) forward();
  };

  // The page's own clock. Paused, or in a hidden tab, it stands still.
  useEffect(() => {
    bars.current.forEach((b, i) => { if (b) b.style.transform = `scaleX(${i < at.now ? 1 : 0})`; });
    if (at.now === END) return;
    const kind = pages[at.now].kind, length = kind === "cover" ? COVER : kind === "calendar" ? CALENDAR : PAGE;
    let spent = 0, last = performance.now(), frame = 0;
    const tick = now => {
      if (!stopped.current) spent += Math.min(60, now - last);
      last = now;
      const b = bars.current[at.now]; if (b) b.style.transform = `scaleX(${Math.min(1, spent / length)})`;
      if (spent >= length) go(at.now + 1); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [at.now, at.run, pages]);
  // The page that has been turned stays only while it is moving.
  useEffect(() => {
    if (at.was == null) return;
    const t = setTimeout(() => setAt(a => ({ ...a, was: null })), TURN);
    return () => clearTimeout(t);
  }, [at.now, at.was]);

  // Keyboard and screen readers start inside the story, with no button singled out.
  const box = useRef(null);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  const keys = useRef(null);
  keys.current = e => { if (e.key === "ArrowRight") forward(); if (e.key === "ArrowLeft") back(); };
  useEffect(() => { const f = e => keys.current(e); window.addEventListener("keydown", f); return () => window.removeEventListener("keydown", f); }, []);
  useEscapeKey(true, onClose);

  const ended = at.now === END, left = END - at.now;
  const sheet = i => {
    const p = pages[i], old = i !== at.now, wentBack = at.was != null && at.was > at.now, still = old ? at.wasStill : at.still;
    return (
      <Sheet key={i + "-" + (old ? at.run - (wentBack ? 1 : 0) : at.run)} still={still} signed={p.kind === "cover"}
        motion={old ? (wentBack ? "under" : "leaving") : at.back ? "returning" : ""}>
        {p.kind === "end" ? (
          <div className="h-full flex flex-col p-5 sm:p-10 lg:p-14">
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col lg:grid lg:grid-cols-[4fr_6fr] lg:items-center gap-4 sm:gap-10 lg:gap-14 [justify-content:safe_center]">
              <div>
                <h1 className={"my-rise font-display leading-[1.08] " + (isLong(name) ? "text-2xl sm:text-4xl lg:text-5xl" : "text-3xl sm:text-5xl lg:text-6xl") + " [text-wrap:balance] pr-6 lg:pr-0"}>Thank{"\u00a0"}you, {name}</h1>
                <p className="my-rise mt-3 text-base sm:text-lg" style={{ "--d": "80ms", color: "rgba(15,26,46,.72)" }}>That was your {story.year} on SignFlow.</p>
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-3.5 sm:gap-x-10 sm:gap-y-10">
                {story.figures.map((f, k) => { const Icon = FIGURE_ICON[f.icon]; return (
                  <div key={f.icon} className="my-rise flex gap-2.5 sm:gap-4 min-w-0" style={{ "--d": `${160 + k * 90}ms` }}>
                    <span className="w-8 h-8 sm:w-12 sm:h-12 rounded-lg shrink-0 flex items-center justify-center" style={{ backgroundColor: "var(--c-gold)", color: "var(--c-cream)" }}><Icon size={18} /></span>
                    <div className="min-w-0 flex flex-col-reverse justify-end">
                      <dt className="text-xs sm:text-sm mt-0.5" style={{ color: "rgba(15,26,46,.72)" }}>{f.label}</dt>
                      <dd className="font-display text-lg sm:text-4xl leading-tight break-words">{f.value}</dd>
                    </div>
                  </div>
                ); })}
              </dl>
            </div>
            <div className="my-rise shrink-0 mt-3 sm:mt-8 pt-3 sm:pt-7 border-t flex flex-col lg:flex-row lg:items-center gap-3 sm:gap-4" style={{ borderColor: "var(--c-ink-10)", "--d": "560ms" }}>
              <div className="flex-1 font-display text-lg sm:text-2xl leading-snug">{next ? next.text : "Nothing is waiting for you. You are all caught up."}</div>
              <div className="flex flex-wrap gap-2 lg:flex-row-reverse">
                {next && <button className="btn-primary text-sm" onClick={() => onNext(next.tab)}>{next.button} <ArrowRight size={14} /></button>}
                <button className={next ? "btn-ghost text-sm max-sm:!hidden" : "btn-primary text-sm"} onClick={onClose}>Go to my dashboard</button>
                <button className="btn-ghost text-sm" onClick={again}><RotateCcw size={14} /> Watch again</button>
              </div>
            </div>
          </div>
        ) : (
          <div className="h-full flex flex-col lg:grid lg:grid-cols-[4fr_6fr] lg:items-center gap-5 lg:gap-14 p-5 sm:p-10 lg:p-14">
            <div className="shrink-0">
              <div className={"my-rise font-display break-words pr-6 lg:pr-0 " + (p.number != null ? "leading-[.95] text-7xl lg:text-8xl" : "leading-[1.06] [text-wrap:balance] " + (isLong(p.word) ? "text-4xl sm:text-5xl" : "text-5xl sm:text-6xl"))}>{p.number != null ? <Count to={p.number} still={still} /> : p.word}</div>
              <div className="my-rise font-display mt-2 lg:mt-3 text-2xl lg:text-3xl leading-tight [text-wrap:balance]" style={{ "--d": "90ms" }}>{p.line}</div>
              {p.note && <p className="my-rise mt-2 lg:mt-4 text-sm sm:text-base max-w-[34ch]" style={{ "--d": "180ms", color: "rgba(15,26,46,.72)" }}>{p.note}</p>}
            </div>
            <div className="flex-1 min-h-0 min-w-0 flex items-center justify-center"><Picture page={p} /></div>
          </div>
        )}
      </Sheet>
    );
  };

  return (
    <div ref={box} tabIndex={-1} className="my fixed inset-0 z-[60] flex flex-col overflow-hidden outline-none" data-paused={paused} style={{ backgroundColor: "var(--c-cream)", color: "var(--c-ink)" }}
      role="dialog" aria-modal="true" aria-label={`Your ${story.year} on SignFlow`}>
      <style>{CSS}</style>
      <SignatureBackdrop ink={0.24} />
      <header className="relative border-b shrink-0" style={{ borderColor: "var(--c-ink-10)", backgroundColor: "var(--c-paper)", paddingTop: "env(safe-area-inset-top, 0px)" }}>
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center gap-3">
          <img src="/signflow-logo-dark.png" alt="" width="298" height="275" className="sf-logo shrink-0" />
          <div className="font-display text-base sm:text-lg leading-tight min-w-0 flex-1 truncate">My {story.year}</div>
          <button className="btn-primary text-sm" onClick={onClose}>{ended ? <><X size={15} /> Close</> : <><SkipForward size={15} /> Skip</>}</button>
        </div>
      </header>

      <main className="relative flex-1 min-h-0 w-full max-w-6xl mx-auto px-5 sm:px-10 xl:px-16 pt-4 sm:pt-8 flex flex-col">
        <div className="relative flex-1 min-h-0 max-h-[820px] lg:max-h-[640px] my-auto w-full" onClick={tapped}>
          {/* what is left of the stack */}
          {[2, 1].map(k => left >= k && <div key={k} className="card absolute inset-0" style={{ transform: `translateY(${k * 8}px) scaleX(${1 - k * 0.018})`, zIndex: 0, backgroundColor: k === 2 ? "#F1ECDF" : "#F6F2E8" }} />)}
          {[at.now, ...(at.was != null && at.was !== at.now ? [at.was] : [])].map(sheet)}
          {at.now > 0 && <SideArrow side="left" onClick={back} />}
          {!ended && <SideArrow side="right" onClick={forward} />}
        </div>
        <nav className="shrink-0 pt-7 pb-4 sm:pb-6 flex items-center gap-2 sm:gap-3" aria-label="Pages" style={{ visibility: ended ? "hidden" : "visible", paddingBottom: "max(1rem, env(safe-area-inset-bottom, 0px))" }}>
          <button className="btn-ghost px-2.5" style={{ backgroundColor: "var(--c-paper)" }} onClick={() => setHold(h => (h ? null : "pause"))} aria-label={paused ? "Play" : "Pause"}>{paused ? <Play size={17} /> : <Pause size={17} />}</button>
          <div className="flex-1 flex items-center gap-1.5 self-stretch px-3 sm:px-4 rounded-md border" aria-hidden="true" style={{ backgroundColor: "var(--c-paper)", borderColor: "var(--c-ink-18)" }}>
            {pages.slice(0, END).map((_, i) => (
              <div key={i} className="h-1 flex-1 rounded-full overflow-hidden" style={{ backgroundColor: "#DAD6CC" }}>
                <div ref={b => { bars.current[i] = b; }} className="h-full rounded-full" style={{ backgroundColor: "var(--c-gold)", transform: "scaleX(0)", transformOrigin: "left" }} />
              </div>
            ))}
          </div>
        </nav>
      </main>
    </div>
  );
}
