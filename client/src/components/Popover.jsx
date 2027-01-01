// ============================================================
//   POPOVER: every pop-up menu in the app
//   ------------------------------------------------------------
//   Opens against the thing that was pressed: under it, or above it when there
//   is more room there; lined up with one of its edges; never past the edge of
//   the screen; and scrolling inside itself when it is taller than the space.
//
//   It is drawn at the top of the app rather than inside the button, so a card
//   or table that clips its contents cannot cut it. It stays inside the app's
//   root element (not <body>) for the app's fonts and the dark display modes.
// ============================================================
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placePopover } from "../lib/placePopover.js";

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), a[href]";

/**
 * @param anchor   ref to the element it opens against; presses on it are left to it
 * @param align    "left" | "right": which edges line up
 * @param onClose  pressed outside, Escape, or its button scrolled out of sight
 */
export function Popover({ anchor, align = "left", width, minWidth, onClose, className = "", children, ...rest }) {
  const ref = useRef(null);
  const [at, setAt] = useState(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const pop = ref.current;
    const place = () => {
      if (!anchor.current || !pop) return;
      const a = anchor.current.getBoundingClientRect();
      const screen = { width: document.documentElement.clientWidth, height: window.innerHeight };
      if (a.bottom < 0 || a.top > screen.height) { close.current(); return; }
      // scrollHeight, not offsetHeight: the height it would like, not the one it was given.
      const border = pop.offsetHeight - pop.clientHeight;
      const next = placePopover(a, { w: pop.offsetWidth, h: pop.scrollHeight + border }, screen, align);
      setAt((was) => (was && was.left === next.left && was.top === next.top && was.maxHeight === next.maxHeight ? was : next));
    };
    place();
    const sized = new ResizeObserver(place);
    sized.observe(pop);
    for (const child of pop.children) sized.observe(child);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { sized.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor, align]);

  useEffect(() => {
    const press = (e) => { if (!ref.current?.contains(e.target) && !anchor.current?.contains(e.target)) close.current(); };
    const key = (e) => {
      if (e.key === "Escape") {
        // Only the menu closes, not a dialog it was opened from.
        e.stopPropagation();
        const button = anchor.current?.matches(FOCUSABLE) ? anchor.current : anchor.current?.querySelector(FOCUSABLE);
        close.current();
        button?.focus();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const items = [...(ref.current?.querySelectorAll(FOCUSABLE) || [])];
      if (!items.length) return;
      e.preventDefault();
      const now = items.indexOf(document.activeElement);
      const step = e.key === "ArrowDown" ? 1 : -1;
      items[now < 0 ? (step > 0 ? 0 : items.length - 1) : (now + step + items.length) % items.length].focus();
    };
    document.addEventListener("mousedown", press);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", press); document.removeEventListener("keydown", key, true); };
  }, [anchor]);

  return createPortal(
    <div ref={ref} data-pop className={`sf-pop rounded-lg text-sm ${className}`} {...rest}
      style={{ left: at?.left ?? 0, top: at?.top ?? 0, maxHeight: at?.maxHeight, width, minWidth, visibility: at ? "visible" : "hidden" }}>
      {children}
    </div>,
    document.querySelector("[data-app-root]") || document.body,
  );
}

/** A button and its menu. `children` is given a function that closes the menu. */
export function MenuButton({ button, className, align, minWidth, children, ...rest }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = () => setOpen(false);
  return (
    <>
      <button ref={ref} type="button" className={className} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)} {...rest}>{button}</button>
      {open && <Popover anchor={ref} align={align} minWidth={minWidth} onClose={close}>{children(close)}</Popover>}
    </>
  );
}
