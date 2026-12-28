import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CalendarDays, CheckCircle2, Clock, FileText, Pause, Play, RotateCcw, SkipForward, X } from "lucide-react";
import { api } from "../api.js";
import { isHqhbBox } from "../lib/deployment.js";
import { buildStory } from "../lib/myYear.js";
import { useEscapeKey, useScrollLock } from "../lib/useBackHandler.js";

// ============================================================
//   MY 2026 — a short animated look back at one person's own year (HQHB)
//   ------------------------------------------------------------
//   Opens by itself once after sign-in; Skip closes it at any moment and it
//   does not come back by itself. "My 2026" in the profile menu replays it.
//   Drawn live from the person's own figures: every small sheet is a document,
//   and the same sheets are regrouped from scene to scene.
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

const INK = [15, 26, 46], GOLD = [184, 137, 74], SAND = [205, 193, 167];
const TONES = { forest: [45, 95, 47], rust: [155, 44, 44], earth: [139, 74, 20], gold: GOLD, sand: SAND, ink: [27, 42, 74] };
const HELLO = 2800, FIRST = 4400, EACH = 4600, LEAVE = 1100, RATIO = 0.76;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const inOut = x => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2), out = x => 1 - (1 - x) ** 3;
const mix = (a, b, p) => a.map((v, i) => v + (b[i] - v) * p), rgb = c => `rgb(${c.map(Math.round)})`;

// Which group each sheet belongs to in every scene (-1: not in this one). Fixed,
// so the same sheet can be followed from scene to scene.
function assignSheets(story) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const list = s => s.groups.flatMap((g, i) => Array(g.sheets).fill(i));
  const first = shuffle(list(story.scenes[0]));
  return story.scenes.map((s, k) => {
    if (k === 0) return first;
    if (!s.subset) return list(s);
    const own = shuffle(list(s)); let i = 0;
    return first.map(g => (g === 0 && i < own.length ? own[i++] : -1));
  });
}

// Where every sheet sits in every scene, for a drawing area of W × H.
function place(story, of, W, H) {
  const n = story.sheets, ids = [...Array(n).keys()], pad = Math.max(14, W * 0.045);
  const z = { x: pad, y: pad, w: W - pad * 2, h: H - pad * 2 }, most = Math.min(W, H) * 0.13, labels = [];
  const wall = order => {
    let w = most;
    for (; w > 2; w -= 0.25) { const c = Math.floor(z.w / (w * 1.28)); if (c && Math.ceil(n / c) * w / RATIO * 1.2 <= z.h) break; }
    const c = Math.min(n, Math.floor(z.w / (w * 1.28))), ox = z.x + (z.w - c * w * 1.28 + w * 0.28) / 2, oy = z.y + (z.h - Math.ceil(n / c) * w / RATIO * 1.2) / 2, P = [];
    order.forEach((id, i) => { P[id] = { x: ox + (i % c) * w * 1.28, y: oy + Math.floor(i / c) * w / RATIO * 1.2, w }; });
    return P;
  };
  const spots = [wall(ids)];
  story.scenes.forEach((s, k) => {
    const G = s.groups.length, max = Math.max(...s.groups.map(g => g.sheets)), seen = Array(G).fill(0), L = [];
    let P;
    if (s.layout === "wall") P = wall([...ids].sort((a, b) => of[k][a] - of[k][b] || a - b));
    else if (s.layout === "columns") {
      const cw = z.w / G, foot = z.y + z.h - 24; let w = most, per = 1;
      for (; w > 2; w -= 0.25) { per = Math.floor(cw * 0.82 / (w * 1.22)); if (per && Math.ceil(max / per) * w / RATIO * 1.16 <= z.h - 50) break; }
      P = ids.map(i => {
        const g = of[k][i]; if (g < 0) return { ...spots[k][i], gone: true };
        const j = seen[g]++;
        return { x: z.x + g * cw + (cw - per * w * 1.22 + w * 0.22) / 2 + (j % per) * w * 1.22, y: foot - (Math.floor(j / per) + 1) * w / RATIO * 1.16, w };
      });
      s.groups.forEach((g, i) => L.push({ x: z.x + (i + 0.5) * cw, y: foot + 19, t: g.label, a: "center" },
        { x: z.x + (i + 0.5) * cw, y: foot - Math.ceil(g.sheets / per) * w / RATIO * 1.16 - 8, t: g.count, a: "center", b: true }));
    } else {
      const rh = z.h / G; let w = most, lines = 1;
      for (; w > 2; w -= 0.25) { lines = Math.floor((rh - 34) / (w / RATIO * 1.16)); if (lines && Math.ceil(max / lines) * w * 1.22 <= z.w - 46) break; }
      P = ids.map(i => {
        const g = of[k][i]; if (g < 0) return { ...spots[k][i], gone: true };
        const j = seen[g]++;
        return { x: z.x + Math.floor(j / lines) * w * 1.22, y: z.y + g * rh + 24 + (j % lines) * w / RATIO * 1.16, w };
      });
      s.groups.forEach((g, i) => L.push({ x: z.x, y: z.y + i * rh + 14, t: g.label, a: "left" },
        { x: z.x + Math.ceil(g.sheets / lines) * w * 1.22 + 8, y: z.y + i * rh + 24 + lines * w / RATIO * 0.58 + 5, t: g.count, a: "left", b: true }));
    }
    spots.push(P); labels.push(L);
  });
  const w = Math.min(most * 1.1, 60);
  spots.push(ids.map(i => ({ x: W / 2 - w / 2 + ((i * 7) % 9 - 4) * 0.6, y: H / 2 - w * 0.65 - (i / n) * 14, w })));
  return { spots, labels, W, H };
}

