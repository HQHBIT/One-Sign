const EDGE = 8;   // kept clear at the screen's edge
const GAP = 6;    // between the button and the menu

// Where a w x h menu goes. Pure, so it can be tested (placePopover.test.mjs).
export function placePopover(anchor, { w, h }, screen, align = "left") {
  const below = screen.height - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  const up = h > below && above > below;
  const room = Math.max(up ? above : below, 120);
  const height = Math.min(h, room);
  const wanted = align === "right" ? anchor.right - w : anchor.left;
  const left = Math.max(EDGE, Math.min(wanted, screen.width - w - EDGE));
  const top = up ? anchor.top - GAP - height : anchor.bottom + GAP;
  return { left, top: Math.max(EDGE, Math.min(top, screen.height - height - EDGE)), maxHeight: room, up };
}
