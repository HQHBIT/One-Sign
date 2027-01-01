// node src/lib/placePopover.test.mjs
import assert from "node:assert/strict";
import { placePopover } from "./placePopover.js";

const box = (left, top, w = 40, h = 40) => ({ left, top, right: left + w, bottom: top + h });
const pc = { width: 1366, height: 768 }, phone = { width: 320, height: 600 };

let p = placePopover(box(100, 100), { w: 200, h: 150 }, pc);
assert.deepEqual([p.left, p.top, p.up], [100, 146, false]);
p = placePopover(box(1000, 100), { w: 200, h: 150 }, pc, "right");
assert.equal(p.left + 200, 1040);
// the bell on a phone: its button is mid-screen and the menu is nearly as wide
p = placePopover(box(150, 20), { w: 304, h: 300 }, phone, "right");
assert.equal(p.left, 8);
// no room below: above, touching its button
p = placePopover(box(100, 700), { w: 200, h: 150 }, pc);
assert.deepEqual([p.up, p.top + 150], [true, 694]);

// anywhere, any size: on the screen and never over its own button
let n = 0;
for (const s of [pc, phone, { width: 820, height: 1100 }, { width: 844, height: 390 }])
  for (let x = 0; x <= s.width - 40; x += 23) for (let y = 0; y <= s.height - 40; y += 29)
    for (const [w, h] of [[150, 80], [240, 440], [304, 900]]) for (const align of ["left", "right"]) {
      const a = box(x, y), q = placePopover(a, { w, h }, s, align), H = Math.min(h, q.maxHeight);
      assert.ok(q.left >= 8 && q.left + w <= s.width - 8 && q.top >= 8 && q.top + H <= s.height - 8, JSON.stringify({ a, q, w, h, s }));
      assert.ok(q.up ? q.top + H <= a.top : q.top >= a.bottom, "covers its button " + JSON.stringify({ a, q, h, s }));
      n++;
    }
console.log(`ALL POPOVER RULES PASSED (${n} placements)`);