function drawSheet(c, x, y, w, colour, alpha, turn) {
  const h = w / RATIO, r = Math.min(3, w * 0.12);
  c.save(); c.globalAlpha = alpha; c.translate(x + w / 2, y + h / 2); c.rotate(turn);
  c.fillStyle = rgb(colour); c.beginPath();
  if (c.roundRect) c.roundRect(-w / 2, -h / 2, w, h, r); else c.rect(-w / 2, -h / 2, w, h);
  c.fill();
  if (w > 9) {                                                // two lines of text and a signature
    c.strokeStyle = "rgba(250,247,240,.6)"; c.lineWidth = Math.max(0.8, w * 0.045); c.beginPath();
    for (const l of [-0.24, -0.06]) { c.moveTo(-w * 0.28, h * l); c.lineTo(w * 0.28, h * l); }
    c.moveTo(-w * 0.02, h * 0.27); c.quadraticCurveTo(w * 0.08, h * 0.1, w * 0.13, h * 0.27); c.quadraticCurveTo(w * 0.18, h * 0.36, w * 0.28, h * 0.2); c.stroke();
  }
  c.restore();
}

const SIGNATURE = "M10 130C40 40 78 20 70 92C64 146 38 172 34 148C30 118 96 96 120 104C140 111 112 142 126 142C146 142 150 104 164 104C176 104 160 140 176 140C196 140 204 60 222 46C236 36 214 142 232 142C250 142 258 108 276 106C292 105 276 140 294 140C318 140 330 112 400 96";
function drawSignature(c, W, H, p) {
  const s = Math.min(W / 560, H / 300, 1.25);
  c.save(); c.translate((W - 410 * s) / 2, (H - 190 * s) / 2); c.scale(s, s); c.lineCap = c.lineJoin = "round";
  c.strokeStyle = rgb(GOLD); c.lineWidth = 2; c.beginPath(); c.moveTo(-10, 178); c.lineTo(420, 178); c.stroke();
  c.strokeStyle = rgb(INK); c.lineWidth = 5; c.setLineDash([1300, 1300]); c.lineDashOffset = 1300 * (1 - p); c.stroke(new Path2D(SIGNATURE));
  c.restore();
}

