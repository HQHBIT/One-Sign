// What a sign-in from an HRMS hand-off may reach: its own document's screens only.
// Usage (from the repo root): node --test server/test/hrms-handoff.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { scopeAllows, EMPTY_FOR_SCOPED } from "../src/hrmsHandoff.js";

const RID = "req_abc.123";

test("its own document: view, file, approve, decline", () => {
  assert.equal(scopeAllows("GET", `/api/requests/${RID}`, RID), true);
  assert.equal(scopeAllows("GET", `/api/requests/${RID}/file`, RID), true);
  assert.equal(scopeAllows("POST", `/api/requests/${RID}/approve`, RID), true);
  assert.equal(scopeAllows("POST", `/api/requests/${RID}/recommend`, RID), true);
  assert.equal(scopeAllows("GET", `/api/connect/hrms/return/${RID}`, RID), true);
  assert.equal(scopeAllows("GET", `/api/connected/return/${RID}`, RID), true, "the address the app now asks");
});

test("the screen it needs: who am I, my signatures, the request list (filtered)", () => {
  assert.equal(scopeAllows("GET", "/api/auth/me", RID), true);
  assert.equal(scopeAllows("GET", "/api/users/me/signatures", RID), true);
  assert.equal(scopeAllows("GET", "/api/users/me/signatures/sig_1/image", RID), true);
  assert.equal(scopeAllows("GET", "/api/requests?x=1", RID), true);
});

test("anything else is refused", () => {
  assert.equal(scopeAllows("GET", "/api/requests/req_other", RID), false);
  assert.equal(scopeAllows("POST", "/api/requests/req_other/approve", RID), false);
  assert.equal(scopeAllows("GET", "/api/requests/req_abcX123", RID), false, "the dot in the id is not a wildcard");
  assert.equal(scopeAllows("POST", "/api/users/me/signatures", RID), false, "no new signatures");
  assert.equal(scopeAllows("DELETE", "/api/users/me/signatures/sig_1", RID), false);
  assert.equal(scopeAllows("POST", "/api/requests/batch-approve", RID), false);
  assert.equal(scopeAllows("GET", "/api/users", RID), false);
  assert.equal(scopeAllows("GET", "/api/connect/hrms/return/req_other", RID), false);
  assert.equal(scopeAllows("GET", "/api/connected/return/req_other", RID), false);
  assert.equal(scopeAllows("GET", "/api/connected/mine", RID), false, "answered empty instead, never reached");
  assert.equal(scopeAllows("POST", "/api/auth/change-password", RID), false);
  assert.equal(scopeAllows("GET", `/api/requests/${RID}`, ""), false, "no request, nothing");
});

test("shell reads are answered empty, in the shape the screens read", () => {
  for (const [p, body] of EMPTY_FOR_SCOPED) assert.ok(p.startsWith("/api/") && body !== undefined);
  assert.equal(EMPTY_FOR_SCOPED.has("/api/requests"), false);
  assert.deepEqual(EMPTY_FOR_SCOPED.get("/api/ea-cc"), { documents: [] });
  assert.deepEqual(EMPTY_FOR_SCOPED.get("/api/teams"), { teams: [] });
  assert.deepEqual(EMPTY_FOR_SCOPED.get("/api/connected/mine"), []);
});

test("what's new stays the person's own", () => {
  assert.equal(scopeAllows("GET", "/api/whats-new", RID), true);
  assert.equal(scopeAllows("POST", "/api/whats-new/seen", RID), true);
});
