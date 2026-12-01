# Admin → Integrations, Part 1 (HRMS in the panel) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Super Admin (it@hqhb.in) runs the HRMS connection from Admin → Integrations on HQHB: key, return addresses, on/off, guide, documents, activity log, health and change history.

**Architecture:** A `connected_systems` table becomes the only source of a system's key and addresses; an in-memory copy (reloaded on change and every 60 s) serves the synchronous callers (key check, framing header). The existing HRMS router is mounted at `/api/connect/:system` and resolves the system first; a small middleware writes one `connect_calls` row per server-to-server call. A separate router, locked to HQHB + Super Admin, feeds the screen.

**Tech stack:** Node 20 / Express / mysql2, React + Vite + Tailwind classes already in the app, bcryptjs, the existing AES-GCM helper in `server/src/confidential.js`.

**Spec:** `docs/superpowers/specs/2026-12-01-integrations-admin-design.md`

**Ground rules (from this repo's history):**
- HQHB only: every new route answers 404 when `deploymentOrg() !== "hqhb"`.
- The HRMS contract under `/api/connect/hrms` must not change by one field.
- `CREATE TABLE` before any `ALTER` that touches it (`runSchema`), or a fresh database will not start.
- `org_id` on every INSERT.
- Never log or store a key, a file, a signature image or a one-time pass.
- Tests: `node --env-file=D:/OneSign/server/.env <test file>` from the worktree root. Never copy `.env` into the worktree.
- Client: `npm run build` (it runs eslint); no `eslint-disable` for `react-hooks/*`.
- Commits: `git commit -F <file>`.

---

## File map

| File | Responsibility |
|---|---|
| `server/src/db.js` (modify) | Three new tables, `hrms_documents.system_slug`. |
| `server/src/connectedSystems.js` (create) | Registry: cache, look-up, key check, make/seal/open a key, once-only import of HRMS from settings, audit writer, Super Admin rule. No HTTP. |
| `server/src/connectLog.js` (create) | Activity rows, wrong-key counters, pruning, list / health / timeline queries. No HTTP. |
| `server/src/hrmsConnect.js` (modify) | Settings readers replaced by registry look-ups. Document rules stay. |
| `server/src/routes/hrms-connect.js` (modify) | Resolve `:system`, log calls. Handlers otherwise unchanged. |
| `server/src/integrationGuide.js` (create) | The guide as data, built from a system row. |
| `server/src/routes/integrations-admin.js` (create) | The Super Admin routes. |
| `server/src/index.js` (modify) | Mount both routers, start the registry and the daily prune. |
| `server/test/connected-systems.test.mjs` (create) | Pure-logic checks (no server). |
| `server/test/integrations-admin.integration.mjs` (create) | The admin routes, the log, access rules. |
| `server/test/hrms-connect.integration.mjs` (modify) | Set-up/tear-down only: clear and restore the `hrms` row. |
| `client/src/api.js` (modify) | `integrations*` calls. |
| `client/src/views/integrations/*.jsx` (create) | List, detail, one file per section. |
| `client/src/App.jsx` (modify) | The tile and the tab. |

---

### Task 1: Schema

**Files:** Modify `server/src/db.js` (after the `hrms_documents` CREATE).

- [ ] Add, in this order:

```sql
CREATE TABLE IF NOT EXISTS connected_systems (
  id                  VARCHAR(64)  NOT NULL PRIMARY KEY,
  org_id              VARCHAR(32)  NOT NULL,
  slug                VARCHAR(40)  NOT NULL,
  name                VARCHAR(120) NOT NULL,
  enabled             TINYINT(1)   NOT NULL DEFAULT 1,
  key_hash            CHAR(64)     NOT NULL,
  key_sealed          TEXT         DEFAULT NULL,
  prev_key_hash       CHAR(64)     DEFAULT NULL,
  prev_key_expires_at BIGINT       DEFAULT NULL,
  return_origins      TEXT         NOT NULL,
  created_by          VARCHAR(64)  DEFAULT NULL,
  created_at          BIGINT       NOT NULL,
  updated_at          BIGINT       NOT NULL,
  UNIQUE KEY uq_connected_slug (org_id, slug)
);
CREATE TABLE IF NOT EXISTS connect_calls (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(32)  NOT NULL,
  system_slug VARCHAR(40)  NOT NULL,
  at          BIGINT       NOT NULL,
  call_name   VARCHAR(60)  NOT NULL,      -- "POST /documents"
  status      SMALLINT     NOT NULL,
  outcome     VARCHAR(12)  NOT NULL,      -- ok | refused | error
  reason      VARCHAR(60)  DEFAULT NULL,  -- the error word
  reference   VARCHAR(191) DEFAULT NULL,
  signer_its  VARCHAR(120) DEFAULT NULL,
  request_id  VARCHAR(64)  DEFAULT NULL,
  took_ms     INT          NOT NULL DEFAULT 0,
  ip          VARCHAR(64)  DEFAULT NULL,
  bytes_in    BIGINT       DEFAULT NULL,
  INDEX idx_calls_system_at (org_id, system_slug, at),
  INDEX idx_calls_request (request_id)
);
CREATE TABLE IF NOT EXISTS connect_wrong_keys (
  org_id      VARCHAR(32) NOT NULL,
  system_slug VARCHAR(40) NOT NULL,
  hour_start  BIGINT      NOT NULL,
  ip          VARCHAR(64) NOT NULL,
  attempts    INT         NOT NULL DEFAULT 0,
  last_at     BIGINT      NOT NULL,
  PRIMARY KEY (org_id, system_slug, hour_start, ip)
);
CREATE TABLE IF NOT EXISTS connect_audit (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(32)  NOT NULL,
  system_slug VARCHAR(40)  NOT NULL,
  at          BIGINT       NOT NULL,
  actor_id    VARCHAR(64)  DEFAULT NULL,
  actor_name  VARCHAR(191) DEFAULT NULL,
  action      VARCHAR(40)  NOT NULL,
  detail      VARCHAR(1000) DEFAULT NULL,
  INDEX idx_audit_system_at (org_id, system_slug, at)
);
ALTER TABLE hrms_documents ADD COLUMN system_slug VARCHAR(40) NOT NULL DEFAULT 'hrms';
```

- [ ] Verify: start the server against the dev database, health 200; then against a brand-new empty database, health 200.
- [ ] Commit.

### Task 2: The registry — `connectedSystems.js`

**Files:** Create `server/src/connectedSystems.js`, `server/test/connected-systems.test.mjs`.

Exports (names are used by later tasks exactly as written):

```js
export const integrationsHere = () => deploymentOrg() === "hqhb";
export const superAdminEmail = () => (process.env.INTEGRATIONS_ADMIN_EMAIL || "it@hqhb.in").trim().toLowerCase();
export const isSuperAdmin = (user) => integrationsHere() && user?.role === "admin"
  && String(user.email || "").toLowerCase() === superAdminEmail();

export const hashKey = (key) => sha256 hex of String(key).trim()
export const newKey = () => "sfk_" + crypto.randomBytes(32).toString("base64url")
export function parseOrigins(text)      // -> { origins: string[], rejected: string[] }; https/http origins only, de-duplicated
export const validSlug = (s) => /^[a-z][a-z0-9-]{1,38}$/.test(s)

export async function loadSystems()     // fills the cache from the database; called at start, after every change, every 60 s
export function startRegistry()         // loadSystems now + setInterval(60 s).unref()
export function systemBySlug(slug)      // from the cache; undefined on a non-HQHB box
export function keyMatches(system, bearerHeader, now = Date.now())  // constant time; honours prev key until it expires
export function frameOrigins()          // origins of every enabled system, de-duplicated

export async function createSystem({ slug, name, returnOrigins, actor, key })  // key optional (import); seals when encryption is on
export async function updateSystem(slug, { name, returnOrigins, enabled }, actor)
export async function rotateKey(slug, actor, now = Date.now())  // -> the new key; prev = old hash for 24 h
export async function stopOldKey(slug, actor)
export function revealKey(system)        // -> string | null (null when it was never sealed)
export async function audit(slug, actor, action, detail)
export async function importHrmsFromSettings()  // once: no hrms row + HRMS_CONNECT_SECRET set -> createSystem, audit "imported"
export const canSealKeys = () => confidential.isEnabled()
```

Rules:
- `createSystem` / `rotateKey` throw `RegistryError("no_encryption_key")` when `canSealKeys()` is false — except the import, which stores the hash alone so HRMS keeps working.
- Sealed form: `encryptBuffer(Buffer.from(key)).toString("base64")`.
- Every write ends with `await loadSystems()`.
- `audit` clips `detail` to 1000 characters and is never given a key.

Checks in `connected-systems.test.mjs` (pure functions, no database): `parseOrigins` keeps `https://a.org`, drops paths, rejects `ftp://x` and `not a url`, de-duplicates; `validSlug`; `hashKey` trims; `keyMatches` true for the current key, true for the previous key before expiry, false after, false for a missing/`Basic` header, false for an empty key; `newKey` gives 40+ characters and two calls differ; `isSuperAdmin` false for another admin and for a non-admin with that email.

- [ ] Write the checks, run, see them fail; implement; run, see them pass; commit.

### Task 3: The activity log — `connectLog.js`

**Files:** Create `server/src/connectLog.js`; extend `connected-systems.test.mjs` with the pure part.

```js
export function outcomeOf(status, reason)   // "ok" | "refused" | "error"
   // 2xx -> ok; 409 not_signed / not_pending -> ok; 5xx -> error; everything else -> refused
export async function recordCall({ slug, callName, status, reason, reference, signerIts, requestId, tookMs, ip, bytesIn })
export async function countWrongKey(slug, ip, now = Date.now())   // INSERT … ON DUPLICATE KEY UPDATE attempts = attempts + 1
export async function pruneCalls(now = Date.now(), keepDays = 90) // connect_calls + connect_wrong_keys
export function startCallPruning()                                // once at start + every 24 h, unref
export async function listCalls(slug, { outcome, q, from, to, limit, offset })  // -> { total, calls }
export async function health(slug, now = Date.now())  // today + 7 days by outcome, avg/max took_ms, wrong keys, last ok, waiting > 3 days
export async function listDocuments(slug, { q, status, limit, offset })         // -> { total, documents } with timeline
export async function summary(slug, now = Date.now()) // for the list row: lastCallAt, waiting, signed, refused24h, errors24h
```

`recordCall` never throws to its caller (a logging failure must not fail the call): it catches and `console.error`s the message only.

Timeline for a document: `receivedAt` = `hrms_documents.created_at`; `openedAt` = earliest `hrms_handoffs.used_at` for the request; `decidedAt` = signer's `signed_at` or the request's rejected/withdrawn time; `collectedAt` = earliest `connect_calls.at` where `call_name = 'GET /documents/:id/signed'` and status 200.

Checks: `outcomeOf` table (201 ok, 200 ok, 409 not_signed ok, 409 unknown_signer refused, 400 refused, 401 refused, 413 refused, 500 error).

- [ ] Checks fail → implement → pass → commit.

### Task 4: HRMS reads the registry

**Files:** Modify `server/src/hrmsConnect.js`, `server/src/routes/hrms-connect.js`, `server/src/index.js`, `server/test/hrms-connect.integration.mjs`.

- [ ] `hrmsConnect.js`: delete `secret`, `connectEnabled`, `bearerMatches`, `hrmsOrigins`; `allowedReturnUrl(value, system)` checks against `parseOrigins(system.return_origins).origins`; `frameAncestors()` returns `frameOrigins()`; `hrmsSystemUser` unchanged (Part 2 generalises it). `signUrlFor` unchanged.
- [ ] `routes/hrms-connect.js`: `Router({ mergeParams: true })`. First middleware: `req.system = systemBySlug(req.params.system)`; missing or not enabled → 404 `{ error: "Not found" }`. `systemOnly` uses `keyMatches(req.system, header)`; on failure `countWrongKey` then 401. A `logged(callName)` middleware placed before `systemOnly`'s success path: it notes the start time and, on `res.on("finish")`, calls `recordCall` with the status, the error word captured by wrapping `res.json` (reads `body.error` only), `req.body?.reference`, `req.body?.signerIts`, the document id (`req.params.id` or the created id), `req.ip`, and `req.file?.size`. `POST /handoff` (the pass being spent) is logged as `POST /handoff` with no key involved. `/mine` and `/return/:requestId` are not logged. The INSERT into `hrms_documents` also writes `system_slug`. Every look-up of a document adds `AND hd.system_slug = ?` so one system can never read another's.
- [ ] `index.js`: `await importHrmsFromSettings()` then `startRegistry()` before the app is built (after `initDb`); mount `app.use("/api/connect/:system", hrmsConnectRoutes)`; `startCallPruning()` beside `startDiskCachePruning()`.
- [ ] `hrms-connect.integration.mjs`: before the off server starts, save and delete any `connected_systems` row for (`ORG`, `hrms`) (ignore "table doesn't exist"); in `finally`, delete the row the run made and re-insert the saved one. No other line changes.
- [ ] Run the suite: every existing check passes. Commit.

### Task 5: The guide — `integrationGuide.js`

**Files:** Create `server/src/integrationGuide.js`.

`export function guideFor(system, publicUrl)` returns
`{ system, baseUrl, sections: [{ id, title, body: [ {p}|{code}|{table:{head,rows}}|{list}|{steps} ] }] }`
covering the ten sections in the spec. The key appears only as the words `<the key you were given>`. Every call's example uses `baseUrl`. The error table lists every error word the router can send: `unauthorized`, `missing_file`, `file_too_large`, `not_pdf`, `bad_signer_its`, `bad_reference`, `bad_lines`, `bad_return_url`, `unknown_signer`, `rejected_document`, `not_found`, `not_signed`, `not_pending`, `pass_invalid`.

- [ ] Check (in `connected-systems.test.mjs`): the guide for a fake system contains its base address in every example, lists all fourteen error words, and contains no string starting `sfk_`. Fail → implement → pass → commit.

### Task 6: The Super Admin routes

**Files:** Create `server/src/routes/integrations-admin.js`, `server/test/integrations-admin.integration.mjs`; modify `server/src/index.js` (mount at `/api/admin/integrations` **before** `app.use("/api", adminRoutes)`).

Gate, first in the router: `authRequired`, then `isSuperAdmin(req.user) ? next() : 404`. A scoped HRMS sign-in can never reach it (`scopeAllows` does not list these paths).

Routes exactly as in the spec, section 6. Details:
- `POST /` — Part 1 accepts only `slug: "hrms"`; anything else → 400 `only_hrms_yet`. 409 `exists` when it is already there. Answers `{ system, key }`.
- `POST /:slug/key/show`, `/key/new` — body `{ password }`; `bcrypt.compareSync(password, req.userRow.password_hash)`; wrong → 403 `wrong_password` and an audit row `key_refused`. Right → the key, and an audit row `key_shown` / `key_made`.
- `PATCH /:slug` — `returnOrigins` goes through `parseOrigins`; any rejected entry → 400 `bad_origin` naming it. Audit rows `switched_on` / `switched_off` / `addresses_changed` (old → new) / `renamed`.
- `GET /:slug/calls?format=csv` — `text/csv`, the same filters, capped at 20 000 rows.
- The system object sent to the screen never has `key_hash`, `key_sealed` or `prev_key_hash`; it has `hasKey`, `keyShowable`, `oldKeyUntil`.

Integration checks (own server; a test admin whose email is passed as `INTEGRATIONS_ADMIN_EMAIL`; a second plain admin):
1. another admin → 404 on every route; no token → 401.
2. `ORG_SLUG=waqf` server → 404 for the Super Admin too.
3. set up HRMS → key returned; `GET /api/connect/hrms/documents/x` with it → 404 `not_found` (authorised), without it → 401.
4. show key: wrong password 403 + audit; right password returns the same key + audit.
5. new key: new works at once; old still works; `stop-old` → old gives 401.
6. old key expiry: set `prev_key_expires_at` in the past through the database, wait for nothing (the check is on the timestamp) → 401 after a reload triggered by any PATCH.
7. switch off → connect route 404 and `X-Frame-Options: DENY`; switch on → `frame-ancestors` lists the origins.
8. change addresses → a document with the old origin is refused `bad_return_url`, with the new one accepted.
9. after one accepted document, one refused and three wrong-key calls: `calls` lists two rows with the right outcome and reason; wrong keys show as a count of 3; no row in `connect_calls`, `connect_audit` contains the key, and the CSV has the same two rows.
10. `documents` lists the document with `receivedAt`; `health` counts match; `guide` has the base address.
11. `bad_origin` for `ftp://x`; `only_hrms_yet` for `facts`.

- [ ] Checks fail → implement → pass → run the HRMS suite again → commit.

### Task 7: The screen

**Files:** Modify `client/src/api.js`, `client/src/App.jsx`; create under `client/src/views/integrations/`: `IntegrationsList.jsx`, `IntegrationDetail.jsx`, `ConnectionSection.jsx`, `GuideSection.jsx`, `DocumentsSection.jsx`, `ActivitySection.jsx`, `HealthSection.jsx`, `ChangesSection.jsx`, `format.js` (IST date, durations, outcome colours).

- [ ] `api.js`: `integrationsList`, `integrationsCreate`, `integrationGet`, `integrationUpdate`, `integrationShowKey`, `integrationNewKey`, `integrationStopOldKey`, `integrationDocuments`, `integrationCalls`, `integrationCallsCsv` (returns a Blob), `integrationHealth`, `integrationChanges`, `integrationGuide`.
- [ ] `App.jsx` `AdminView`: on HQHB, call `api.integrationsList()` once; if it answers, show the tile **Integrations** ("Connected systems: keys, guide, documents and activity."); a 404 hides it. `tab === "integrations"` renders `IntegrationsList`.
- [ ] `IntegrationsList`: one card per system with On/Off, last call, waiting, signed, refused and errors in 24 h; "Not set up" + **Set up HRMS** when there is none (asks for the HRMS web address).
- [ ] `IntegrationDetail`: a section bar (Connection · Guide · Documents · Activity · Health · Changes) and the section below it.
- [ ] `ConnectionSection`: address with Copy; key hidden, **Show** opens a password prompt, then the key with Copy and auto-hide after 60 s; **New key** (password, then shows the new key once and the "old key works until …" note with **Stop the old key now**); return addresses editor (one per line) with the empty-list warning; On/Off with a confirm when switching off.
- [ ] `GuideSection`: renders the guide's blocks; **Print / Save as PDF** (`window.print()` with a print stylesheet that shows only the guide).
- [ ] `DocumentsSection`, `ActivitySection`, `ChangesSection`: tables using the shared `ListSearch` and `Pager`; Activity has an outcome filter, a date range and **Export CSV**; a document row expands to its timeline.
- [ ] `HealthSection`: the numbers as tiles; refused and error counts link to the Activity log filtered accordingly.
- [ ] `npm run build` passes. Commit.

### Task 8: Verify in the browser

- [ ] Run the server (dev database) and the client; sign in as the seeded admin (`it@hqhb.in`).
- [ ] Set up HRMS, show the key, send a document with it from a script, see it in Documents and Activity, sign it as the named person, collect it, see the timeline complete; make a new key; switch off and on; export the CSV; print the guide.
- [ ] Sign in as another admin: no tile, routes 404.
- [ ] Screenshots for the owner. Record a ≤30 s "What's new" clip + catalogue entry (house rule for every shipped feature) — done at ship time, not before review.

### Task 9: Hand over

- [ ] Full test run: `connected-systems.test.mjs`, `integrations-admin.integration.mjs`, `hrms-connect.integration.mjs`, `hrms-handoff.test.mjs`, plus the suites that touch requests (`ea-flow`, `ea-stage-mapping`).
- [ ] Report to the owner; push and open the PR to UAT only when the owner says so.

---

## Spec coverage

| Spec section | Task |
|---|---|
| 1 Who can open it | 2 (`isSuperAdmin`), 6 (gate, password again), 7 (tile) |
| 2 The screen | 7 |
| 3 What is stored, moving HRMS in, speed and framing | 1, 2, 4 |
| 4 Activity log | 3, 4, 6 |
| 5 Integration guide | 5, 7 |
| 6 Routes | 4, 6 |
| 7 Code layout | file map |
| 8 Delivery | Part 1 only; Part 2 gets its own plan |
| 9 Testing | 2–6, 8, 9 |
