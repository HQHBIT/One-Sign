// Usage (from client/): node --test src/lib/documentOnly.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { documentOnlyStage, hrmsPanelMessage } from "./documentOnly.js";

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
