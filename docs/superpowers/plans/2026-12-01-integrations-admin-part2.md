# Admin → Integrations, Part 2 (add other systems: FACTS) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Super Admin adds a system (FACTS) from Admin → Integrations and it works at once with the same send-sign-collect flow as HRMS, with its own key, guide, documents, activity, health and change history — and its signers see "FACTS", not "HRMS".

**Architecture:** The registry and the connect router are already per system (Part 1). What is still HRMS-only is (a) set-up accepting only `hrms`, (b) the sender account, the `from=` in the signing link and a few words, (c) the signer-side routes and screens, which hard-code `/api/connect/hrms`. Part 2 lifts those three. The signer side moves to system-agnostic routes under `/api/connected`, because a request id is enough to know which system it belongs to; the old `/api/connect/hrms/{mine,return,handoff}` stay for browsers still running the previous build.

**Spec:** `docs/superpowers/specs/2026-12-01-integrations-admin-design.md`, section 8 (Part 2). Owner's addition (2026-12-01): the form should hold the details the other system's owner gives us, and the screen should give everything they need from us.

**Must not change:** every HRMS path, field, status and error word; `from=hrms` in HRMS's signing link; the `hrms-sign-done` / `hrms-sign-closed` notes HRMS's panel listens for. HQHB only.

---

### Task 1: Any system can be set up

**Files:** `server/src/db.js`, `server/src/connectedSystems.js`, `server/src/routes/integrations-admin.js`

- [ ] `connected_systems` gains `contact_name VARCHAR(191)`, `contact_email VARCHAR(191)`, `notes TEXT` (ALTERs placed after its CREATE).
- [ ] `createSystem` / `updateSystem` take `contactName`, `contactEmail`, `notes` (email shape-checked; audit action `details_changed`, no values).
- [ ] `POST /api/admin/integrations` accepts any `validSlug`; `slugFromName(name)` exported for the default (`"FACTS" → "facts"`, `"Finance App 2" → "finance-app-2"`). List answer gains `canAdd: true`.
- [ ] `view()` returns the three fields.

### Task 2: Each system is its own sender

**Files:** `server/src/hrmsConnect.js`, `server/src/routes/hrms-connect.js`, `server/src/integrationGuide.js`

- [ ] `systemUserFor(system)`: id `u_<slug>_system_<org>`, name = the system's name (kept in step on rename), email `<slug>-connect-<org>@system.invalid`, inactive, no sign-in. For `hrms` this is exactly today's account.
- [ ] `signUrlFor(requestId, slug)` → `…&from=<slug>`.
- [ ] Default title `"<Name> document"`. `systemUrl` accepted as another name for `hrmsUrl`.
- [ ] Guide: `systemUrl` for systems other than hrms; section 8 says what really happens inside a panel (a note to the parent page: `hrms-sign-done` / `hrms-sign-closed` for HRMS, `signflow-sign-done` / `signflow-sign-closed` for every other system).

### Task 3: Signer-side routes that do not name a system

**Files:** create `server/src/routes/connected-signer.js`; modify `server/src/hrmsConnect.js`, `server/src/hrmsHandoff.js`, `server/src/index.js`

- [ ] `GET /api/connected/mine` — the signed-in person's documents from every switched-on system, each with `system` (name) and `systemSlug`.
- [ ] `GET /api/connected/return/:requestId` — `{ returnUrl, system: { slug, name } }` for the signer of that document, its system switched on.
- [ ] `POST /api/connected/handoff` — spend a one-time pass (as today), refused when the document's system is off.
- [ ] `scopeAllows` allows `GET /api/connected/return/<rid>`; `EMPTY_FOR_SCOPED` answers `/api/connected/mine` with `[]`.
- [ ] `/api/connect/:system/mine` lists that system's documents only; `/return` and `/handoff` there check the document is that system's.

### Task 4: The signer's screens name the system

**Files:** `client/src/api.js`, `client/src/lib/hrmsReturn.js`, `client/src/components/HrmsDocuments.jsx`, `HrmsSigningBanner.jsx`, `HrmsDocumentOnly.jsx`, `client/src/App.jsx`

- [ ] The three calls use `/api/connected/*`.
- [ ] `?from=<any system short name>` is remembered (was `hrms` only); the pass in `?handoff=` is spent for any of them.
- [ ] After signing inside a panel the note's type follows the system (Task 2).
- [ ] One dashboard tile per system that sent this person something, named after it; the list, the pills ("Withdrawn by FACTS"), "Back to FACTS", and the banner ("Sent from FACTS for your signature") use the system's name. With only HRMS, every word on screen is what it is today.

### Task 5: Add system, in the Admin screen

**Files:** `client/src/views/integrations/IntegrationsList.jsx`, `ConnectionSection.jsx`

- [ ] **Add system** button → dialog: name, short name (filled from the name, editable, shown inside the address it produces), web address(es), owner's name, owner's email, notes. Then the key, once.
- [ ] Connection section: an "About this system" card to edit owner and notes.

### Task 6: Checks

- [ ] `integrations-admin.integration.mjs`: add a second system; its key does not open HRMS and HRMS's does not open it; neither reads the other's document; its signing link carries its own `from=`; the sender is named after it; `/api/connected/mine` shows both with their names; `/api/connected/return` names the system; switching one off leaves the other on and removes only its framing; a bad short name and a duplicate are refused.
- [ ] `hrms-connect.integration.mjs` (59) passes unchanged. `hrms-handoff.test.mjs` gains the new allowed path.
- [ ] `connected-systems.test.mjs`: `slugFromName`, the guide per system.
- [ ] Fresh empty database starts. `npm run build` passes. Browser: add FACTS, send a document, sign it as the named person, see FACTS's own sections fill.
