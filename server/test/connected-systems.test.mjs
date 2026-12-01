// The rules behind Admin → Integrations that need no server and no database:
// keys, return addresses, who the Super Admin is, how a call is grouped, and
// what the hand-over guide contains.
//
// Usage (from the repo root): node server/test/connected-systems.test.mjs
import {
  hashKey, newKey, keyMatches, parseOrigins, validSlug, slugFromName, isSuperAdmin, superAdminEmail, OLD_KEY_GRACE_MS,
} from "../src/connectedSystems.js";
import { outcomeOf } from "../src/connectLog.js";
import { guideFor, ERROR_WORDS, KEY_WORDS, panelNotes } from "../src/integrationGuide.js";

let fail = 0, pass = 0;
const check = (n, c, extra = "") => { console.log(`${c ? "PASS" : "FAIL"}  ${n}${!c && extra ? "  — " + extra : ""}`); c ? pass++ : fail++; };

// ---------- addresses ----------
{
  const a = parseOrigins("https://hrms.example.org/approvals/1, http://localhost:3253\nhttps://hrms.example.org");
  check("origins: path dropped, duplicates merged, http kept", JSON.stringify(a.origins) === JSON.stringify(["https://hrms.example.org", "http://localhost:3253"]) && a.rejected.length === 0, JSON.stringify(a));
  const b = parseOrigins("ftp://x.org, not a url, https://ok.org");
  check("origins: ftp and plain words rejected, the good one kept", b.origins.join() === "https://ok.org" && b.rejected.includes("ftp://x.org") && b.rejected.includes("not"), JSON.stringify(b));
  check("origins: empty text is an empty list", parseOrigins("").origins.length === 0 && parseOrigins(null).rejected.length === 0);
  check("origins: javascript: is rejected", parseOrigins("javascript:alert(1)").origins.length === 0);
}

// ---------- names ----------
check("slug: hrms and facts-2 are fine", validSlug("hrms") && validSlug("facts-2"));
check("short name from a name: FACTS, Finance App 2, leading digits and symbols",
  slugFromName("FACTS") === "facts" && slugFromName("Finance App 2") === "finance-app-2" && slugFromName("  2nd -- Payroll!! ") === "nd-payroll"
  && slugFromName("") === "" && slugFromName("!!!") === "" && slugFromName("x") === "" && validSlug(slugFromName("A".repeat(80))),
  [slugFromName("FACTS"), slugFromName("Finance App 2"), slugFromName("  2nd -- Payroll!! ")].join("|"));
check("slug: capitals, spaces, a leading digit, one letter and a path are not", !validSlug("HRMS") && !validSlug("a b") && !validSlug("1x") && !validSlug("a") && !validSlug("a/b") && !validSlug(null));

// ---------- keys ----------
{
  const k1 = newKey(), k2 = newKey();
  check("a new key is long, marked, and never repeats", k1.length >= 40 && k1.startsWith("sfk_") && k1 !== k2);
  check("the fingerprint ignores surrounding spaces", hashKey(` ${k1} `) === hashKey(k1) && hashKey(k1).length === 64);

  const now = 1_000_000;
  const sys = { key_hash: hashKey(k1), prev_key_hash: hashKey(k2), prev_key_expires_at: now + OLD_KEY_GRACE_MS };
  check("the current key is accepted", keyMatches(sys, `Bearer ${k1}`, now));
  check("the previous key is accepted inside its 24 hours", keyMatches(sys, `Bearer ${k2}`, now + OLD_KEY_GRACE_MS - 1));
  check("the previous key is refused once they are over", !keyMatches(sys, `Bearer ${k2}`, now + OLD_KEY_GRACE_MS + 1));
  check("a previous key with no expiry on record is refused", !keyMatches({ ...sys, prev_key_expires_at: null }, `Bearer ${k2}`, now));
  check("another key is refused", !keyMatches(sys, `Bearer ${newKey()}`, now));
  check("no header, an empty key and Basic are refused", !keyMatches(sys, "", now) && !keyMatches(sys, "Bearer ", now) && !keyMatches(sys, `Basic ${k1}`, now) && !keyMatches(sys, k1, now));
  check("no system is refused", !keyMatches(null, `Bearer ${k1}`, now));
  check("a system with no previous key does not accept an empty one", !keyMatches({ key_hash: hashKey(k1), prev_key_hash: null }, "Bearer    ", now));
}

