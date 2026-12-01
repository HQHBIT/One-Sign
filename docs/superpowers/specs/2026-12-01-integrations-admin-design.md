# Admin → Integrations — design

**Date:** 2026-12-01
**Status:** draft for owner review. Not implemented.
**Deployment:** **HQHB only.** On every other box (WAQF) the screen does not exist
and every route below answers 404. The UAT box runs as HQHB, so it is tested there
first.

## Problem

HRMS now sends approval files to SignFlow to be signed, and it works. But
everything about that connection lives outside SignFlow:

- The key and the HRMS address are GitHub secrets. Only the HQHBIT account can
  see or change them, and a change needs a deploy.
- Nothing in SignFlow shows whether the connection is on, what HRMS sent, or why
  a call was refused. Finding out means reading server logs.
- The hand-over document for the HRMS owner exists only as chat messages.
- The next system (FACTS, and others after it) would need the same manual work
  again, plus new development.

The owner wants the Admin panel to be the one place integrations are run from:
the keys, the hand-over guide, the plan, the log and the DevOps picture, for HRMS
now and for other systems later.

## Decisions (owner, 2026-12-01)

| Question | Answer |
|---|---|
| See or manage? | **Manage from Admin.** Create a new key, change addresses, switch on or off, with immediate effect and no deploy. |
| Future systems (FACTS) | **Same way as HRMS**: the system sends a PDF for one named person (by ITS) to sign, then collects the signed copy. A new system is added from the panel, with no development. |
| Who has access | **Only it@hqhb.in** (the Super Admin). Other Admin accounts do not see it. |
| Where | **HQHB only.** |

## What must not change

HRMS is live against a fixed contract. None of this changes:

- Every address under `/api/connect/hrms`, every field name, every status word
  and every error word.
- The current key and the current HRMS return address keep working through the
  upgrade. The HRMS owner does nothing.
- The signer's experience: the link `?request=<id>&from=hrms`, the one-time
  hand-off pass, signing inside an HRMS panel, the return to HRMS.

## Approach

HRMS becomes the first row in a list of **connected systems** that SignFlow keeps
in its own database. The existing HRMS code stops reading its key and addresses
from the server's settings file and reads them from that row instead. The same
code then serves any other row, so FACTS is a new row, not new code.

Rejected alternatives:

- *A screen that only displays today's settings.* Changing anything would still
  need GitHub and a deploy, and FACTS would still need development. The owner
  chose management.
- *Keep HRMS on server settings and build a second engine for new systems.* Two
  ways of doing one thing; every later fix would have to be made twice.

## 1. Who can open it

One rule, checked on the server for every Integrations route:

- the box is HQHB, **and**
- the signed-in account has the Admin role, **and**
- its email is the Super Admin address (`it@hqhb.in`; a server setting
  `INTEGRATIONS_ADMIN_EMAIL` can name a different one for a test box).

Anyone else gets 404, as if the screen did not exist. The Admin home shows the
**Integrations** tile only to that account.

Showing a key and making a new key also ask for the account's password again, so
a session left open on a desk cannot be used to take a key.

## 2. The screen

### Integrations (list)

One row per system: name, On/Off, last call, documents waiting, documents signed,
refusals and errors in the last 24 hours. HRMS is always listed on HQHB; if it has
never been set up (as on the UAT box) its row says "Not set up" with a **Set up**
button. **Add system** (delivered in Part 2) adds another.

### One system

| Section | Contents |
|---|---|
| **Connection** | SignFlow's address for this system (`https://signflow.umooriqtesadiyah.org/api/connect/<system>`). The key, hidden until **Show**, with **Copy**. The return addresses the system may send people back to, editable. An **On/Off** switch. |
| **New key** | Makes a fresh key. The old key keeps working for 24 hours so the other system is not cut off while its owner updates; **Stop the old key now** ends that early. |
| **Integration guide** | The hand-over document for the other system's owner (section 5), filled in with this system's real addresses. **Print / Save as PDF**. |
| **Documents** | Every document the system sent: reference, title, committee and stage, signer, status, Sign Number, and its timeline (below). Search by reference, title or signer; filter by status. |
| **Activity log** | Every call the system made (section 4). Filters, failures-only, CSV export. |
| **Health** | Calls today and over 7 days, split into OK / refused / error; average and slowest response time; wrong-key attempts; last successful call; documents waiting longer than 3 days. |
| **Changes** | Who did what to this connection and when: set up, key shown, new key made, old key stopped, switched on or off, addresses changed, renamed. |

**A document's timeline** is read from what SignFlow already records, with no new
bookkeeping: received (the document row), opened from the system (the one-time
pass was used), signed / declined / withdrawn (the request itself), signed copy
collected (the first successful collection call in the activity log).

