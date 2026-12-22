# EA Document flow — a route for each document · Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From a gear on each Document-flow card, the Executive Assistant sets — for that document only — what each stage ahead does (Sign · Concern · Approve · For information · Skip) and who does it, and sees a plain sentence of what will happen.

**Architecture:** A new table `ea_document_route` holds one row per (document, stage) the EA changed. A small module `server/src/eaRoute.js` turns a stage plus that row into the *effective stage* (same shape as an `ea_stages` row), so every existing helper in `ea-flow.js` / `ea-cc.js` (`needsSignature`, `holderOf`, `waitsForHolder`, …) keeps working unchanged once handed the effective stage. The card's JSON gains `route` and `next`; the client adds a `RouteSettings` panel and makes the board, the box-placing modal and the planning screen read the document's route instead of the board's stage.

**Tech Stack:** Node/Express + mysql2 (server, ESM), React + Vite (client), integration tests as plain `node` scripts against local MySQL (pattern: `server/test/ea-stage-mapping.integration.mjs`).

Spec: `docs/superpowers/specs/2026-12-22-ea-document-route-design.md`.

---

## Ground rules for whoever executes this

- Work in `D:\OneSign-master` on branch `feat/ea-document-route` (already created from `origin/master`; the spec commit is on it).
- **Never run `python`.** Never commit `.env`. The repo is public.
- Server tests run **from `server/`**: `cd D:\OneSign-master\server; node test/<file>`. They need local MySQL (the `.env` in `server/` points at it) and start their own API on a random port.
- Client check is **`npm run build`** in `client/` (it runs lint). Not `npx vite build`.
- Commit messages: write to a file and `git commit -F <file>` (PowerShell mangles `-m` quotes). End every message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Do **not** merge or push to `master` — merging deploys HQHB and WAQF. Open a PR at the end and stop.
- One refinement of the spec, decided while planning: **a card's current stage is always locked** in the route panel. Arriving at a stage is the moment its person is asked (sign request, concern notice, information notice, approval stamp), so "until someone has been asked" and "until the card is there" are the same moment. A Sign stage that has not asked yet keeps the existing **Send** button. To change the stage the card is on, the EA moves the card back first.

## File map

| File | Responsibility |
|---|---|
| `server/src/db.js` (modify, after the `ea_approvals` CREATE, ~line 793) | create `ea_document_route` |
| `server/src/eaRoute.js` (create) | actions ↔ kinds, `applyRoute`, `routeRows`, `effectiveStage`, `defaultAction`, `parsePeople` — pure + two tiny queries |
| `server/src/routes/ea-flow.js` (modify) | route endpoints, `routeOut`, effective stage in `docOut` / move / send / approve / planned-boxes / CC recipients, concern/approve wording passed to email |
| `server/src/routes/ea-cc.js` (modify) | reader side uses the effective kind (list `asks`, sign-off) |
| `server/src/email.js` (modify `ea_cc_notice`) | "Your concern is needed" / "Your approval is needed" wording |
| `server/test/eaRoute.test.mjs` (create) | unit test of the pure functions |
| `server/test/ea-route.integration.mjs` (create) | end-to-end behaviour |
| `client/src/api.js` (modify) | `eaRoute`, `eaSetRoute`, `eaResetRoute` |
| `client/src/views/ea-flow/route.js` (create) | labels, sentences, `routeFor`, `routeStages` |
| `client/src/views/ea-flow/RouteSettings.jsx` (create) | the "Route for this document" panel |
| `client/src/views/ea-flow/Board.jsx` (modify) | gear + "Next:" on the card, Move-to menu, `move`/`send` read the route, wiring |
| `client/src/views/ea-flow/PlanSignatures.jsx` (modify) | writes the document's route, never the stage; adds Concern + Skip |
| `client/src/views/ea-flow/StageEditor.jsx`, `client/src/App.jsx` (modify) | "Read and sign off" → Concern; "Give concern" / "Concern given" |

---

### Task 1: The table and the `eaRoute.js` module

**Files:**
- Create: `server/src/eaRoute.js`
- Create: `server/test/eaRoute.test.mjs`
- Modify: `server/src/db.js` (insert after the `ea_approvals` CREATE that ends `) ENGINE=InnoDB …` at ~line 793)

- [ ] **Step 1: Write the failing unit test**

Create `server/test/eaRoute.test.mjs`:

```js
// The pure half of a document's route: which action a stage defaults to, and
// what a stage looks like once this document's choice is applied.
//
//   node test/eaRoute.test.mjs      (from server/; no database needed)
import { applyRoute, defaultAction, kindForAction, parsePeople, ROUTE_ACTIONS } from "../src/eaRoute.js";

const pass = [], fail = [];
const ck = (ok, label) => (ok ? pass : fail).push(label);

const sig = { id: "s1", position: 1, stage_kind: "signature", signer_id: "u_ceo", requires_signature: 1 };
const rev = { id: "s2", position: 2, stage_kind: "review", signer_id: "u_cfo" };
const cc = { id: "s3", position: 3, stage_kind: "cc", signer_id: null };
const plain = { id: "s4", position: 4, stage_kind: "plain", signer_id: null };
const legacy = { id: "s5", position: 5, stage_kind: null, requires_signature: 1, signer_id: "u_old" };

ck(ROUTE_ACTIONS.join() === "hold,sign,concern,approve,inform,skip", "the six actions, in order");
ck(defaultAction(sig) === "sign", "a signature stage defaults to sign");
ck(defaultAction(rev) === "concern", "a review stage defaults to concern");
ck(defaultAction(cc) === "inform", "a cc stage defaults to inform");
ck(defaultAction(plain) === "hold", "a plain stage defaults to hold");
ck(defaultAction({ stage_kind: "approval" }) === "approve", "an approval stage defaults to approve");
ck(defaultAction(legacy) === "sign", "a row from before stage_kind still reads as sign");

ck(applyRoute(sig, null) === sig, "no row: the stage itself, untouched");
ck(applyRoute(null, { action: "sign" }) === null, "no stage: nothing");

const asConcern = applyRoute(sig, { action: "concern", person_id: "u_cfo", people_json: null });
ck(asConcern.stage_kind === "review" && asConcern.signer_id === "u_cfo" && asConcern.requires_signature === 0,
  "sign → concern: review kind, the chosen person, no signature");
ck(asConcern.id === "s1" && asConcern.position === 1, "id and position are kept");
ck(sig.stage_kind === "signature", "the board's stage object is not mutated");

const skipped = applyRoute(rev, { action: "skip", person_id: null, people_json: null });
ck(skipped.skip === true && skipped.stage_kind === "plain" && skipped.signer_id === null,
  "skip: nobody is asked even if the card is dragged onto the stage");

const informed = applyRoute(plain, { action: "inform", person_id: null, people_json: '["u_a","u_b"]' });
ck(informed.stage_kind === "cc" && informed.route_people.join() === "u_a,u_b", "inform: cc kind with this document's people");

const approveNobody = applyRoute(rev, { action: "approve", person_id: null, people_json: null });
ck(approveNobody.stage_kind === "approval" && approveNobody.signer_id === null, "approve with nobody named stamps on arrival");

ck(kindForAction("skip") === "plain" && kindForAction("sign") === "signature" && kindForAction("nonsense") === "plain", "kindForAction");
ck(parsePeople("not json").length === 0 && parsePeople('["a",1,"b"]').join() === "a,b", "parsePeople is forgiving and keeps strings only");

for (const p of pass) console.log("PASS  " + p);
for (const f of fail) console.log("FAIL  " + f);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd D:\OneSign-master\server; node test/eaRoute.test.mjs`
Expected: crash `Cannot find module '…/src/eaRoute.js'`.

- [ ] **Step 3: Create `server/src/eaRoute.js`**