const ICONS = { sent: FileText, signed: CheckCircle2, month: CalendarDays, quick: Clock };
const firstName = n => String(n || "").trim().split(/\s+/)[0] || "Hello";

export function MyYearStory({ data, user, next, onNext, onClose }) {
  useScrollLock();
  useEscapeKey(true, onClose);
  // The page keeps a strip free for its scroll bar; this screen has none.
  useEffect(() => {
    const html = document.documentElement, was = html.style.scrollbarGutter;
    html.style.scrollbarGutter = "auto";
    return () => { html.style.scrollbarGutter = was; };
  }, []);
  const story = useMemo(() => buildStory(data), [data]);
  const of = useMemo(() => assignSheets(story), [story]);
  const times = useMemo(() => [HELLO, FIRST, ...story.scenes.map(() => EACH), LEAVE], [story]);
  const [ended, setEnded] = useState(false);
  const [paused, setPaused] = useState(false);
  const [round, setRound] = useState(0);
  const canvas = useRef(null), texts = useRef([]), bars = useRef([]), clock = useRef(0), stopped = useRef(false);
  stopped.current = paused;

  useEffect(() => {
    if (ended) return;
    const el = canvas.current, c = el.getContext("2d"), E = times.length - 1, total = times.reduce((a, b) => a + b, 0);
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let map = null, frame = 0, last = performance.now();
    const colour = (i, k) => {
      if (k < 0) return GOLD;
      const s = story.scenes[k], g = of[k][i];
      return g < 0 ? SAND : s.groups[g].tone ? TONES[s.groups[g].tone] : s.best === g ? GOLD : SAND;
    };
    const paint = (at) => {
      let i = 0, s = 0; while (i < E && at >= s + times[i]) s += times[i++];
      let t = at - s; if (calm) t = i === E ? 0 : times[i] * 0.75;
      const W = el.clientWidth, H = el.clientHeight, r = window.devicePixelRatio || 1;
      if (!W || !H) return;
      if (!map || map.W !== W || map.H !== H) { map = place(story, of, W, H); el.width = Math.round(W * r); el.height = Math.round(H * r); }
      c.setTransform(r, 0, 0, r, 0, 0); c.clearRect(0, 0, W, H);
      if (i === 0) { c.globalAlpha = 1 - clamp((t - (HELLO - 350)) / 300); drawSignature(c, W, H, inOut(clamp((t - 200) / 1700))); c.globalAlpha = 1; }
      else for (let k = 0; k < story.sheets; k++) {
        const f = k / story.sheets, B = map.spots[i - 1][k];
        if (i === 1) {
          const p = out(clamp((t - f * 1900) / 650)); if (p <= 0) continue;
          drawSheet(c, B.x, B.y - (1 - p) * H * 0.5, B.w, GOLD, clamp(p * 2.5), (1 - p) * ((k % 7) - 3) * 0.13);
        } else {
          const A = map.spots[i - 2][k], p = inOut(clamp((t - f * 500) / (i === E ? 500 : 800))), m = Math.sin(p * Math.PI);
          const shown = (A.gone ? 0 : 1) + ((B.gone ? 0 : 1) - (A.gone ? 0 : 1)) * p;
          if (shown > 0.01) drawSheet(c, A.x + (B.x - A.x) * p, A.y + (B.y - A.y) * p - m * H * 0.03, A.w + (B.w - A.w) * p,
            i === E ? mix(colour(k, E - 3), GOLD, p) : mix(colour(k, i - 3), colour(k, i - 2), p), shown, m * ((k % 5) - 2) * 0.09);
        }
      }
      if (i >= 2 && i < E) {
        c.fillStyle = rgb(INK); c.globalAlpha = clamp((t - 1050) / 350) * (1 - clamp((t - (EACH - 160)) / 160));
        const size = W < 420 ? 12 : 14;
        for (const l of map.labels[i - 2]) { c.textAlign = l.a; c.font = `${l.b ? 600 : 400} ${size}px 'IBM Plex Sans', system-ui, sans-serif`; c.fillText(l.t, l.x, l.y); }
        c.globalAlpha = 1;
      }
      texts.current.forEach((x, j) => {
        if (!x) return;
        const p = j === i ? out(clamp((t - 100) / 450)) : 0, q = j === i ? clamp((t - (times[i] - 240)) / 220) : 0;
        x.style.opacity = p * (1 - q); x.style.transform = `translateY(${(1 - p) * 14}px)`; x.setAttribute("aria-hidden", String(j !== i));
        const num = x.querySelector("[data-n]");
        if (num && j === i) num.textContent = Math.round(out(clamp((t - 120) / (i === 1 ? 2300 : 1000))) * num.dataset.n).toLocaleString("en-IN");
      });
      bars.current.forEach((b, j) => { if (b) b.style.width = `${(j < i ? 1 : j > i ? 0 : clamp((at - s) / times[i])) * 100}%`; });
    };
    const tick = (now) => {
      if (!stopped.current) clock.current += Math.min(60, now - last);   // a hidden tab does not run ahead
      last = now;
      if (clock.current >= total) { setEnded(true); return; }
      paint(clock.current); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ended, round, story, of, times]);

  const again = () => { clock.current = 0; setPaused(false); setEnded(false); setRound(r => r + 1); };
  const name = firstName(user.name);
  const label = "text-[10px] sm:text-xs tracking-widest uppercase opacity-60";
  const scene = (s, i) => (
    <div key={i} ref={x => { texts.current[i + 1] = x; }} className="absolute inset-x-0 top-0 lg:top-1/2" style={{ opacity: 0 }}>
      <div className="lg:-translate-y-1/2">
        <div className={label}>{s.kicker}</div>
        {s.word
          ? <div className="font-display mt-1 leading-[1.05] text-4xl sm:text-5xl lg:text-6xl break-words">{s.word}</div>
          : <div className="font-display mt-1 leading-none text-6xl sm:text-7xl lg:text-8xl" data-n={s.number}>0</div>}
        <div className="font-display mt-2 text-xl sm:text-2xl lg:text-3xl leading-tight">{s.line}</div>
        {s.legend ? (
          <div className="mt-3 sm:mt-5 grid grid-cols-2 lg:grid-cols-1 gap-x-4 gap-y-1 sm:gap-y-2 text-sm">
            {s.groups.map(g => (
              <div key={g.label} className="flex items-center gap-2.5">
                <span className="w-3 h-4 rounded-sm shrink-0" style={{ backgroundColor: rgb(TONES[g.tone]) }} />
                <span className="font-medium">{g.count.toLocaleString("en-IN")}</span><span className="opacity-70">{g.label}</span>
              </div>
            ))}
          </div>
        ) : s.note && <div className="mt-2 sm:mt-3 text-sm opacity-60">{s.note}</div>}
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[60] flex flex-col overflow-y-auto" style={{ backgroundColor: "var(--c-cream)", color: "var(--c-ink)" }}
      role="dialog" aria-modal="true" aria-label={`Your ${story.year} on SignFlow`}>
      <header className="border-b shrink-0" style={{ borderColor: "var(--c-ink-10)", backgroundColor: "var(--c-paper)", paddingTop: "env(safe-area-inset-top, 0px)" }}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 md:px-10 py-3 sm:py-4 flex items-center gap-3">
          <img src="/icons/icon-192.v2.png" alt="" className="w-8 h-8 rounded-md shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-display text-base sm:text-lg leading-tight truncate">HQHB · SignFlow</div>
            <div className="text-[9px] sm:text-[10px] tracking-widest uppercase opacity-50">Your {story.year}</div>
          </div>
          {!ended && (
            <button className="btn-ghost text-sm" onClick={() => setPaused(p => !p)} aria-label={paused ? "Play" : "Pause"}>
              {paused ? <Play size={15} /> : <Pause size={15} />}<span className="hidden sm:inline">{paused ? "Play" : "Pause"}</span>
            </button>
          )}
          <button className="btn-primary text-sm" onClick={onClose} autoFocus>{ended ? <><X size={15} /> Close</> : <><SkipForward size={15} /> Skip</>}</button>
        </div>
      </header>

      {!ended ? (
        <div className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 md:px-10 py-4 sm:py-8 flex flex-col min-h-[480px]">
          <div className="flex gap-1.5 mb-5 sm:mb-8" aria-hidden="true">
            {times.slice(0, -1).map((_, i) => (
              <div key={i} className="h-1 flex-1 rounded-full overflow-hidden" style={{ backgroundColor: "var(--c-ink-10)" }}>
                <div ref={b => { bars.current[i] = b; }} className="h-full" style={{ width: 0, backgroundColor: "var(--c-gold)" }} />
              </div>
            ))}
          </div>
          <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[5fr_7fr] gap-4 lg:gap-12">
            <div className="relative h-[205px] sm:h-[250px] lg:h-auto shrink-0">
              <div ref={x => { texts.current[0] = x; }} className="absolute inset-x-0 top-0 lg:top-1/2" style={{ opacity: 0 }}>
                <div className="lg:-translate-y-1/2">
                  <div className={label}>SignFlow, {story.year}</div>
                  <div className="font-display mt-1 leading-[1.05] text-5xl sm:text-6xl lg:text-7xl break-words">{name},</div>
                  <div className="font-display mt-2 text-xl sm:text-2xl lg:text-3xl">this was your year.</div>
                </div>
              </div>
              {[story.first, ...story.scenes].map(scene)}
            </div>
            <div className="card flex-1 min-h-[220px] relative overflow-hidden"><canvas ref={canvas} className="absolute inset-0 w-full h-full" aria-hidden="true" /></div>
          </div>
        </div>
      ) : (
        <div className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 md:px-10 py-8 sm:py-12 flex flex-col justify-center anim-in">
          <div className={label}>Your {story.year}</div>
          <h1 className="font-display mt-1 text-3xl sm:text-4xl md:text-5xl lg:text-6xl leading-[1.05]">Thank you, {name}</h1>
          <div className="mt-6 sm:mt-8 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5">
            {story.tiles.map(t => { const Icon = ICONS[t.icon]; return (
              <div key={t.icon} className="card p-4 sm:p-6 min-w-0">
                <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-lg flex items-center justify-center mb-4 sm:mb-7" style={{ backgroundColor: "var(--c-gold)", color: "var(--c-cream)" }}><Icon size={20} /></div>
                <div className="font-display text-2xl sm:text-4xl leading-tight break-words">{typeof t.value === "number" ? t.value.toLocaleString("en-IN") : t.value}</div>
                <div className="text-xs sm:text-sm opacity-60 mt-1">{t.label}</div>
              </div>
            ); })}
          </div>
          <div className="card mt-3 sm:mt-5 p-4 sm:p-6 flex flex-col md:flex-row md:items-center gap-4">
            <div className="flex-1 font-display text-lg sm:text-xl leading-snug">{next ? next.text : "Nothing is waiting for you. You are all caught up."}</div>
            <div className="flex flex-wrap gap-2">
              <button className="btn-ghost text-sm" onClick={again}><RotateCcw size={14} /> Watch again</button>
              <button className={next ? "btn-ghost text-sm" : "btn-primary text-sm"} onClick={onClose}>Go to my dashboard</button>
              {next && <button className="btn-gold text-sm" onClick={() => onNext(next.tab)}>{next.button} <ArrowRight size={14} /></button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