A system cannot be deleted, only switched off, so its documents and history stay.

## 3. What is stored

Three new tables, and one new column. Every `CREATE TABLE` runs before any
`ALTER` that touches it (the fresh-database rule).

**`connected_systems`** — one row per system per organisation.

| Column | Meaning |
|---|---|
| `slug` | The system's short name in addresses: `hrms`, `facts`. Lower-case letters, digits and hyphens. Fixed once created. |
| `name` | What people see: "HRMS". |
| `enabled` | On or off. |
| `key_hash` | Fingerprint of the key. Incoming calls are checked against this, in constant time. |
| `key_sealed` | The key itself, encrypted with the box's existing encryption key (the one that protects confidential documents). Used only to show the key to the Super Admin. |
| `prev_key_hash`, `prev_key_expires_at` | The previous key's fingerprint, honoured until it expires. |
| `return_origins` | The allowed return addresses, comma separated. |
| `created_at`, `created_by`, `updated_at`, `org_id` | Housekeeping. |

If the box has no encryption key configured, a key cannot be stored for showing.
Setting up a system or making a new key is then refused with a plain message
("this server has no encryption key; ask DevOps"). It is never stored unencrypted.

**`connect_calls`** — the activity log (section 4).

**`connect_audit`** — the Changes list: system, time, who, action, and a short
detail (for an address change, the old and new values; never a key).

**`hrms_documents.system_slug`** — which system sent each document. Existing
rows are `hrms`. The table keeps its name; renaming it would risk the live
integration for no gain.

### Moving HRMS in (once, automatic)

On start-up, if the box is HQHB and has no `hrms` row but its settings file has
`HRMS_CONNECT_SECRET`, SignFlow creates the row from the settings: same key, same
return addresses, switched on. The Changes list records "brought in from server
settings". From then on **the database row is the only source**; the settings
file is ignored for the key and addresses.

`SIGNFLOW_PUBLIC_URL` stays a server setting. It is the box's own address, not a
property of any one system, and the screen shows it read-only.

After the move is verified on HQHB, the three GitHub secrets and the block that
writes them in `deploy-hqhb.yml` are no longer needed. Removing them is a
separate, later tidy-up that the owner decides on; leaving them does no harm.

### Speed and framing

The list of systems is small and read on every call, and the rule for which
sites may show SignFlow inside their own pages is needed on every page load and
cannot wait for a database query. So the server keeps the systems in memory,
loaded at start-up, reloaded straight after any change from the screen and every
60 seconds. Each box runs one server process, so a change is in force at once.

Sites allowed to frame SignFlow = the return addresses of every system that is
switched on. Switch a system off and its framing permission goes with it.

## 4. The activity log

One row for each server-to-server call, and for each use of a one-time pass:

| Field | Example |
|---|---|
| When | 2026-12-01 14:02:11 |
| System | hrms |
| Call | `POST /documents`, `GET /documents/:id/signed` (the pattern, not the raw address) |
| Result | 201, 409 |
| Reason | `unknown_signer`, `bad_return_url`, `not_signed`, `file_too_large` |
| Reference | the system's own reference, when the call carries one |
| Signer ITS | when the call carries one |
| Document | the SignFlow request id, when there is one |
| Took | milliseconds |
| From | the caller's network address |
| Size | bytes received, for an upload |

**Never recorded:** the key (not even a wrong one), the file, the signature
image, or the one-time pass.

Results are grouped so the Health numbers mean something:

- **OK** — 2xx, and the two "not yet" answers a system gets while polling
  (`not_signed`, `not_pending`).
- **Refused** — the caller's mistake: bad or missing fields, address not allowed,
  unknown signer, file too large, unknown document.
- **Error** — SignFlow's own fault (5xx).
- **Wrong key** — counted apart. Calls with a wrong or missing key are not
  written one row each (a stranger hammering the address would flood the log);
  they are counted per caller address per hour.

A call to a system that is switched off or does not exist is answered 404 and not
logged: there is no system to log it against.

The log is kept 90 days and pruned once a day. The signer's own screens (their
list of documents, the return to the system) are ordinary SignFlow traffic and
are not in this log.

## 5. The integration guide

Shown on the screen and printable. Built from the system's row, so the addresses
in it are always the real ones. The key is never printed in it: the guide says
"the key you were given", and the Super Admin hands the key over separately.

Contents:

1. **How it works** — the flow in plain words and a diagram: send the document,
   the person signs in SignFlow, collect the signed copy.