```js
// ============================================================
//   A ROUTE FOR EACH DOCUMENT  (EA Document flow, HQHB)
//   ------------------------------------------------------------
//   A stage on an assistant's board has a usual person and a usual action.
//   Real papers differ: at the same stage one needs a signature, another only
//   the person's concern (agreement, no signature), a third should skip it, and
//   sometimes a different executive must act (owner, 2026-12-22).
//
//   ea_document_route holds one row per (document, stage) the assistant
//   changed. applyRoute() lays that row over the stage and returns something
//   shaped exactly like an ea_stages row, so every helper that already reads a
//   stage (needsSignature, holderOf, waitsForHolder, …) keeps working when it is
//   handed the EFFECTIVE stage. No row: the stage itself, untouched — every
//   card from before this feature behaves exactly as it did.
// ============================================================
import { query, queryOne } from "./db.js";

// "hold" is a holding step that asks nobody (a plain stage).
export const ROUTE_ACTIONS = ["hold", "sign", "concern", "approve", "inform", "skip"];

const KIND_OF_ACTION = { hold: "plain", sign: "signature", concern: "review", approve: "approval", inform: "cc", skip: "plain" };
const ACTION_OF_KIND = { plain: "hold", signature: "sign", review: "concern", approval: "approve", cc: "inform" };

// Same fallback as ea-flow.js kindOf: a row written before stage_kind existed.
const stageKind = (s) => s?.stage_kind || (s?.requires_signature ? "signature" : "plain");

export const kindForAction = (action) => KIND_OF_ACTION[action] || "plain";
export const defaultAction = (stage) => ACTION_OF_KIND[stageKind(stage)] || "hold";

export function parsePeople(v) {
  try {
    const p = JSON.parse(v || "[]");
    return Array.isArray(p) ? p.filter((x) => typeof x === "string") : [];
  } catch { return []; }
}

/** The stage as THIS document sees it. Never mutates `stage`. */
export function applyRoute(stage, row) {
  if (!stage || !row) return stage;
  if (row.action === "skip") {
    // Dragged onto a skipped stage anyway: it asks nobody.
    return { ...stage, stage_kind: "plain", requires_signature: 0, signer_id: null, route_people: null, skip: true, route_changed: true };
  }
  return {
    ...stage,
    stage_kind: kindForAction(row.action),
    requires_signature: row.action === "sign" ? 1 : 0,
    signer_id: ["sign", "concern", "approve"].includes(row.action) ? (row.person_id || null) : null,
    route_people: row.action === "inform" ? parsePeople(row.people_json) : null,
    skip: false,
    route_changed: true,
  };
}

/** Every row of one document's route, keyed by stage id. */
export async function routeRows(documentId) {
  const rows = await query("SELECT * FROM ea_document_route WHERE document_id = ?", [documentId]);
  return Object.fromEntries(rows.map((r) => [r.stage_id, r]));
}

/** One stage with one document's choice applied. */
export async function effectiveStage(documentId, stage) {
  if (!stage) return stage;
  const row = await queryOne("SELECT * FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [documentId, stage.id]);
  return applyRoute(stage, row);
}
```

- [ ] **Step 4: Run the unit test**

Run: `cd D:\OneSign-master\server; node test/eaRoute.test.mjs`
Expected: `17 passed, 0 failed`.

- [ ] **Step 5: Create the table in `server/src/db.js`**

Immediately after the `ea_approvals` `CREATE TABLE` statement (it ends with `) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci\`);` around line 793), insert:

```js
  // A route for each document (owner, 2026-12-22): what a stage does for ONE
  // paper — sign, concern, approve, inform or skip — and who does it. A row
  // exists only where the assistant changed the stage's usual setting. CREATE
  // only, after both parent tables exist (fresh-DB ordering).
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_document_route (
    document_id  VARCHAR(64)  NOT NULL,
    stage_id     VARCHAR(64)  NOT NULL,
    action       ENUM('hold','sign','concern','approve','inform','skip') NOT NULL,
    person_id    VARCHAR(64)  NULL,
    people_json  TEXT         NULL,
    updated_at   BIGINT       NOT NULL,
    updated_by   VARCHAR(64)  NOT NULL,
    PRIMARY KEY (document_id, stage_id),
    CONSTRAINT fk_ea_route_doc   FOREIGN KEY (document_id) REFERENCES ea_documents(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_route_stage FOREIGN KEY (stage_id)    REFERENCES ea_stages(id)    ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
```

- [ ] **Step 6: Check the table is created on a real start**

Run: `cd D:\OneSign-master\server; node --input-type=module -e "const db = await import('./src/db.js'); await db.initDb(); console.log(await db.query('SHOW CREATE TABLE ea_document_route').then(r => r.length)); process.exit(0)"`
Expected: `1` (and no error).

- [ ] **Step 7: Commit**

```
git add server/src/eaRoute.js server/test/eaRoute.test.mjs server/src/db.js
git commit -F <msg file>   # "feat(ea-flow): ea_document_route table and the effective-stage module"
```

---

### Task 2: Read a card's route — `GET /documents/:id/route`, and `route` + `next` on every card

**Files:**
- Create: `server/test/ea-route.integration.mjs`
- Modify: `server/src/routes/ea-flow.js` (imports; new `routeOut`, `stageDefaults`, `routePeople` helpers after `holderSignedOff` ~line 251; `docOut` ~line 252; new GET route near the other `/documents/:id/*` routes)

- [ ] **Step 1: Write the integration test (route reading only)**

Create `server/test/ea-route.integration.mjs`. Later tasks append checks inside the marked `try` block.

```js
// A route for each document: per card, per stage, what happens and who does it.
//
//   node test/ea-route.integration.mjs      (from server/, MySQL running)
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import bcrypt from "bcryptjs";
import { PDFDocument } from "pdf-lib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..");
config({ path: path.join(SERVER, ".env") });

const PORT = 5000 + 270 + Math.floor(Math.random() * 9);
const BASE = `http://127.0.0.1:${PORT}`;
const { initDb, execute, query, queryOne } = await import("../src/db.js");
const { signToken } = await import("../src/auth.js");
await initDb();

