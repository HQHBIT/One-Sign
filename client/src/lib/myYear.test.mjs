// node src/lib/myYear.test.mjs   (from client/)
import assert from "node:assert/strict";
import { buildStory, monthGrid, nextStep, ordinal, spoken } from "./myYear.js";
const H = 3600000, m = o => Array.from({ length: 12 }, (_, i) => o[i] || 0);
const base = { year: 2026, mode: "send", total: 128, outcome: [["signed", 112], ["withdrawn", 9], ["rejected", 4], ["waiting", 3]], months: m({ 8: 60, 9: 68 }), days: { "09-04": 60, "10-12": 7, "10-13": 61 }, speed: [79, 22, 11], usual: 9.4 * H, people: [["Husain", 46], ["Sakina", 40], ["Ali", 11], ["Others", 15]], sent: 128, signed: 0 };
let n = 0; const t = (name, f) => { f(); n++; console.log("  PASS  " + name); };
const kinds = s => s.pages.map(p => p.kind), page = (s, k) => s.pages.find(p => p.kind === k);
t("a full story, with exact figures", () => {
  const s = buildStory(base); assert.deepEqual(kinds(s), ["calendar", "outcome", "month", "clock", "people"]);
  assert.equal(page(s, "calendar").note, "On 3 different days."); assert.deepEqual(page(s, "calendar").months.map(x => [x.name, x.count]), [["September", 60], ["October", 68]]);
  assert.equal(page(s, "month").note, "68 documents. The 13th was the busiest day, with 61."); assert.equal(page(s, "clock").word, "9 hours"); assert.equal(page(s, "clock").note, "79 of 112 were signed within a day.");
  assert.deepEqual(s.figures.map(f => f.value), ["128", "112", "October", "9 hours"]);
});
t("the calendar puts days under the right weekday", () => { const g = monthGrid(2026, 10, { "11-12": 5 }, 5); assert.equal(g.indexOf(null), 0); assert.equal(g.filter(x => !x).length, 6); assert.equal(g.length, 36); assert.equal(g.find(x => x?.day === 12).level, 4); assert.equal(g.findIndex(x => x?.day === 12) % 7, 3); });   // 12 Nov 2026 is a Thursday
t("time is said the way people say it", () => assert.deepEqual([20000, 25 * 60000, H, 30 * H, 47.6 * H, 72 * H].map(spoken), ["1 minute", "25 minutes", "1 hour", "30 hours", "48 hours", "3 days"]));
t("ordinals", () => assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 31].map(ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "31st"]));
t("one document still makes a story", () => { const s = buildStory({ ...base, total: 1, outcome: [["waiting", 1]], months: m({ 11: 1 }), days: { "12-01": 1 }, speed: null, usual: null, people: null, sent: 1 }); assert.deepEqual(kinds(s), ["calendar", "outcome"]); assert.equal(page(s, "calendar").line, "document sent"); assert.equal(page(s, "calendar").note, "All on one day."); assert.equal(page(s, "outcome").line, "still waiting"); });
t("a slow year is told honestly", () => { const s = buildStory({ ...base, speed: [0, 2, 9], usual: 100 * H }); assert.equal(page(s, "clock").word, "4 days"); assert.equal(page(s, "clock").share, 1); assert.equal(page(s, "clock").note, "2 of 11 were signed within three days."); });
t("someone who only signs still ends on four figures", () => { const s = buildStory({ ...base, mode: "sign", total: 119, outcome: [["signed", 112], ["rejected", 7]], sent: 0, signed: 112 }); assert.deepEqual(s.figures.map(x => x.value), ["119", "112", "October", "9 hours"]); assert.equal(page(s, "people").teams, true); });
t("the last step opens the right list", () => { assert.equal(nextStep({ role: "approver", turn: 3 }).tab, "pending"); assert.equal(nextStep({ role: "requestor", turn: 1 }).tab, "awaiting-sig"); assert.equal(nextStep({ role: "executive_assistant", open: 2 }).tab, "pending"); assert.equal(nextStep({ role: "requestor", returned: 1 }).tab, "returned"); assert.equal(nextStep({ role: "executive", open: 1 }).tab, "my-requests"); assert.equal(nextStep({ role: "admin", turn: 3 }), null); assert.equal(nextStep({ role: "requestor", turn: 0, returned: 0, open: 0 }), null); });
console.log(`\n  ${n} passed, 0 failed`);
