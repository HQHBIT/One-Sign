# EA Document flow — a route for each document

Date: 2026-12-22 · Owner-approved design · HQHB only (the Document flow exists only there)

## Problem

An Executive Assistant moves documents through a board of stages. Each stage has a
person and an action fixed when the stage was built (signs, reads, signs off,
approves). Real documents differ: at the same stage one paper needs the person's
**signature**, another only their **concern** (agreement, no signature), and a third
should **bypass** the stage altogether. Sometimes a different executive must act.

Today the only way to get that is to edit the stage, which changes it for every
document on the board. The signature-planning screen does exactly that behind the
EA's back (`client/src/views/ea-flow/PlanSignatures.jsx:89` calls `eaUpdateStage`).
And there is no single place showing what each stage will do for this paper.

## Goal

From a settings (gear) icon on each card, the EA sees the whole route for that
document and can set, per stage and **for this document only**:

- the action — chosen from the system's options: **Sign · Concern · Approve · For
  information · Skip this stage**;
- the person — the stage's usual person by default, swappable for another Executive;
- and reads one plain sentence per stage saying exactly what will happen there.

The board and its stages are unchanged; their settings become the defaults.

## Decisions (owner, 2026-12-22)

| Question | Decision |
|---|---|
| What is "Concern"? | Agreement without signature: the person opens the document and records that they concur, by name and time. Nothing is drawn on the paper; the card waits for them. It is today's "Read and sign off", renamed. |
| Scope of a change | This document only. The stage keeps its default for every other document. |
| Can the person be changed? | Yes, per document, to another Executive. |
| Where is it set? | One "Route for this document" panel opened from the card's gear, listing every stage. Set on arrival, changeable until the card reaches a stage. |
| Executive's wording for Concern | Button "Give concern"; recorded as "Concern given" (owner said proceed; one word on both sides). |
| Who can be named | Executives only (role `executive`), the rule set for signatories on 2026-10-31. |

## What the EA sees

**The card** shows where it is and what happens next, e.g. "Next: CFO · Concern", and a
gear icon.

**The gear** opens *Route for this document* (modal):

| Column | Content |
|---|---|
| Stage | Stage name, in board order. Passed stages show a lock; the current stage a marker. |
| Person | The stage's person by default; a picker of active Executives. For *For information*, several people may be chosen. |
| Action | Sign · Concern · Approve · For information · Skip this stage. (A stage whose default is a holding step also offers "Holding step — nobody asked".) |
| What will happen | One sentence, updated live, e.g. "CFO opens it and records agreement. No signature. The card waits for them." / "Skipped — nobody is asked; recorded as skipped." / "CEO signs on the paper." with a **Place box** link for Sign. |

Footer: "Board defaults are unchanged for other documents", **Reset to board defaults**,
**Save route**.

Rows are editable only for stages the card has not yet reached, and for the current
stage until someone there has been asked. A locked current stage reads
"Sent to X — waiting".

## Behaviour

- **Move to next** goes to the next stage that is not set to Skip. Stages jumped over
  are recorded as skipped in the movement history (existing `skipped_stage_ids`) and
  shown as "Skipped" on the dashboard. Dragging to any stage still works as today.
