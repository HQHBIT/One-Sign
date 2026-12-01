// Usage (from client/): node --test src/lib/documentOnly.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { documentOnlyStage, hrmsPanelMessage, documentFrame } from "./documentOnly.js";

test("document only: centred and capped on a desktop, the drawer unchanged otherwise", () => {
  const only = documentFrame(true);
  assert.equal(only.outer, "justify-center");
  assert.match(only.width, /max-w-5xl/);
  assert.equal(only.closeOnBackdrop, false, "a stray click beside the page does not close it");
  assert.deepEqual(documentFrame(false), { outer: "justify-end", backdrop: "rgba(15,26,46,.5)", width: "max-w-4xl", closeOnBackdrop: true });
});

const signer = { id: "u1", hasSignature: true };

test("the document, once it is here", () => {
  assert.equal(documentOnlyStage({ user: signer, req: null }), "loading");
  assert.equal(documentOnlyStage({ user: signer, req: { id: "r1" } }), "document");
});

test("no signature yet: the signer is told, the document is not opened", () => {
  assert.equal(documentOnlyStage({ user: { id: "u1", hasSignature: false }, req: { id: "r1" } }), "no-signature");
});

test("closed wins over everything", () => {
  assert.equal(documentOnlyStage({ user: signer, req: { id: "r1" }, closed: true }), "closed");
  assert.equal(documentOnlyStage({ user: { hasSignature: false }, req: null, closed: true }), "closed");
});

test("the panel messages HRMS listens for", () => {
  assert.deepEqual(hrmsPanelMessage("hrms-sign-closed", "r1"), { source: "signflow", type: "hrms-sign-closed", requestId: "r1" });
  assert.deepEqual(hrmsPanelMessage("hrms-sign-done", "r1"), { source: "signflow", type: "hrms-sign-done", requestId: "r1" });
});