function startApi(port, env) {
  const c = spawn(process.execPath, ["src/index.js"], { cwd: SERVER, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PORT: String(port), SENDGRID_API_KEY: "", STORAGE_BUCKET: "", ...env } });
  c.log = ""; c.stdout.on("data", (d) => (c.log += d)); c.stderr.on("data", (d) => (c.log += d));
  return c;
}
async function waitFor(base, child) {
  for (let i = 0; i < 180; i++) { try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  console.log(child.log); throw new Error("API did not start");
}

const pass = [], fail = [];
const ck = (ok, label) => (ok ? pass : fail).push(label);
const T = Date.now().toString(36);
const now = Date.now();
const EA = `u_rt_ea_${T}`, CEO = `u_rt_ceo_${T}`, CFO = `u_rt_cfo_${T}`, DEP = `u_rt_dep_${T}`, STAFF = `u_rt_st_${T}`;
const hdr = (id, json = true) => ({ Authorization: "Bearer " + signToken(id), ...(json ? { "Content-Type": "application/json" } : {}) });
const call = (id, m, url, body) => fetch(`${BASE}${url}`, { method: m, headers: hdr(id), body: body === undefined ? undefined : JSON.stringify(body) });
const j = async (r) => { try { return await r.json(); } catch { return {}; } };
const BOX = [{ page: 1, x: 10, y: 80, w: 25, h: 8 }];

const pdf = await (async () => { const d = await PDFDocument.create(); d.addPage([595, 842]); return Buffer.from(await d.save()); })();
const upload = (boardId, title, stageId) => {
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", title);
  if (stageId) fd.append("stageId", stageId);
  return fetch(`${BASE}/api/ea-flow/boards/${boardId}/documents`, { method: "POST", headers: hdr(EA, false), body: fd });
};
const signerOf = async (requestId) => (await queryOne(
  `SELECT sg.user_id FROM request_step_signers sg JOIN request_steps st ON st.id = sg.step_id WHERE st.request_id = ?`, [requestId]))?.user_id;
const cardOf = async (boardId, docId) => ((await j(await call(EA, "GET", `/api/ea-flow/boards/${boardId}/documents`))).documents || []).find((x) => x.id === docId);
const routeOf = async (docId) => (await j(await call(EA, "GET", `/api/ea-flow/documents/${docId}/route`))).route || [];
const step = (route, stageId) => route.find((r) => r.stageId === stageId);

const cleanup = async () => {
  await execute("DELETE FROM ea_boards WHERE owner_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM requests WHERE requestor_id = ?", [EA]).catch(() => {});
  await execute("DELETE FROM users WHERE id IN (?,?,?,?,?)", [EA, CEO, CFO, DEP, STAFF]).catch(() => {});
};

let api = null;
try {
  await cleanup();
  const hash = bcrypt.hashSync("x", 4);
  for (const [id, role, name] of [[EA, "executive_assistant", "Route Assistant"], [CEO, "executive", "Route CEO"], [CFO, "executive", "Route CFO"], [DEP, "executive", "Route Deputy"], [STAFF, "requestor", "Route Staff"]]) {
    await execute("INSERT INTO users (id,email,password_hash,name,role,team_id,created_at,active,org_id) VALUES (?,?,?,?,?,NULL,?,1,'hqhb')",
      [id, `${id}@rt.test`, hash, name, role, now]);
  }
  api = startApi(PORT, { ORG_SLUG: "hqhb" });
  await waitFor(BASE, api);

  // Received (hold) → Finance (CFO signs) → Legal (CEO reads, CC) → CEO signs
  const board = (await j(await call(EA, "POST", "/api/ea-flow/boards", { name: `Route ${T}` }))).board;
  const addStage = async (body) => (await j(await call(EA, "POST", `/api/ea-flow/boards/${board.id}/stages`, body))).stage;
  const RECV = await addStage({ name: "Received", kind: "plain" });
  const FIN = await addStage({ name: "Finance", kind: "signature", signerId: CFO });
  const LEGAL = await addStage({ name: "Legal", kind: "cc", ccUserIds: [CEO] });
  const TOP = await addStage({ name: "CEO", kind: "signature", signerId: CEO });

  // ---------- Task 2: reading the route ----------
  const A = (await j(await upload(board.id, "Paper A", RECV.id))).document;
  const rA = await routeOf(A.id);
  ck(rA.length === 4 && rA.map((r) => r.stageId).join() === [RECV.id, FIN.id, LEGAL.id, TOP.id].join(), "the route lists every stage in board order");
  ck(step(rA, RECV.id).state === "current" && step(rA, FIN.id).state === "ahead", "states: current, then ahead");
  ck(step(rA, FIN.id).action === "sign" && step(rA, FIN.id).person?.id === CFO && step(rA, FIN.id).changed === false, "defaults come from the stage");
  ck(step(rA, LEGAL.id).action === "inform" && step(rA, LEGAL.id).people.map((p) => p.id).join() === CEO, "a CC stage lists its people");
  ck(step(rA, RECV.id).action === "hold" && step(rA, RECV.id).defaultAction === "hold", "a plain stage is a holding step");
  const cA = await cardOf(board.id, A.id);
  ck(cA?.route?.length === 4 && cA?.next?.stageId === FIN.id && cA?.next?.action === "sign", "the card carries its route and what is next");
  const other = await call(EA, "GET", `/api/ea-flow/documents/nope_${T}/route`);
  ck(other.status === 404, `an unknown document answers 404 (got ${other.status})`);

  // ---------- Task 3 checks go here ----------
  // ---------- Task 4 checks go here ----------
  // ---------- Task 5 checks go here ----------
} finally {
  api?.kill();
  await cleanup();
}

for (const p of pass) console.log("PASS  " + p);
for (const f of fail) console.log("FAIL  " + f);
console.log(`\n${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
```

Before relying on it, confirm the stage-creation body field for CC people: run `grep -n "ccUserIds" server/src/routes/ea-flow.js` — it must show `req.body` reading `ccUserIds` in `POST /boards/:id/stages` (it does in `setStageCc` usage). If the name differs, use that name in `addStage`.

- [ ] **Step 2: Run it to verify it fails**

Run: `cd D:\OneSign-master\server; node test/ea-route.integration.mjs`
Expected: FAIL lines for every Task 2 check (the route endpoint answers 404 for all; cards have no `route`).

- [ ] **Step 3: Import the module in `server/src/routes/ea-flow.js`**

After `import { MAX_ATTACH_BYTES } from "../workflowComplete.js";` add:

```js
import { ROUTE_ACTIONS, applyRoute, routeRows, defaultAction, parsePeople } from "../eaRoute.js";
```

- [ ] **Step 4: Add the helpers after `holderSignedOff` (ends ~line 251)**

```js
// ---------- a route for each document ----------
// The people a document's own route shows something to, still active.
const routePeople = (ids) => (ids.length
  ? query(`SELECT id, name, role FROM users WHERE active = 1 AND id IN (${ids.map(() => "?").join(",")}) ORDER BY name`, ids)
  : Promise.resolve([]));

// What a stage does when nobody has changed it for this document.
async function stageDefaults(s) {
  const action = defaultAction(s);
  return {
    action,
    personId: ["sign", "concern", "approve"].includes(action) ? (holderOf(s) || null) : null,
    peopleIds: action === "inform" ? (await ccRecipients(s.id)).map((u) => u.id) : [],
  };
}
const choiceOfRow = (row) => ({ action: row.action, personId: row.person_id || null, peopleIds: parsePeople(row.people_json) });
const sameChoice = (a, b) => a.action === b.action && (a.personId || null) === (b.personId || null)
  && [...a.peopleIds].sort().join() === [...b.peopleIds].sort().join();

// Every stage, in order, as this document will meet it. `state` says whether
// the assistant may still change it: only stages AHEAD of the card can be —
// arriving at a stage is the moment its person is asked.
async function routeOut(d, stages, rows) {
  const here = stages.find((s) => s.id === d.stage_id);
  const herePos = here ? Number(here.position) : -1;
  const out = [];
  for (const s of stages) {
    const row = rows[s.id] || null;
    const choice = row ? choiceOfRow(row) : await stageDefaults(s);
    const person = choice.personId ? await queryOne("SELECT id, name FROM users WHERE id = ?", [choice.personId]) : null;
    const people = choice.action === "inform" ? await routePeople(choice.peopleIds) : [];
    const pos = Number(s.position);
    out.push({
      stageId: s.id, stageName: s.name, position: pos,
      action: choice.action, defaultAction: defaultAction(s), changed: !!row,
      person: person ? { id: person.id, name: person.name } : null,
      people: people.map((u) => ({ id: u.id, name: u.name })),
      state: s.id === d.stage_id ? "current" : pos < herePos ? "passed" : "ahead",
    });
  }
  return out;
}
```

- [ ] **Step 5: Make `docOut` use the effective stage and carry `route` / `next`**

In `docOut(d, stageById)` replace its first lines:

```js
async function docOut(d, stageById) {
  const rq = await requestFor(d);
  const stage = stageById?.[d.stage_id] || await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
```

with:

```js
async function docOut(d, stageById) {
  const rq = await requestFor(d);
  const rows = await routeRows(d.id);
  const stages = stageById
    ? Object.values(stageById).sort((a, b) => Number(a.position) - Number(b.position))
    : await boardStages(d.board_id);
  const raw = stageById?.[d.stage_id] || stages.find((s) => s.id === d.stage_id)
    || await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
  // The stage as THIS paper meets it — its route may differ from the board's.
  const stage = applyRoute(raw, rows[raw?.id]);
  const route = await routeOut(d, stages, rows);
```

and add two fields at the end of the returned object (after `approvedHere: …,`):

```js
    // Who does what at each stage for this paper, and what happens next.
    route,
    next: route.find((r) => r.state === "ahead" && r.action !== "skip") || null,
```

- [ ] **Step 6: Add `GET /documents/:id/route`**

Directly above `router.put("/documents/:id/planned-boxes", …)` add:

```js
// ---------- a route for each document ----------
// GET: every stage as this paper will meet it.
router.get("/documents/:id/route", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    res.json({ route: await routeOut(d, await boardStages(d.board_id), await routeRows(d.id)) });
  } catch (e) { next(e); }
});
```

- [ ] **Step 7: Run the tests**

Run: `cd D:\OneSign-master\server; node test/ea-route.integration.mjs` → expected `7 passed, 0 failed`.
Run: `node test/ea-stage-mapping.integration.mjs` and `node test/ea-flow.integration.mjs` → both `… 0 failed` (nothing behaves differently yet).

- [ ] **Step 8: Commit** — `feat(ea-flow): each card carries its route and what is next`

---

### Task 3: Change a card's route — `PUT` and `DELETE /documents/:id/route`

**Files:**
- Modify: `server/src/routes/ea-flow.js` (below the GET from Task 2)
- Modify: `server/test/ea-route.integration.mjs` (replace `// ---------- Task 3 checks go here ----------`)

- [ ] **Step 1: Add the failing checks**

```js
  // ---------- Task 3: changing the route ----------
  const put = (docId, stages) => call(EA, "PUT", `/api/ea-flow/documents/${docId}/route`, { stages });
  let r = await put(A.id, [{ stageId: FIN.id, action: "concern", personId: CFO }]);
  let b = await j(r);
  ck(r.status === 200 && step(b.document?.route || [], FIN.id)?.action === "concern" && step(b.document.route, FIN.id).changed, "Finance set to Concern for Paper A");
  ck((await queryOne("SELECT stage_kind, signer_id FROM ea_stages WHERE id = ?", [FIN.id])).stage_kind === "signature", "the board's stage is untouched");

  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: STAFF }]);
  ck(r.status === 400, `a non-Executive cannot be named (got ${r.status})`);
  r = await put(A.id, [{ stageId: TOP.id, action: "sign" }]);
  ck(r.status === 400, `Sign needs a person (got ${r.status})`);
  r = await put(A.id, [{ stageId: LEGAL.id, action: "inform", peopleIds: [] }]);
  ck(r.status === 400, `For information needs at least one person (got ${r.status})`);
  r = await put(A.id, [{ stageId: TOP.id, action: "dance", personId: CEO }]);
  ck(r.status === 400, `an unknown action is refused (got ${r.status})`);
  r = await put(A.id, [{ stageId: RECV.id, action: "skip" }]);
  ck(r.status === 409, `the stage the card is on is locked (got ${r.status})`);

  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: CEO }]);
  ck(r.status === 200 && !(await queryOne("SELECT 1 x FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [A.id, TOP.id])),
    "a choice equal to the stage's own setting is not stored");
  r = await put(A.id, [{ stageId: TOP.id, action: "sign", personId: DEP }]);
  ck(r.status === 200 && step((await j(r)).document.route, TOP.id).person?.id === DEP, "the person can be swapped for another Executive");

  const reset = await j(await call(EA, "DELETE", `/api/ea-flow/documents/${A.id}/route`));
  ck(reset.document?.route?.every((x) => !x.changed), "reset returns every stage ahead to the board's setting");
```

Run: `node test/ea-route.integration.mjs` → the Task 3 checks FAIL (404 on PUT/DELETE).

- [ ] **Step 2: Implement PUT and DELETE**

Below the GET route from Task 2 add:

```js
// PUT { stages: [{ stageId, action, personId?, peopleIds? }] } — change what
// some stages do for THIS paper. Stages not listed keep their current choice.
// A choice equal to the stage's own setting is stored as "no change".
router.put("/documents/:id/route", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const list = Array.isArray(req.body?.stages) ? req.body.stages : null;
    if (!list) return res.status(400).json({ error: "Send the stages to change" });
    const stages = await boardStages(d.board_id);
    const here = stages.find((s) => s.id === d.stage_id);
    const herePos = here ? Number(here.position) : -1;
    const rows = await routeRows(d.id);

    const writes = [];
    for (const item of list) {
      const s = stages.find((x) => x.id === String(item?.stageId || ""));
      if (!s) return res.status(400).json({ error: "Choose a stage on this board" });
      const action = String(item?.action || "");
      if (!ROUTE_ACTIONS.includes(action)) return res.status(400).json({ error: `Choose what happens at "${s.name}"` });
      const wantsPerson = ["sign", "concern", "approve"].includes(action);
      const choice = {
        action,
        personId: wantsPerson && item?.personId ? String(item.personId) : null,
        peopleIds: action === "inform" && Array.isArray(item?.peopleIds) ? [...new Set(item.peopleIds.map(String))] : [],
      };
      const defaults = await stageDefaults(s);
      const current = rows[s.id] ? choiceOfRow(rows[s.id]) : defaults;
      if (sameChoice(choice, current)) continue;

      // Only stages ahead of the card. Arriving is when its person is asked.
      if (Number(s.position) <= herePos) {
        return res.status(409).json({ error: s.id === d.stage_id
          ? `The card is at "${s.name}" now — move it back to change this stage`
          : `"${s.name}" is behind the card — move it back to change this stage` });
      }
      if ((action === "sign" || action === "concern") && !choice.personId) {
        return res.status(400).json({ error: `Choose who ${action === "sign" ? "signs" : "gives their concern"} at "${s.name}"` });
      }
      if (action === "inform" && !choice.peopleIds.length) {
        return res.status(400).json({ error: `Choose who is shown it at "${s.name}"` });
      }
      // Executive Management only (owner, 2026-10-31) — except the person the
      // stage itself already names, who keeps working ("chosen earlier").
      const grandfathered = new Set([defaults.personId, ...defaults.peopleIds].filter(Boolean));
      for (const id of [choice.personId, ...choice.peopleIds].filter(Boolean)) {
        if (grandfathered.has(id) ? !(await stillSignable(id)) && !(await signableExecutive(id)) : !(await signableExecutive(id))) {
          return res.status(400).json({ error: `Only Executive Management can be named at "${s.name}"` });
        }
      }
      writes.push({ s, choice, isDefault: sameChoice(choice, defaults) });
    }

    const at = Date.now();
    for (const { s, choice, isDefault } of writes) {
      if (isDefault) {
        await execute("DELETE FROM ea_document_route WHERE document_id = ? AND stage_id = ?", [d.id, s.id]);
      } else {
        await execute(
          `INSERT INTO ea_document_route (document_id, stage_id, action, person_id, people_json, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE action = VALUES(action), person_id = VALUES(person_id), people_json = VALUES(people_json),
                                   updated_at = VALUES(updated_at), updated_by = VALUES(updated_by)`,
          [d.id, s.id, choice.action, choice.personId, choice.action === "inform" ? JSON.stringify(choice.peopleIds) : null, at, req.user.id]);
      }
    }
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});

// DELETE — every stage AHEAD of the card back to the board's own setting.
// Stages already passed keep their record of what was done there.
router.delete("/documents/:id/route", async (req, res, next) => {
  try {
    const d = await myDoc(req.user.id, req.params.id);
    if (!d) return res.status(404).json({ error: "Not found" });
    const here = await queryOne("SELECT position FROM ea_stages WHERE id = ?", [d.stage_id]);
    await execute(
      `DELETE r FROM ea_document_route r JOIN ea_stages s ON s.id = r.stage_id
        WHERE r.document_id = ? AND s.position > ?`, [d.id, here ? Number(here.position) : -1]);
    res.json({ document: await docOut(await queryOne("SELECT * FROM ea_documents WHERE id = ?", [d.id])) });
  } catch (e) { next(e); }
});
```

`stillSignable` and `signableExecutive` already exist near line 85–94 of `ea-flow.js`.

- [ ] **Step 3: Run** `node test/ea-route.integration.mjs` → all Task 2 + Task 3 checks pass (`17 passed, 0 failed`).

- [ ] **Step 4: Commit** — `feat(ea-flow): change or reset a card's route, Executives only, ahead of the card`

---

### Task 4: Arrival, moving, sending, approving and planning follow the route

**Files:**
- Modify: `server/src/routes/ea-flow.js` — `enterStage` (~line 947), `POST /documents/:id/move` (~1144), `POST /documents/:id/send` (~1176), `POST /documents/:id/approve` (~1210), `PUT /documents/:id/planned-boxes` (~1027), `noticeCc` (~311)
- Modify: `server/test/ea-route.integration.mjs` (replace `// ---------- Task 4 checks go here ----------`)

- [ ] **Step 1: Add the failing checks**

```js
  // ---------- Task 4: the route is what happens ----------
  // Two papers on the same board; only B is changed.
  const B = (await j(await upload(board.id, "Paper B", RECV.id))).document;
  const C = (await j(await upload(board.id, "Paper C", RECV.id))).document;
  await put(B.id, [{ stageId: FIN.id, action: "concern", personId: CFO }]);

  r = await call(EA, "POST", `/api/ea-flow/documents/${B.id}/move`, { toStageId: FIN.id });
  ck(r.status === 200, `B moves to Finance without any signature box (got ${r.status})`);
  ck(!(await queryOne("SELECT request_id FROM ea_documents WHERE id = ?", [B.id])).request_id, "B raised no signing request");
  ck(!!(await queryOne("SELECT id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? AND user_id = ?", [B.id, FIN.id, CFO])), "the CFO is asked for their concern");
  r = await call(EA, "POST", `/api/ea-flow/documents/${B.id}/move`, { toStageId: LEGAL.id });
  ck(r.status === 409, `B waits at Finance until the concern is given (got ${r.status})`);

  r = await call(EA, "POST", `/api/ea-flow/documents/${C.id}/move`, { toStageId: FIN.id, boxes: BOX });
  const cReq = (await queryOne("SELECT request_id FROM ea_documents WHERE id = ?", [C.id])).request_id;
  ck(r.status === 200 && !!cReq && (await signerOf(cReq)) === CFO, "C, unchanged, still raises a signing request to the CFO");

  // Skip + swap: D skips Legal and has the Deputy sign instead of the CEO.
  const D = (await j(await upload(board.id, "Paper D", RECV.id))).document;
  await put(D.id, [{ stageId: FIN.id, action: "skip" }, { stageId: LEGAL.id, action: "skip" }, { stageId: TOP.id, action: "sign", personId: DEP }]);
  const cD = await cardOf(board.id, D.id);
  ck(cD.next?.stageId === TOP.id && cD.next?.person?.id === DEP, "next jumps the skipped stages and names the Deputy");
  r = await call(EA, "POST", `/api/ea-flow/documents/${D.id}/move`, { toStageId: TOP.id, boxes: BOX });
  const dReq = (await queryOne("SELECT request_id FROM ea_documents WHERE id = ?", [D.id])).request_id;
  ck(r.status === 200 && (await signerOf(dReq)) === DEP, "the Deputy, not the CEO, is asked to sign");
  const mv = await queryOne("SELECT skipped_stage_ids FROM ea_movements WHERE document_id = ? AND to_stage_id = ?", [D.id, TOP.id]);
  ck(JSON.parse(mv.skipped_stage_ids || "[]").sort().join() === [FIN.id, LEGAL.id].sort().join(), "both jumped stages are recorded as skipped");
  ck(!(await queryOne("SELECT id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ?", [D.id, LEGAL.id])), "nobody at Legal was told");

  // For information to two people other than the stage's usual reader.
  const F = (await j(await upload(board.id, "Paper F", RECV.id))).document;
  await put(F.id, [{ stageId: LEGAL.id, action: "inform", peopleIds: [CFO, DEP] }]);
  await put(F.id, [{ stageId: FIN.id, action: "skip" }]);
  r = await call(EA, "POST", `/api/ea-flow/documents/${F.id}/move`, { toStageId: LEGAL.id });
  const told = await query("SELECT user_id FROM ea_cc_notices WHERE document_id = ? AND stage_id = ? ORDER BY user_id", [F.id, LEGAL.id]);
  ck(r.status === 200 && told.map((x) => x.user_id).sort().join() === [CFO, DEP].sort().join(), "both chosen people are shown it — not the stage's usual CEO");
  r = await call(EA, "POST", `/api/ea-flow/documents/${F.id}/move`, { toStageId: TOP.id, boxes: BOX });
  ck(r.status === 200, `information never holds the card (got ${r.status})`);

  // Planning boxes follows the route and never edits the stage.
  const G = (await j(await upload(board.id, "Paper G", RECV.id))).document;
  await put(G.id, [{ stageId: LEGAL.id, action: "sign", personId: CFO }]);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${G.id}/planned-boxes`, { boxesByStage: { [LEGAL.id]: BOX } });
  ck(r.status === 200, `boxes can be planned for a stage this paper signs at (got ${r.status})`);
  r = await call(EA, "PUT", `/api/ea-flow/documents/${G.id}/planned-boxes`, { boxesByStage: { [FIN.id]: BOX, [LEGAL.id]: BOX } });
  ck(r.status === 200, "and for Finance, which signs by default");
  const legalNow = await queryOne("SELECT stage_kind FROM ea_stages WHERE id = ?", [LEGAL.id]);
  ck(legalNow.stage_kind === "cc", "Legal is still a CC stage on the board");

  // Approve offers the next stage that is not skipped.
  const H = (await j(await upload(board.id, "Paper H", RECV.id))).document;
  await put(H.id, [{ stageId: FIN.id, action: "skip" }]);
  const ap = await j(await call(EA, "POST", `/api/ea-flow/documents/${H.id}/approve`, {}));
  ck(ap.nextStage?.id === LEGAL.id, `approving offers Legal, not the skipped Finance (got ${ap.nextStage?.name})`);
```

Note: the `upload` helper needs a 4th argument for filing straight into a signing stage. Change it to:

```js
const upload = (boardId, title, stageId, boxes) => {
  const fd = new FormData();
  fd.append("file", new Blob([pdf], { type: "application/pdf" }), "paper.pdf");
  fd.append("title", title);
  if (stageId) fd.append("stageId", stageId);
  if (boxes) fd.append("boxes", JSON.stringify(boxes));
  return fetch(`${BASE}/api/ea-flow/boards/${boardId}/documents`, { method: "POST", headers: hdr(EA, false), body: fd });
};
```

Run: `node test/ea-route.integration.mjs` → Task 4 checks FAIL (B raises a signing request / is refused for no box; D asks the CEO; F tells the CEO; G's planned boxes on Legal are refused; approve offers Finance).

- [ ] **Step 2: `enterStage` — this document's people for For information**

In `enterStage`, replace

```js
    const people = await ccRecipients(to.id);
```

with

```js
    // This paper's own readers when its route names them; else the stage's.
    const people = to.route_people ? await routePeople(to.route_people) : await ccRecipients(to.id);
```

And in the same function, the holder notice — replace

```js
    await noticeCc({ doc, stage: to, person, at: now, notify: notifiesHolder(to) });
  }

  if (isApproval(to) && !holderOf(to)) {
```

with

```js
    await noticeCc({ doc, stage: to, person, at: now, notify: notifiesHolder(to), asks: isReview(to) ? "concern" : "approve" });
  }

  if (isApproval(to) && !holderOf(to)) {
```

- [ ] **Step 3: `noticeCc` — pass what is asked to the email**

Change the signature `async function noticeCc({ doc, stage, person, at, source = "stage", notify = true })` to

```js
async function noticeCc({ doc, stage, person, at, source = "stage", notify = true, asks = null }) {
```

and its `ctx` line to

```js
    ctx: { name: to.name, title: doc.title, stageName: source === "adhoc" ? "" : stage?.name, documentId: doc.id, asks },
```

- [ ] **Step 4: `POST /documents/:id/move` — gates and arrival use the effective stages**

In the move route, after `const from = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);` insert:

```js
    // Both stages as THIS paper meets them.
    const rows = await routeRows(d.id);
    const fromHere = applyRoute(from, rows[from?.id]);
    const toThere = applyRoute(to, rows[to.id]);
```

Then in the rest of that handler replace every `from` passed to a helper with `fromHere`, and `to` in the `enterStage` call with `toThere`:

```js
    if (needsSignature(fromHere) && isWaiting(rq)) {
    …
    if (waitsForHolder(fromHere) && !(await holderSignedOff(d, fromHere))) {
      const who = await queryOne("SELECT name FROM users WHERE id = ?", [holderOf(fromHere)]);
      return res.status(409).json({ error: `Waiting for ${who?.name || "the person named here"} at "${from.name}"` });
    }

    const bad = await enterStage({ doc: d, from: fromHere, to: toThere, boxes: parseBoxes(req.body?.boxes), actor: req.user });
```

(`enterStage` reads `from.position` / `to.position` / `to.id`, which `applyRoute` keeps.)

- [ ] **Step 5: `POST /documents/:id/send`**

Replace

```js
    const stage = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
```

with

```js
    const raw = await queryOne("SELECT * FROM ea_stages WHERE id = ?", [d.stage_id]);
    const stage = applyRoute(raw, (await routeRows(d.id))[raw?.id]);
```

- [ ] **Step 6: `POST /documents/:id/approve` — next is the next stage not skipped**

Replace

```js
    const stages = await boardStages(d.board_id);
    const next = stages.find((s) => Number(s.position) > Number(stage.position)) || null;
    const rq = await requestFor(d);
    const held = needsSignature(stage) && isWaiting(rq);
```

with

```js
    const stages = await boardStages(d.board_id);
    const rows = await routeRows(d.id);
    const next = stages.find((s) => Number(s.position) > Number(stage.position) && rows[s.id]?.action !== "skip") || null;
    const rq = await requestFor(d);
    const held = needsSignature(applyRoute(stage, rows[stage.id])) && isWaiting(rq);
```

and in the reply `nextStage: next ? { id: next.id, name: next.name, kind: kindOf(applyRoute(next, rows[next.id])) } : null,`.

- [ ] **Step 7: `PUT /documents/:id/planned-boxes`**

After `const stages = await boardStages(d.board_id);` add `const rows = await routeRows(d.id);` and replace

```js
      if (!needsSignature(stage)) return res.status(400).json({ error: `"${stage.name}" does not ask for a signature` });
```

with

```js
      if (!needsSignature(applyRoute(stage, rows[stage.id]))) {
        return res.status(400).json({ error: `"${stage.name}" does not ask for a signature on this document` });
      }
```

- [ ] **Step 8: Run all three Document flow suites**

Run, from `server/`:
- `node test/ea-route.integration.mjs` → `… 0 failed` (Tasks 2–4).
- `node test/ea-stage-mapping.integration.mjs` → `… 0 failed`.
- `node test/ea-flow.integration.mjs` → `… 0 failed`.

- [ ] **Step 9: Commit** — `feat(ea-flow): arriving, moving, sending, approving and planning follow the card's route`

---

### Task 5: The executive's side — Concern on the reading list and in the email

**Files:**
- Modify: `server/src/routes/ea-cc.js` (list query + `asks`; sign-off kind)
- Modify: `server/src/email.js` (`ea_cc_notice` template)
- Modify: `server/test/ea-route.integration.mjs` (replace `// ---------- Task 5 checks go here ----------`)

- [ ] **Step 1: Add the failing checks**

```js
  // ---------- Task 5: the executive's side ----------
  // B sits at Finance asking the CFO for concern (Task 4). The board stage is a
  // SIGNATURE stage, so this only works if the reader reads B's route.
  const list = (await j(await call(CFO, "GET", "/api/ea-cc"))).documents || [];
  const item = list.find((x) => x.id === B.id);
  ck(item?.asks === "review" && !item.signedOffAt, "the CFO's list shows B waiting for their concern");
  const so = await call(CFO, "POST", `/api/ea-cc/${B.id}/signoff`, {});
  ck(so.status === 200 && (await j(so)).stamped === false, "the CFO gives concern; nothing is stamped");
  r = await call(EA, "POST", `/api/ea-flow/documents/${B.id}/move`, { toStageId: LEGAL.id });
  ck(r.status === 200, `with the concern given, B moves on (got ${r.status})`);
  // The CFO had several emails in Task 4 (C's signing request, F's information
  // copy), so look for the one about Paper B. With no SendGrid key the app
  // still logs every email to the emails table.
  const mail = await queryOne("SELECT subject FROM emails WHERE to_email = ? AND template = 'ea_cc_notice' AND subject LIKE ? ORDER BY sent_at DESC LIMIT 1",
    [`${CFO}@rt.test`, "%Paper B%"]);
  ck(/concern/i.test(mail?.subject || ""), `the email about Paper B asks for their concern (${mail?.subject})`);
```

Run → these FAIL: the list says `asks: "cc"` (board stage is a signature stage), sign-off answers 400, the subject is "For your information: …".

- [ ] **Step 2: `ea-cc.js` — the effective kind**

Add to the imports: `import { kindForAction, effectiveStage } from "../eaRoute.js";`

In `GET /`, add the route join and column. Replace

```sql
              s.name AS stage_name, s.stage_kind, b.name AS board_name, u.name AS from_name
         FROM ea_cc_notices n
         JOIN ea_documents d ON d.id = n.document_id
         LEFT JOIN ea_stages s ON s.id = n.stage_id
```

with

```sql
              s.name AS stage_name, s.stage_kind, rt.action AS route_action, b.name AS board_name, u.name AS from_name
         FROM ea_cc_notices n
         JOIN ea_documents d ON d.id = n.document_id
         LEFT JOIN ea_stages s ON s.id = n.stage_id
         LEFT JOIN ea_document_route rt ON rt.document_id = n.document_id AND rt.stage_id = n.stage_id
```

and the `asks:` line with

```js
        asks: r.source === "adhoc" || r.source === "completion" ? "cc"
          : (() => { const k = r.route_action ? kindForAction(r.route_action) : r.stage_kind; return k === "review" || k === "approval" ? k : "cc"; })(),
```

In `POST /:id/signoff`, replace

```js
    const stage = n.stage_id ? await queryOne("SELECT * FROM ea_stages WHERE id = ?", [n.stage_id]) : null;
```

with

```js
    // As THIS paper's route has it — the board's stage may say otherwise.
    const stage = n.stage_id ? await effectiveStage(n.document_id, await queryOne("SELECT * FROM ea_stages WHERE id = ?", [n.stage_id])) : null;
```

- [ ] **Step 3: `email.js` — wording for Concern and Approve**

In the `ea_cc_notice` template (~line 288), compute the asked-for wording at the top of the arrow function and use it. Replace the template's opening `ea_cc_notice: (c) => ({` … `subject: …` and the first paragraph pieces as follows:

```js
  ea_cc_notice: (c) => {
    // A concern or an approval wants an answer; plain information does not.
    const ask = c.asks === "concern" ? { subj: "Your concern is needed", pill: "Concern needed", what: "open it and give your concern" }
      : c.asks === "approve" ? { subj: "Your approval is needed", pill: "Approval needed", what: "open it and approve it" }
        : null;
    if (ask && !c.reminder) {
      return {
        subject: `${ask.subj}: ${c.title}`,
        html: layout({ appUrl: c.appUrl,
          preheader: `${c.title} — please ${ask.what}. No signature is needed.`,
          pillHtml: pill(ask.pill, "pending"),
          heading: ask.subj,
          contentHtml:
            greet(c.name) +
            p(`Please ${ask.what}: <strong>${esc(c.title)}</strong>. <strong>No signature is needed</strong>, and the document waits for you before it moves on.`) +
            details([{ label: "Document", value: c.title }, { label: "Stage", value: c.stageName }]) +
            button("Open the document", requestUrl(c), "navy") +
            caption("You will also find it under “For your information” when you sign in."),
        }),
        text: [
          `${BRAND.greeting} ${c.name}`, ``,
          `Please ${ask.what}: "${c.title}". No signature is needed.`,
          c.stageName ? `Stage: ${c.stageName}` : null, ``,
          `Open it: ${requestUrl(c)}`, ``,
          `— ${BRAND.fromName}`,
        ].filter((x) => x !== null).join("\n"),
      };
    }
    return ({
      // …the existing object literal, unchanged, from `subject:` to the end…
    });
  },
```

Concretely: wrap the existing `({ subject: …, html: …, text: … })` body so it becomes the `return ({ … });` at the end, keeping every existing line inside it unchanged, and close the template with `},` instead of `}),`.

- [ ] **Step 4: Run**

From `server/`: `node test/ea-route.integration.mjs` → `… 0 failed`; `node test/ea-stage-mapping.integration.mjs` → `… 0 failed` (its review stage now also gets "Your concern is needed" — its checks count emails, not subjects); `node test/emailOrgUrl.test.mjs` → `… 0 failed`.

- [ ] **Step 5: Commit** — `feat(ea-cc): the reader follows the card's route; Concern and Approve emails ask for an answer`

---

### Task 6: Client API and the route helpers

**Files:**
- Modify: `client/src/api.js` (after `eaPlanBoxes`, ~line 448)
- Create: `client/src/views/ea-flow/route.js`

- [ ] **Step 1: API calls** — add after the `eaPlanBoxes(…)` line:

```js
  // A route for each document: what each stage does for THIS paper, and who.
  eaRoute(id) { return this.fetch(`/api/ea-flow/documents/${id}/route`).then(r => r.route); },
  eaSetRoute(id, stages) { return this.fetch(`/api/ea-flow/documents/${id}/route`, { method: "PUT", body: JSON.stringify({ stages }) }).then(r => r.document); },
  eaResetRoute(id) { return this.fetch(`/api/ea-flow/documents/${id}/route`, { method: "DELETE" }).then(r => r.document); },
```

- [ ] **Step 2: Create `client/src/views/ea-flow/route.js`**

```js
// A route for each document — the words and small lookups the board, the route
// panel and the signature-box screen share, so all three say the same thing.

export const ACTIONS_OFFERED = ["sign", "concern", "approve", "inform", "skip"];
export const ACTION_LABEL = {
  hold: "Holding step", sign: "Sign", concern: "Concern", approve: "Approve",
  inform: "For information", skip: "Skip this stage",
};
// The stage kind each action behaves as ("skip" is its own, for the box screen).
export const ACTION_KIND = { hold: "plain", sign: "signature", concern: "review", approve: "approval", inform: "cc", skip: "skip" };
export const KIND_ACTION = Object.fromEntries(Object.entries(ACTION_KIND).map(([a, k]) => [k, a]));
export const needsPerson = (action) => action === "sign" || action === "concern";
export const takesPerson = (action) => action === "sign" || action === "concern" || action === "approve";

export const routeFor = (doc, stageId) => doc?.route?.find((r) => r.stageId === stageId) || null;

const first = (name) => String(name || "").split(" ")[0] || "They";
const listNames = (people) => {
  const n = (people || []).map((p) => p.name);
  return n.length <= 1 ? (n[0] || "Nobody") : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`;
};

/** One plain sentence: what happens at this stage for this paper. */
export function routeSentence(r) {
  const who = r.person?.name;
  switch (r.action) {
    case "sign": return who ? `${who} signs on the paper. The card waits until ${first(who)} has signed.` : "Choose who signs.";
    case "concern": return who ? `${who} opens it and gives their concern. No signature. The card waits for ${first(who)}.` : "Choose whose concern is needed.";
    case "approve": return who ? `${who} approves it; the Approved stamp and time are recorded. The card waits for ${first(who)}.` : "Arriving here marks it Approved, with the time. Nobody is asked.";
    case "inform": return r.people?.length ? `${listNames(r.people)} ${r.people.length > 1 ? "are" : "is"} shown it for information. The card does not wait.` : "Choose who is shown it.";
    case "skip": return "Skipped — nobody is asked, and it is recorded as skipped.";
    default: return "A holding step — nobody is asked.";
  }
}

/** The board's stages as THIS paper meets them, shaped like the board's stage
 *  objects (kind, signer, ccPeople), for screens written against stages. */
export function routeStages(doc, stages) {
  return (stages || []).map((s) => {
    const r = routeFor(doc, s.id);
    if (!r) return s;
    return {
      ...s,
      kind: ACTION_KIND[r.action],
      requiresSignature: r.action === "sign",
      signer: takesPerson(r.action) ? r.person : null,
      holder: takesPerson(r.action) ? r.person : null,
      ccPeople: r.action === "inform" ? r.people : [],
      routeState: r.state,
    };
  });
}
```

- [ ] **Step 3: Build** — `cd D:\OneSign-master\client; npm run build` → succeeds (the new file is unused so far; lint must still pass — if lint flags unused exports it will not, exports are allowed).

- [ ] **Step 4: Commit** — `feat(ea-flow client): route API calls and shared route wording`

---

### Task 7: The "Route for this document" panel

**Files:**
- Create: `client/src/views/ea-flow/RouteSettings.jsx`

- [ ] **Step 1: Create the component**

```jsx
import { useState } from "react";
import { Lock, MapPin, RotateCcw, ChevronDown } from "lucide-react";
import { api } from "../../api.js";
import { ModalShell } from "../../components/ModalShell.jsx";
import { withCurrent } from "./time.js";
import { ACTIONS_OFFERED, ACTION_LABEL, needsPerson, takesPerson, routeSentence } from "./route.js";

// Route for this document (owner, 2026-12-22): every stage of the board, as
// THIS paper will meet it. For each stage ahead of the card the assistant
// picks what happens — Sign, Concern, Approve, For information, Skip — and who
// does it, and reads one sentence saying exactly what that means. The board's
// stages are not changed; they are only the defaults.
export function RouteSettings({ doc, executives, onSaved, onClose }) {
  const [rows, setRows] = useState(() => (doc.route || []).map((r) => ({
    ...r, personId: r.person?.id || "", peopleIds: (r.people || []).map((p) => p.id),
  })));
  const [openPeople, setOpenPeople] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const known = [...executives, ...(doc.route || []).flatMap((r) => [r.person, ...(r.people || [])]).filter(Boolean)];
  const nameOf = (id) => known.find((x) => x.id === id)?.name || "";
  const patch = (stageId, p) => { setErr(null); setRows((rs) => rs.map((r) => (r.stageId === stageId ? { ...r, ...p } : r))); };
  // The sentence reads the row as it is being edited, names included.
  const view = (r) => ({
    action: r.action,
    person: r.personId ? { id: r.personId, name: nameOf(r.personId) } : null,
    people: r.peopleIds.map((id) => ({ id, name: nameOf(id) })),
  });

  const save = async () => {
    const ahead = rows.filter((r) => r.state === "ahead");
    const noOne = ahead.find((r) => needsPerson(r.action) && !r.personId);
    if (noOne) return setErr(`Choose who ${noOne.action === "sign" ? "signs" : "gives their concern"} at "${noOne.stageName}"`);
    const noReaders = ahead.find((r) => r.action === "inform" && !r.peopleIds.length);
    if (noReaders) return setErr(`Choose who is shown it at "${noReaders.stageName}"`);
    setBusy(true); setErr(null);
    try {
      const updated = await api.eaSetRoute(doc.id, ahead.map((r) => ({
        stageId: r.stageId, action: r.action,
        personId: takesPerson(r.action) ? (r.personId || null) : null,
        peopleIds: r.action === "inform" ? r.peopleIds : [],
      })));
      onSaved(updated, "Route saved for this document");
    } catch (e) { setErr(e.message || "Could not save the route"); setBusy(false); }
  };
  const reset = async () => {
    setBusy(true); setErr(null);
    try { onSaved(await api.eaResetRoute(doc.id), "Back to the board's settings"); }
    catch (e) { setErr(e.message || "Could not reset the route"); setBusy(false); }
  };

  return (
    <ModalShell title="Route for this document" subtitle={`${doc.title} · changes apply to this document only`} size="xl" onClose={onClose}>
      <div className="space-y-3">
        <div className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--c-ink-10)" }}>
          {rows.map((r) => {
            const locked = r.state !== "ahead";
            const options = r.defaultAction === "hold" ? ["hold", ...ACTIONS_OFFERED] : ACTIONS_OFFERED;
            return (
              <div key={r.stageId} className="px-3 py-2.5 border-b last:border-0 grid gap-2 items-start sm:grid-cols-[9rem_10rem_10rem_minmax(0,1fr)]"
                style={{ borderColor: "var(--c-ink-08)", opacity: r.state === "passed" ? 0.6 : 1 }}>
                <div className="text-sm font-medium flex items-center gap-1.5 min-w-0">
                  {r.state === "passed" && <Lock size={12} className="opacity-60 shrink-0" aria-label="Passed" />}
                  {r.state === "current" && <MapPin size={12} className="shrink-0" style={{ color: "var(--c-gold)" }} aria-label="The card is here" />}
                  <span className={`truncate ${r.action === "skip" ? "line-through opacity-60" : ""}`}>{r.stageName}</span>
                </div>

                {/* Who: one person, or several for information. */}
                <div className="min-w-0">
                  {locked || !(takesPerson(r.action) || r.action === "inform") ? (
                    <span className="text-sm opacity-70">{r.action === "inform" ? (r.people || []).map((p) => p.name).join(", ") || "—" : r.person?.name || "—"}</span>
                  ) : r.action === "inform" ? (
                    <div>
                      <button className="text-xs opacity-80 inline-flex items-center gap-1" onClick={() => setOpenPeople(openPeople === r.stageId ? null : r.stageId)}>
                        <ChevronDown size={12} style={{ transform: openPeople === r.stageId ? "none" : "rotate(-90deg)" }} />
                        {r.peopleIds.length ? `${r.peopleIds.length} ${r.peopleIds.length === 1 ? "person" : "people"}` : "Choose people"}
                      </button>
                      {openPeople === r.stageId && (
                        <div className="rounded-lg mt-1.5 max-h-40 overflow-auto" style={{ border: "1px solid var(--c-ink-10)" }}>
                          {withCurrent(executives, r.people || []).map((x) => (
                            <label key={x.id} className="flex items-center gap-2 px-2.5 py-1.5 text-sm cursor-pointer border-b last:border-0" style={{ borderColor: "var(--c-ink-08)" }}>
                              <input type="checkbox" checked={r.peopleIds.includes(x.id)} style={{ accentColor: "var(--c-gold)" }}
                                onChange={() => patch(r.stageId, { peopleIds: r.peopleIds.includes(x.id) ? r.peopleIds.filter((i) => i !== x.id) : [...r.peopleIds, x.id] })} />
                              <span className="truncate">{x.name}{x.earlier && <span className="opacity-50"> · chosen earlier</span>}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <select className="w-full text-sm" value={r.personId} onChange={(e) => patch(r.stageId, { personId: e.target.value })}>
                      <option value="">{r.action === "approve" ? "Nobody — stamp on arrival" : "Choose…"}</option>
                      {withCurrent(executives, r.person ? [r.person] : []).map((x) => (
                        <option key={x.id} value={x.id}>{x.name}{x.earlier ? " · chosen earlier" : ""}</option>
                      ))}
                    </select>
                  )}
                </div>

                {/* What happens. */}
                <div>
                  {locked ? (
                    <span className="text-sm opacity-70">{ACTION_LABEL[r.action]}</span>
                  ) : (
                    <select className="w-full text-sm" value={r.action} aria-label={`What happens at ${r.stageName}`}
                      onChange={(e) => patch(r.stageId, { action: e.target.value })}>
                      {options.map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
                    </select>
                  )}
                </div>

                <div className="text-xs leading-relaxed opacity-80">
                  {r.state === "passed" ? "Passed." : r.state === "current" ? `The card is here now. ${routeSentence(view(r))}` : routeSentence(view(r))}
                  {r.changed && r.state === "ahead" && <span className="ml-1 pill pill-pending">changed</span>}
                </div>
              </div>
            );
          })}
        </div>

        {err && <div className="text-sm" style={{ color: "var(--c-rust-deep)" }}>{err}</div>}

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs opacity-60 flex-1 min-w-[12rem]">The board's stages stay as they are for every other document. To change the stage the card is on, move it back first.</span>
          <button className="btn-ghost text-sm" disabled={busy} onClick={reset}><RotateCcw size={13} /> Reset to board defaults</button>
          <button className="btn-primary text-sm" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save route"}</button>
        </div>
      </div>
    </ModalShell>
  );
}
```

Check before building: `withCurrent(list, current)` is exported from `./time.js` (PlanSignatures imports it from there) and returns the list plus any `current` people not in it, flagged `earlier`. If its signature differs, adapt the two calls.

- [ ] **Step 2: Build** — `cd D:\OneSign-master\client; npm run build` → succeeds.

- [ ] **Step 3: Commit** — `feat(ea-flow client): the Route for this document panel`

---

### Task 8: The board — gear and "Next" on each card, and moves/sends that follow the route

**Files:**
- Modify: `client/src/views/ea-flow/Board.jsx`

- [ ] **Step 1: Imports** — add `Settings2` to the lucide import list, and below the `PlanSignatures` import add:

```js
import { RouteSettings } from "./RouteSettings.jsx";
import { ACTION_LABEL, routeFor, routeStages } from "./route.js";
```

- [ ] **Step 2: State** — next to `const [planning, setPlanning] = useState(null);` add:

```js
  // The route panel for one card: who does what at each stage, for that paper.
  const [routing, setRouting] = useState(null);
```

- [ ] **Step 3: `move` reads the paper's route** — replace the body of `move` from `// Only a signature stage needs a box.` down to the `notify(` call's closing `);` with:

```js
    // What THIS paper does at that stage — its route may differ from the board.
    const r = routeFor(doc, stage.id);
    const signs = r ? r.action === "sign" : (stage.kind === "signature" || (!stage.kind && stage.requiresSignature));
    const target = r ? { ...stage, signer: r.person || null, ccPeople: r.people || [] } : stage;
    // Already laid out for this stage? Then the card just goes. Asking again
    // for a box that has been decided is the thing pre-placing them removes.
    const planned = doc.plannedBoxes?.[stage.id]?.length > 0;
    if (signs && !boxes && !planned) { setPlacing({ doc, stage: target }); return; }
    try {
      const updated = await api.eaMove(doc.id, { toStageId: stage.id, boxes });
      setDocs((ds) => ds.map((d) => (d.id === doc.id ? updated : d)));
      setPlacing(null);
      const action = r ? r.action : null;
      notify(
        signs ? `Sent to ${target.signer?.name} to sign`
          : action === "concern" ? `${target.signer?.name} has been asked for their concern`
            : (action ? action === "inform" : stage.kind === "cc") ? `${ccNames(target)} ${(target.ccPeople?.length ?? 1) > 1 ? "have" : "has"} been told to read ${doc.title}`
              : `${doc.title} moved to ${stage.name}`,
        "success");
```

(Keep the `await onBoardChanged();` and the `catch` that follow unchanged.)

- [ ] **Step 4: `send` names the route's signer** — in `send`, after `if (!stage) return;` add

```js
    const r = routeFor(doc, stage.id);
    const target = r ? { ...stage, signer: r.person || null } : stage;
```

then use `target` in `setPlacing({ doc, stage: target, send: true })` and in `notify(\`Sent to ${target.signer?.name || "the signatory"} to sign\`, "success")`.

- [ ] **Step 5: Wire the panel** — add `onRoute: (d) => setRouting(d),` to the `cardProps` object, add `onRoute={(d) => setRouting(d)}` to the `<StageColumn …>` props (next to `onPlan=`), add `onRoute` to the `StageColumn` function's parameter list and pass `onRoute={onRoute}` on its `<Card …>`. Then, below the `{planning && (…)}` block, add:

```jsx
      {routing && (
        <RouteSettings doc={routing} executives={executives}
          onSaved={(updated, message) => {
            setDocs((ds) => ds.map((d) => (d.id === updated.id ? updated : d)));
            setRouting(null);
            notify(message, "success");
          }}
          onClose={() => setRouting(null)} />
      )}
```

- [ ] **Step 6: Planning reads and writes the paper's route** — change the `<PlanSignatures …>` element to:

```jsx
        <PlanSignatures doc={planning} stages={routeStages(planning, stages)} executives={executives}
          // What each stage asks for is now THIS paper's route, so the dialog
          // refreshes from the document it just changed — the board is untouched.
          onStagesChanged={(updated) => {
            setDocs((ds) => ds.map((d) => (d.id === updated.id ? updated : d)));
            setPlanning(updated);
          }}
```

(the `onSaved` and `onClose` props below it stay as they are).

- [ ] **Step 7: The card** — in `Card`, add `onRoute` to the props list, and after `const rq = doc.request;` add:

```js
  // What this paper does where it is now, and next — from its own route.
  const hereRoute = routeFor(doc, doc.stageId);
  const nextUp = doc.next;
```

In the header row, after the `<div className="min-w-0 flex-1">…</div>` that holds the title and file name, add the gear:

```jsx
        <button className="btn-ghost px-1.5 py-1 shrink-0" onClick={() => onRoute(doc)}
          aria-label="Route for this document" title="Route for this document — who does what at each stage">
          <Settings2 size={14} />
        </button>
```

Directly below that header row's closing `</div>`, add the next line:

```jsx
      {nextUp && (
        <div className="text-[11px] opacity-70 truncate" title={`Next: ${nextUp.stageName}`}>
          Next: {nextUp.stageName} · {nextUp.person?.name ? `${nextUp.person.name} · ` : ""}{ACTION_LABEL[nextUp.action]}
        </div>
      )}
```

In the Send button, replace `{stage.signer?.name || "the signatory"}` with `{hereRoute?.person?.name || stage.signer?.name || "the signatory"}`.

- [ ] **Step 8: Move-to menu** — at the top of the menu (before `{stages.filter((s) => s.id !== doc.stageId).map(…)}`) add a "next" entry, and mark skipped and signing stages from the route:

```jsx
            {nextUp && (
              <button className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-black/5 border-b font-medium" style={{ borderColor: "var(--c-ink-10)" }}
                onClick={() => { setMenu(false); const s = stages.find((x) => x.id === nextUp.stageId); if (s) onMove(doc, s); }}>
                <ArrowRight size={13} className="opacity-70" /> <span className="flex-1 truncate">Next: {nextUp.stageName}</span>
              </button>
            )}
```

and inside the existing per-stage menu button replace `{s.requiresSignature && <PenLine size={11} className="opacity-50" />}` with:

```jsx
                {routeFor(doc, s.id)?.action === "skip"
                  ? <span className="text-[10px] opacity-50">skipped</span>
                  : (routeFor(doc, s.id) ? routeFor(doc, s.id).action === "sign" : s.requiresSignature) && <PenLine size={11} className="opacity-50" />}
```

- [ ] **Step 9: Build** — `cd D:\OneSign-master\client; npm run build` → succeeds with no lint errors.

- [ ] **Step 10: Commit** — `feat(ea-flow client): gear and Next on each card; moves and sends follow the card's route`

---

### Task 9: The signature-box screen edits the paper's route, never the stage

**Files:**
- Modify: `client/src/views/ea-flow/PlanSignatures.jsx`

- [ ] **Step 1: Imports and choices** — add `CircleCheck, SkipForward` to the lucide import, `import { KIND_ACTION } from "./route.js";`, and replace `ASKS` with:

```js
// What a stage can do for THIS paper, in the words this screen uses.
const ASKS = [
  ["plain", "No one", Minus],
  ["signature", "Signs", PenLine],
  ["review", "Concern", CircleCheck],
  ["cc", "Reads", Eye],
  ["approval", "Approves", Stamp],
  ["skip", "Skip", SkipForward],
];
```

- [ ] **Step 2: `setAsk` writes the route** — replace the whole `setAsk` function with:

```js
  // What a stage asks for, for THIS paper only (owner, 2026-12-22) — saved to
  // the document's route; the board's stage is never changed from here.
  const setAsk = async (stage, kind, extra) => {
    if (savingStage) return;
    if (stage.routeState && stage.routeState !== "ahead") {
      setErr(`The card is at or past "${stage.name}" — move it back to change this stage`);
      return;
    }
    if (kind === "cc" && !extra?.ccIds?.length && !(stage.ccPeople || []).length) {
      setOpenCc(stage.id);
      return;
    }
    setSavingStage(stage.id); setErr(null);
    try {
      const action = KIND_ACTION[kind];
      const personId = ["signature", "review", "approval"].includes(kind)
        ? (extra?.signerId || stage.signer?.id || (kind === "approval" ? null : executives[0]?.id) || null)
        : null;
      const updated = await api.eaSetRoute(doc.id, [{
        stageId: stage.id, action, personId,
        peopleIds: kind === "cc" ? (extra?.ccIds || (stage.ccPeople || []).map((p) => p.id)) : [],
      }]);
      if (kind !== "signature") setByStage((prev) => { const next = { ...prev }; delete next[stage.id]; return next; });
      if (kind !== "cc") setOpenCc((id) => (id === stage.id ? null : id));
      await onStagesChanged(updated);
    } catch (e) { setErr(e.message || "Could not change what that stage asks for"); }
    finally { setSavingStage(null); }
  };
```

- [ ] **Step 3: The person picker also serves Concern** — change `{kind === "signature" && (` (the signer `<select>` block) to `{(kind === "signature" || kind === "review") && (`, its `onChange` to `onChange={(e) => setAsk(s, kind, { signerId: e.target.value })}`, and its empty option text to `{kind === "review" ? "Choose whose concern" : "Choose whose signature"}`.

- [ ] **Step 4: Wording** — change the list header `What each stage asks for · saved as you change it` to `What each stage asks for — this document only · saved as you change it`, and the per-stage buttons' `disabled` to `disabled={saving || blocked || (s.routeState && s.routeState !== "ahead")}`.

- [ ] **Step 5: Build** — `cd D:\OneSign-master\client; npm run build` → succeeds.

- [ ] **Step 6: Commit** — `feat(ea-flow client): signature boxes screen sets this paper's route, not the board`

---

### Task 10: Wording — "Read and sign off" becomes Concern

**Files:**
- Modify: `client/src/views/ea-flow/StageEditor.jsx` (line 17 and line 126)
- Modify: `client/src/App.jsx` (~lines 2172 and 2175)

- [ ] **Step 1: StageEditor** — line 17 becomes:

```js
  ["review", "Concern", "That person must open the document and give their concern — agreement, without a signature. It is recorded against them by name, nothing is drawn on the paper, and the card waits here until they have done it."],
```

and line 126's `"Who reads and signs off"` becomes `"Whose concern"`.

- [ ] **Step 2: The executive's reading list (`App.jsx`)** — in the For-your-information list:
  - `{d.asks === "approval" ? "Approved" : "Signed off"} {fmt(d.signedOffAt)}` → `{d.asks === "approval" ? "Approved" : "Concern given"} {fmt(d.signedOffAt)}`
  - `{d.asks === "approval" ? "Approve" : "I have read this"}` → `{d.asks === "approval" ? "Approve" : "Give concern"}`

- [ ] **Step 3: Check nothing else shows the old words** — run `grep -rn "Read and sign off\|I have read this\|Signed off" client/src` → no results except code comments.

- [ ] **Step 4: Build** — `npm run build` in `client/` → succeeds.

- [ ] **Step 5: Commit** — `feat(ea-flow): "Read and sign off" is now Concern, on both sides`

---

### Task 11: Verify end to end, then open the PR (do not merge)

- [ ] **Step 1: All server suites touched by this work** — from `server/`, each must end `… 0 failed`:
  `node test/eaRoute.test.mjs`, `node test/ea-route.integration.mjs`, `node test/ea-flow.integration.mjs`, `node test/ea-stage-mapping.integration.mjs`, `node test/emailOrgUrl.test.mjs`, `node test/workflow-complete.integration.mjs`.

- [ ] **Step 2: Fresh-database start** — prove the CREATE ordering on an empty schema: `cd server; $env:DB_NAME="signflow_freshcheck"; node --input-type=module -e "const db = await import('./src/db.js'); await db.initDb(); console.log((await db.query('SHOW TABLES LIKE ''ea_document_route''')).length); process.exit(0)"` → prints `1`. Then drop it: `node --input-type=module -e "const m = (await import('mysql2/promise')).default; const c = await m.createConnection({ host: process.env.DB_HOST||'localhost', user: process.env.DB_USER||'root', password: process.env.DB_PASSWORD||'' }); await c.query('DROP DATABASE signflow_freshcheck'); await c.end()"` (with `.env` loaded the same way the app does; if `DB_*` live only in `.env`, prefix with `import 'dotenv/config';`). Remove the `$env:DB_NAME` afterwards.

- [ ] **Step 3: Client build** — `cd client; npm run build` → succeeds.

- [ ] **Step 4: See it in the app** — start the local HQHB dev servers (via `.claude/launch.json` / the preview tool, not Bash), sign in as a local executive-assistant test user, open Document flow, and on a board with ≥3 stages:
  1. press the gear on a card → the panel lists every stage; the current one is marked and locked;
  2. set a Sign stage to Concern, another to Skip, swap a person → each sentence updates; Save → the card shows "Next: …";
  3. move the card on → Concern asks without a box; the skipped stage is jumped;
  4. open Signature boxes → its stage choices match the route and the board's stages are unchanged (open Edit stage to confirm).
  Take a screenshot of the panel for the PR.

- [ ] **Step 5: Push the branch and open the PR against `master`** — title `EA Document flow: a route for each document (Sign / Concern / Approve / Inform / Skip per card)`; body: the problem, what the EA sees, the lock refinement, tests run with counts, screenshot, "HQHB only; WAQF unaffected", and end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. **Do not merge** — merging `master` deploys HQHB and WAQF; that is the owner's call.

- [ ] **Step 6: After the owner merges and it is live** — the ≤30 s captioned "What's new" clip and catalogue entry for this feature.
