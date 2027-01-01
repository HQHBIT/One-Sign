export function StyleTag() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300..800&family=IBM+Plex+Sans:wght@300;400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap');

      /* ─── Design tokens ─────────────────────────────────────────
         Use var(--c-*) anywhere in CSS or inline styles. Constants
         in src/lib/constants.js mirror these for JS-side use. */
      :root {
        --c-ink:        #0F1A2E;
        --c-ink-soft:   #1B2A4A;
        --c-cream:      #F5F1E8;
        --c-paper:      #FAF7F0;
        --c-paper-2:    #E8E3D5;
        --c-gold:       #B8894A;
        --c-gold-deep:  #A3763D;
        --c-forest:     #2D5F2F;
        --c-rust:       #9B2C2C;
        --c-rust-deep:  #7F2323;
        --c-sand:       #8B6914;
        --c-earth:      #8B4A14;

        --c-ink-08:     rgba(15,26,46,.08);
        --c-ink-10:     rgba(15,26,46,.10);
        --c-ink-18:     rgba(15,26,46,.18);
        --c-ink-25:     rgba(15,26,46,.25);
        --c-gold-15:    rgba(184,137,74,.15);
        --c-gold-18:    rgba(184,137,74,.18);
        --c-gold-35:    rgba(184,137,74,.35);

        --pill-pending-bg:           #F4E4C1;
        --pill-approved-bg:          #C8D9C5;
        --pill-approved-pending-bg:  #E8D4B8;
        --pill-rejected-bg:          #E8C5C5;
      }

      .font-display { font-family: 'Fraunces', Georgia, serif; font-optical-sizing: auto; letter-spacing: -0.01em; }
      .font-mono { font-family: 'IBM Plex Mono', monospace; }
      .grain::before {
        content: ""; position: absolute; inset: 0; pointer-events: none; opacity: 0.035;
        background-image: url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
      }
      .sig-canvas { touch-action: none; cursor: crosshair; background: var(--c-paper); }
      .tile-hover { transition: transform .2s ease, box-shadow .2s ease; }
      .tile-hover:hover { transform: translateY(-2px); box-shadow: 0 14px 40px -14px var(--c-ink-25); }
      .ink-grad { background: linear-gradient(135deg, var(--c-ink) 0%, var(--c-ink-soft) 100%); }
      /* font-size 16px on small screens so iOS Safari doesn't auto-zoom
         when an input is focused. Scaled down for tighter desktop layout. */
      input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="date"], input[type="search"],
      input[type="number"], input[type="tel"], input[type="url"], textarea, select {
        background: var(--c-paper); border: 1px solid var(--c-ink-18); border-radius: 6px;
        padding: 10px 12px; font-size: 16px; color: var(--c-ink); outline: none;
      }
      @media (min-width: 640px) {
        input:not([type]), input[type="text"], input[type="email"], input[type="password"], input[type="date"], input[type="search"],
        input[type="number"], input[type="tel"], input[type="url"], textarea, select {
          font-size: 14px;
        }
      }
      /* These rules outrank the utility classes, so the two boxes that need
         other padding say so here: room for a search icon, and a box that sits
         in a line of text or a table row. */
      input.pl-9 { padding-left: 36px; }
      input.sf-inline { padding: 4px 8px; }
      @media (min-width: 640px) { input.sf-inline { font-size: 13px; } }

      /* Select boxes. Everywhere: our own arrow, clear of the edge and of a long
         name. Where the browser lets a page draw the list (Chrome and Edge), the
         list is ours too: as wide as its box, directly under it, or above it
         when there is no room below. Phones keep their own full-screen picker. */
      select {
        appearance: none; -webkit-appearance: none; cursor: pointer; max-width: 100%; text-align: left; line-height: 1.4;
        padding-right: 34px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%230F1A2E' stroke-opacity='.6' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6l4 4 4-4'/%3E%3C/svg%3E");
        background-repeat: no-repeat; background-position: right 10px center;
      }
      select:hover:not(:disabled) { border-color: var(--c-ink-35, rgba(15,26,46,.35)); }
      select:disabled { opacity: .55; cursor: not-allowed; }
      @supports (appearance: base-select) {
        @media (min-width: 640px) and (pointer: fine) {
          select, select::picker(select) { appearance: base-select; }
          select::picker-icon { display: none; }
          /* A long name stops before the arrow. */
          select { overflow: clip; overflow-clip-margin: content-box; }
          select::picker(select) {
            box-sizing: border-box; min-width: anchor-size(width); max-width: min(440px, calc(100vw - 16px)); max-height: min(320px, 45vh);
            /* Down unless it would not fit; the browser's own rule is whichever side is roomier. */
            position-try-order: normal; position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
            margin: 4px 0; padding: 4px; overflow: auto; overscroll-behavior: contain;
            background: var(--c-paper); color: var(--c-ink); border: 1px solid var(--c-ink-18); border-radius: 10px;
            box-shadow: 0 12px 32px rgba(15,26,46,.18); font: 400 14px/1.4 'IBM Plex Sans', system-ui, sans-serif;
          }
          select option { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 7px 10px; border-radius: 6px; white-space: normal; overflow-wrap: anywhere; cursor: pointer; }
          select option:hover, select option:focus { background: rgba(15,26,46,.06); outline: none; }
          select option:focus-visible { box-shadow: inset 0 0 0 2px var(--c-gold); }
          select option:checked { background: var(--c-gold-15); font-weight: 500; }
          select option:disabled { opacity: .45; cursor: not-allowed; }
          select option::checkmark { order: 1; margin-left: auto; color: var(--c-gold-deep); }
          /* The list is drawn above the dark display's layer, so it turns itself. */
          :root:has([data-invert-layer]) select::picker(select) { filter: invert(1); }
          :root:has([data-invert-layer][data-variant="natural"]) select::picker(select) { filter: invert(1) hue-rotate(180deg); }
          :root:has([data-invert-layer][data-variant="grayscale"]) select::picker(select) { filter: invert(1) grayscale(1) contrast(1.2); }
        }
      }

      /* Popover.jsx. Above every dialog (z-50, z-60), below the dark display. */
      .sf-pop {
        position: fixed; z-index: 70; box-sizing: border-box; max-width: calc(100vw - 16px); overflow-y: auto; overscroll-behavior: contain;
        background: var(--c-paper); color: var(--c-ink); border: 1px solid var(--c-ink-10); box-shadow: 0 10px 30px rgba(15,26,46,.18);
      }
      .sf-pop button:focus-visible { outline: 2px solid var(--c-gold); outline-offset: -2px; }

      /* A button that is only an icon: small to look at, big enough to press. */
      .sf-icon-btn { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 28px; height: 28px; border-radius: 6px; transition: background .15s, opacity .15s; }
      .sf-icon-btn:hover { background: rgba(15,26,46,.07); }
      @media (pointer: coarse), (max-width: 1023px) { .sf-icon-btn { width: 36px; height: 36px; } }
      input:focus, textarea:focus, select:focus { border-color: var(--c-gold); box-shadow: 0 0 0 3px var(--c-gold-15); }
      .btn-primary { background: var(--c-ink); color: var(--c-cream); padding: 10px 18px; border-radius: 6px; font-weight: 500; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; transition: all .15s; border: 1px solid var(--c-ink); }
      .btn-primary:hover:not(:disabled) { background: var(--c-ink-soft); }
      .btn-primary:disabled { opacity: .5; cursor: not-allowed; }
      .btn-ghost { background: transparent; color: var(--c-ink); padding: 8px 14px; border-radius: 6px; font-weight: 500; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; transition: all .15s; border: 1px solid var(--c-ink-18); }
      .btn-ghost:hover { background: rgba(15,26,46,.05); }
      .btn-gold { background: var(--c-gold); color: var(--c-cream); padding: 10px 18px; border-radius: 6px; font-weight: 500; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; transition: all .15s; border: 1px solid var(--c-gold); }
      .btn-gold:hover:not(:disabled) { background: var(--c-gold-deep); }
      .btn-danger { background: var(--c-rust); color: var(--c-cream); padding: 10px 18px; border-radius: 6px; font-weight: 500; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; border: 1px solid var(--c-rust); }
      .btn-danger:hover { background: var(--c-rust-deep); }
      .pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 500; letter-spacing: .02em; text-transform: uppercase; }
      .pill-pending { background: var(--pill-pending-bg); color: var(--c-sand); }
      .pill-approved { background: var(--pill-approved-bg); color: var(--c-forest); }
      .pill-approved-pending { background: var(--pill-approved-pending-bg); color: var(--c-earth); }
      .pill-rejected { background: var(--pill-rejected-bg); color: #7A2222; }
      .card { background: var(--c-paper); border: 1px solid var(--c-ink-10); border-radius: 10px; }
      /* Smooth scrolling everywhere — feels better on iOS */
      html, body { -webkit-overflow-scrolling: touch; overflow-x: hidden; }
      /* Prevent layout shift caused by scrollbar appear/disappear on desktop */
      html { scrollbar-gutter: stable; }
      /* Remove tap-highlight blue flash on iOS */
      * { -webkit-tap-highlight-color: transparent; }
      /* Ensure images never overflow their container */
      img { max-width: 100%; height: auto; }
      /* Buttons should be at least 40x40 px so they're easy to hit on touch */
      @media (max-width: 639px) {
        button:not([class*="opacity-"]):not(.font-mono):not([style*="position: absolute"]) {
          min-height: 40px;
        }
      }
      /* A "Digitally verified" button on a document (VerifiedTag.jsx); a finger
         gets a little more than the drawn button. */
      .sf-verify-link:hover { background: rgba(255,255,255,.18); }
      .sf-verify-link:focus-visible { outline: 3px solid var(--c-gold); outline-offset: 2px; }
      @media (pointer: coarse) { .sf-verify-link::after { content: ""; position: absolute; inset: -10px -4px; } }

      /* The box filling while a finger holds the page (viewer.jsx). */
      @keyframes sfHold { from { width: 0; } to { width: 100%; } }
      .sf-hold-fill { animation: sfHold linear both; }

      @media (max-width: 639px) {
        /* WideTable.jsx: one card per row, the column's name beside its value. */
        .sf-wide table, .sf-wide tbody { display: block; width: 100%; }
        .sf-wide thead { display: none; }
        .sf-wide tbody tr { display: block; padding: 12px 16px; }
        .sf-wide tbody td { display: grid; grid-template-columns: 6.25rem minmax(0, 1fr); column-gap: 12px; align-items: baseline; padding: 3px 0;
          max-width: none !important; overflow: visible !important; white-space: normal; text-align: left; overflow-wrap: anywhere; }
        .sf-wide tbody td::before { content: attr(data-label); font: 400 10px/1.5 'IBM Plex Sans', sans-serif; letter-spacing: .06em; text-transform: uppercase; color: var(--c-ink); opacity: .6; }
        .sf-wide tbody td > * { grid-column: 2; justify-self: start; max-width: 100%; }
        .sf-wide tbody td .truncate { white-space: normal; }
        /* An arrow column says nothing in a card. */
        .sf-wide tbody td:first-child:has(> svg:only-child) { display: none; }
        /* The first column names the row, so it is the card's title. */
        .sf-wide tbody td:first-child, .sf-wide tbody td:first-child:has(> svg:only-child) + td { display: block; padding-bottom: 6px; font-size: 14px; font-weight: 500; }
        .sf-wide tbody td:first-child::before, .sf-wide tbody td:first-child:has(> svg:only-child) + td::before, .sf-wide tbody td[colspan]::before { content: none; }
        .sf-wide tbody td[colspan] { display: block; }
        .sf-wide tbody td:empty { display: none; }

        /* The document flow's steps run down the screen instead of off its side. */
        .sf-path { flex-direction: column; overflow: visible; }
        .sf-path > div { flex: none !important; flex-direction: column; width: 100%; padding-left: 0; }
        .sf-path-card { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
        .sf-path-card > .sf-path-name { flex: 1 1 60%; }
        .sf-path-card > .sf-path-who { flex: 0 0 100%; margin: 0 0 2px; padding-left: 40px; }
        .sf-path-card > .sf-path-foot { min-height: 0; flex: 1 1 40%; }
        .sf-path-arrow { width: 100% !important; height: 22px; }
        .sf-path-arrow svg { transform: rotate(90deg); }
      }
      /* Between a phone and a full screen the same tables stay tables, but fold
         their lines instead of running off the side. */
      @media (min-width: 640px) and (max-width: 1279px) {
        .sf-wide th, .sf-wide td { white-space: normal; padding-left: 8px; padding-right: 8px; overflow-wrap: break-word; }
      }
      .divider-rule { height: 1px; background: linear-gradient(to right, transparent, var(--c-ink-18), transparent); }
      @keyframes slideIn { from { transform: translateY(10px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
      .anim-in { animation: slideIn .3s ease; }
      /* The header logo. Sized here because the img rule above outranks utilities. */
      .sf-logo { height: 40px; width: auto; max-width: none; }
      @media (min-width: 640px) { .sf-logo { height: 48px; } }
      @keyframes logoGlow {
        0%, 100% { filter: drop-shadow(0 0 20px rgba(184,137,74,.2)); }
        50% { filter: drop-shadow(0 0 40px var(--c-gold-35)); }
      }
      .logo-glow { animation: logoGlow 4s ease-in-out infinite; }
      @keyframes fadeUp {
        from { transform: translateY(18px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
      }
      .fade-up { animation: fadeUp .7s ease both; }
      .fade-up-d1 { animation-delay: .12s; }
      .fade-up-d2 { animation-delay: .24s; }
      .fade-up-d3 { animation-delay: .36s; }
      @keyframes spin { from { transform: rotate(0); } to { transform: rotate(360deg); } }
      .anim-spin { animation: spin 1s linear infinite; }
    `}</style>
  );
}