2. **Before you start** — what the system's owner must provide (its web
   address) and receive (SignFlow's address, the key).
3. **Signing every call** — the key as `Authorization: Bearer <key>`, kept on the
   system's server, never in a browser.
4. **The calls** — one block each, with fields, a worked example and the answer:
   send a document; where it stands; the signature used; the signed PDF;
   withdraw; get a one-time pass so the person need not sign in again.
5. **Where the signature goes** — how the `lines` boxes are measured.
6. **Statuses** — `pending`, `signed`, `rejected`, `cancelled`, and what each means.
7. **When a call is refused** — every error word, what caused it, what to do.
8. **Showing SignFlow inside your own page** — allowed only from the return
   addresses on file.
9. **Go-live plan** — a checklist: exchange addresses and key; send a test
   document to a test person; sign it; collect it; decline one; withdraw one;
   try a wrong key and a wrong return address; confirm each appears in the
   Activity log; switch to live.
10. **Who to contact, and what to quote** — the reference and the time of the
    call, so it can be found in the Activity log.

## 6. Routes

The system's own calls move from one fixed address to a pattern, and HRMS's
address is that pattern with `hrms` in it, so nothing changes for HRMS:

```
/api/connect/:system/...      the calls in the contract, unchanged
```

Unknown system, or switched off → 404. Wrong key → 401.

The Super Admin's calls, all under the rule in section 1:

```
GET    /api/admin/integrations                     the list, with the numbers per system
POST   /api/admin/integrations                     set up a system (Part 1: hrms only; Part 2: any)
GET    /api/admin/integrations/:slug               one system (never the key)
PATCH  /api/admin/integrations/:slug               name, return addresses, on/off
POST   /api/admin/integrations/:slug/key/show      password again → the key; recorded
POST   /api/admin/integrations/:slug/key/new       password again → a new key; old one lasts 24 h
POST   /api/admin/integrations/:slug/key/stop-old  ends the old key now
GET    /api/admin/integrations/:slug/documents     search, status filter, pages
GET    /api/admin/integrations/:slug/calls         filters, pages; ?format=csv for the export
GET    /api/admin/integrations/:slug/health
GET    /api/admin/integrations/:slug/changes
GET    /api/admin/integrations/:slug/guide         the guide's data
```

Return addresses are validated when saved: each must be a full `https://` (or
`http://` for a test box) address; anything after the host is dropped. Saving an
empty list is allowed but the screen warns that every document will be refused.

## 7. Code layout

Server:

- `connectedSystems.js` — the registry: load and cache, look up by slug, check a
  key, make and seal a key, the once-only move of HRMS from settings, the audit
  writer. No HTTP.
- `connectLog.js` — writes activity rows, counts wrong keys, prunes, and answers
  the list / health questions. No HTTP.
- `hrmsConnect.js` — keeps the document rules (signer lookup, box parsing,
  status words). Its three settings readers are replaced by registry look-ups.
- `routes/hrms-connect.js` — mounted at `/api/connect/:system`; resolves the
  system first, then exactly today's handlers.
- `routes/integrations-admin.js` — the Super Admin routes.
- `integrationGuide.js` — the guide's content as data.

Client:

- `views/integrations/IntegrationsList.jsx`, `IntegrationDetail.jsx`, and one
  small file per section (Connection, Guide, Documents, ActivityLog, Health,
  Changes). Lists use the shared search and pager.

## 8. Delivery

**Part 1 — HRMS in the panel.** Everything above for one system: the registry
with HRMS moved in, the activity log, the whole screen, the guide. Set up is
offered for `hrms` only.

**Part 2 — other systems.** **Add system** for any name. Each system gets its
own sender account (so the signer sees "FACTS", not "HRMS"), and the signer's
screens — the banner, the dashboard tile, the link's `from=` — name the system
the document came from. HRMS keeps `from=hrms`.

Each part: UAT box first, then HQHB, each only when the owner says so.

## 9. Testing

- The existing HRMS integration test keeps every contract check. Only its
  set-up changes: it creates the system through the Super Admin routes and reads
  the key from there, instead of starting the server with a key in its settings.
- New checks: only the Super Admin gets in (another Admin, and any account on a
  non-HQHB box, get 404); a wrong password does not show a key; the move from
  settings happens once and is not repeated; a new key works at once and the old
  one stops after 24 hours or on **Stop**; switching off answers 404 and removes
  the framing permission; an address change takes effect on the next call; every
  kind of call lands in the log with the right group; the key, the file and the
  pass never appear in any log row or audit row; wrong keys are counted, not
  listed; rows older than 90 days are pruned.
- A fresh, empty database starts cleanly.
- `npm run build` passes.

## Out of scope

- Systems that need something other than send-sign-collect.
- SignFlow calling the other system (notifications). Systems ask SignFlow, as
  HRMS does today.
- More than one signer per document.
- WAQF.
- Removing the GitHub secrets and the deploy block (a later tidy-up).
