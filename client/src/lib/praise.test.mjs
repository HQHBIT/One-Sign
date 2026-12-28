// node src/lib/praise.test.mjs   (from client/)
import assert from "node:assert/strict";
import { praiseFor } from "./praise.js";
let n = 0; const t = (name, f) => { f(); n++; console.log("  PASS  " + name); };
t("nobody is praised for nothing", () => { assert.equal(praiseFor([], 2026), null); assert.equal(praiseFor(undefined, 2026), null); assert.equal(praiseFor([{ kind: "new", rank: 1, value: 1 }], 2026), null); });
t("first place says so", () => { const p = praiseFor([{ kind: "signed", rank: 1, value: 1312 }, { kind: "quick", rank: 3, value: 9 * 3600000 }], 2026); assert.equal(p.text, "You signed more documents than anyone else at HQHB in 2026."); assert.deepEqual(p.figures.map(f => [f.value, f.place]), [["1,312", "First at HQHB"], ["9 hours", "Top three"]]); });
t("second and third are told top three, not their exact place", () => { for (const rank of [2, 3]) assert.equal(praiseFor([{ kind: "sent", rank, value: 40 }], 2026).text, "You are one of the top three senders at HQHB in 2026."); });
console.log(`\n  ${n} passed, 0 failed`);