- **On arrival** the stage does what the route says, using the existing machinery:
  - *Sign* → the one-person signing request is raised to the chosen person with the
    planned box (as today); the card waits until signed.
  - *Concern* → the person is notified through the existing reader inbox and presses
    "Give concern"; the card waits for them (today's review behaviour).
  - *Approve* → with a person named, they approve and the existing Approved stamp with
    time is recorded; with nobody named, arriving stamps it (as today).
  - *For information* → the chosen people are shown the document (opened / not opened
    tracked, reminders as today); the card does not wait.
  - *Skip* → the card never stops here; nobody is asked.
- If the route names an action that needs a person and nobody is chosen, saving is
  refused with a clear message (the person field is required in the panel).
- A person deactivated after the route was saved is caught on arrival with the
  existing "no longer active — edit the route" error.
- **Untouched cards** (no route rows) behave exactly as today.
- Stage-wide settings — telling Executive Management when a card arrives, the email
  switch — stay on the stage and apply to every document.
- **Signature planning** (Place box / Plan signatures) reads each stage's action from
  the document's route and saves the choice there; it no longer edits the stage.

## Design

### Data

New table, created in `runSchema` before any ALTER that could reference it (see the
fresh-DB ordering rule):

```sql
CREATE TABLE IF NOT EXISTS ea_document_route (
  document_id VARCHAR(64) NOT NULL,
  stage_id    VARCHAR(64) NOT NULL,
  action      ENUM('hold','sign','concern','approve','inform','skip') NOT NULL,
  person_id   VARCHAR(64) NULL,         -- sign / concern / approve
  people_json TEXT NULL,                -- inform: JSON array of user ids
  updated_at  BIGINT NOT NULL,
  updated_by  VARCHAR(64) NOT NULL,
  PRIMARY KEY (document_id, stage_id),
  FOREIGN KEY (document_id) REFERENCES ea_documents(id) ON DELETE CASCADE,
  FOREIGN KEY (stage_id)    REFERENCES ea_stages(id)    ON DELETE CASCADE
);
```

A row exists only for a stage the EA changed for that document. Deleting a document
or a stage deletes its rows (cascade, as `ea_approvals` does).

### Server (`server/src/routes/ea-flow.js`)

- `effectiveStage(doc, stage)` returns the stage with this document's row applied:
  action → `stage_kind` (`sign`→`signature`, `concern`→`review`, `approve`→`approval`,
  `inform`→`cc`, `hold`→`plain`), `person_id` → `signer_id`, plus `skip: true`. The
  existing helpers (`kindOf`, `needsSignature`, `isCc`, `holderOf`, `waitsForHolder`,
  `isApproval`) keep their signatures and are called on the effective stage.
- Every per-document read of a stage goes through it: `enterStage`, the move gate,
  `/send`, `docOut` (card "next" line and state), `holderSignedOff`, planned boxes,
  the dashboard, and CC recipients (`people_json` overrides `ea_stage_cc` for this
  document).
- `GET /documents/:id/route` → every stage in order with default and effective
  person/action, lock state and the "what will happen" sentence's inputs.
- `PUT /documents/:id/route { stages: [{ stageId, action, personId?, peopleIds? }] }`
  replaces the document's rows. Validation: the EA's own board; stages on that board;
  people are active Executives; a person present where the action needs one; locked
  stages unchanged (409 with "Sent to X — waiting"). A row equal to the stage default
  is not stored. `DELETE` resets to defaults.
- "Move to next" (client) asks for the next non-skipped stage; the server records the
  jumped stages as today.

### Client (`client/src/views/ea-flow/`)

- `Board.jsx` card: gear button and the "Next: <person> · <action>" line.
- New `RouteSettings.jsx`: the panel above.
- `PlanSignatures.jsx`: read/save actions via the route API; remove the
  `eaUpdateStage` call.
- Wording: "Read and sign off" → **Concern** in `StageEditor.jsx`, cards, dashboard;
  the executive's reader (`App.jsx` around :2158–2175): button "Give concern",
  recorded "Concern given".

## Testing

New `server/test/ea-route.integration.mjs`:

1. Two cards on the same Sign stage; one set to Concern → that card raises no signing
   request and waits for "Give concern"; the other still raises a signing request.
2. Skip → move-next lands after the stage; movement records it as skipped; nobody
   notified.
3. Swap person → the request / notice goes to the chosen Executive; a non-Executive is
   refused (400).
4. Lock → after arrival has asked someone, changing that stage is refused (409).
5. Planning boxes for one document leaves the stage's `stage_kind` / `signer_id`
   untouched.
6. A card with no route rows behaves exactly as before (existing suites still pass).
7. For information with two people → both get notices; the card is free to move.

Also run the existing Document flow suites, `npm run build` (includes lint) in client.

## Out of scope

- Changing the board/stage model, the per-executive tabs, delegation rights.
- A remark / objection with Concern (owner chose agreement without signature).
- Multi-signer requests in one step (each Sign stage stays a one-person request).

## Rollout

HQHB only; merging to master also deploys WAQF, where the Document flow is off and
nothing changes. After release: the ≤30 s captioned "What's new" clip and catalogue
entry.