// ---------- who ----------
{
  const org = process.env.ORG_SLUG || "hqhb";
  const email = superAdminEmail();
  const onHqhb = org === "hqhb";
  check("Super Admin: the admin with the Super Admin address (on HQHB only)", isSuperAdmin({ role: "admin", email: email.toUpperCase() }) === onHqhb);
  check("Super Admin: another admin is not", !isSuperAdmin({ role: "admin", email: "someone.else@hqhb.in" }));
  check("Super Admin: that address without the Admin role is not", !isSuperAdmin({ role: "requestor", email }));
  check("Super Admin: nobody is not", !isSuperAdmin(null));
}

// ---------- how a call is grouped ----------
{
  const t = [[201, null, "ok"], [200, null, "ok"], [409, "not_signed", "ok"], [409, "not_pending", "ok"],
    [409, "unknown_signer", "refused"], [400, "bad_lines", "refused"], [401, "unauthorized", "refused"],
    [404, "not_found", "refused"], [413, "file_too_large", "refused"], [500, null, "error"], [503, "x", "error"]];
  check("calls are grouped ok / refused / error", t.every(([s, r, want]) => outcomeOf(s, r) === want),
    t.filter(([s, r, want]) => outcomeOf(s, r) !== want).map((x) => x.join(":")).join(" "));
}

// ---------- the guide ----------
{
  const sys = { slug: "hrms", name: "HRMS", return_origins: "https://hrms.example.org" };
  const g = guideFor(sys, "https://signflow.example.test/");
  const text = JSON.stringify(g);
  check("guide: built on the system's own address", g.baseUrl === "https://signflow.example.test/api/connect/hrms");
  check("guide: ten sections", g.sections.length === 10);
  const callExamples = g.sections.find((s) => s.id === "calls").body.filter((b) => b.code && /^(GET|POST|curl)/.test(b.code));
  check("guide: every call example uses that address", callExamples.length >= 7 && callExamples.every((b) => b.code.includes(g.baseUrl)));
  check("guide: lists every error word", ERROR_WORDS.length === 14 && ERROR_WORDS.every(([w]) => text.includes(w)));
  check("guide: names the return address on file", text.includes("https://hrms.example.org"));
  check("guide: never holds a key, only the words for one", !/sfk_/.test(text) && text.includes(KEY_WORDS.replace(/</g, "<")));
  const none = guideFor({ slug: "hrms", name: "HRMS", return_origins: "" }, "https://signflow.example.test");
  check("guide: says so when no address is on file", JSON.stringify(none).includes("None yet"));
  check("guide (HRMS): keeps the names HRMS was built against", text.includes("hrmsUrl") && text.includes("hrms-sign-done") && !text.includes("systemUrl"));
  const facts = JSON.stringify(guideFor({ slug: "facts", name: "FACTS", return_origins: "https://facts.example.org" }, "https://signflow.example.test"));
  check("guide (FACTS): its own address, from=facts, plain field and note names, nothing of HRMS's",
    facts.includes("/api/connect/facts") && facts.includes("from=facts") && facts.includes("systemUrl") && facts.includes("signflow-sign-done")
    && !facts.includes("hrmsUrl") && !facts.includes("hrms-sign-") && !facts.includes("HRMS"));
  check("panel notes: HRMS's own two, everyone else the plain two",
    panelNotes("hrms").done === "hrms-sign-done" && panelNotes("facts").closed === "signflow-sign-closed");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
