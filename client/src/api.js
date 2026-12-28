// API wrapper for SignFlow client.
// Bearer-token auth via localStorage. Sent on every request as
// Authorization: Bearer <token>. (httpOnly cookie auth was reverted
// pending diagnosis — see commit history.)

const TOKEN_KEY = "sf_token";

let _token = null;
let _onLogout = null;
// A sign-in from an HRMS hand-off lives in memory only, so the person's own
// SignFlow sign-in on this browser is never replaced or signed out by it.
let _sessionOnly = false;

export const api = {
  // -------- token management --------
  init() { if (_sessionOnly) return _token; _token = localStorage.getItem(TOKEN_KEY); return _token; },
  setToken(t) { _token = t; if (_sessionOnly) return; if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); },
  useSessionOnlyToken(t) { _sessionOnly = true; _token = t; },
  isSessionOnly() { return _sessionOnly; },
  getToken() { return _token; },
  onAuthExpired(fn) { _onLogout = fn; },

  // -------- low-level fetch --------
  async fetch(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    const sentToken = _token;
    if (sentToken) headers.Authorization = `Bearer ${sentToken}`;
    if (opts.body && !(opts.body instanceof FormData) && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, { ...opts, headers });
    const ct = res.headers.get("content-type") || "";
    // Auth endpoints return 401 for bad credentials — surface the real error message
    // instead of treating it as session expiry.
    const isAuthRequest = path.startsWith("/api/auth/login");
    if (res.status === 401 && !isAuthRequest) {
      // Several requests fly at once on boot. Only the first 401 for the token
      // still in use signs out and announces it — the rest, and any stragglers
      // from a session already replaced by a fresh sign-in, stay quiet.
      if (sentToken && _token === sentToken) {
        _token = null; if (!_sessionOnly) localStorage.removeItem(TOKEN_KEY);
        _onLogout?.();
      }
      throw Object.assign(new Error("Session expired"), { status: 401 });
    }
    if (!res.ok) {
      let msg = res.statusText, code = null, needsUnlock = false, attemptsLeft, detail = null;
      if (ct.includes("application/json")) {
        try {
          const b = await res.json();
          msg = b.error || msg; code = b.code || null;
          // Some routes answer { error: "<word>", message: "<sentence>" }: the
          // word is for code, the sentence is for the person.
          detail = typeof b.message === "string" ? b.message : null;
          // A locked confidential document isn't an error to shout about — the
          // caller turns this into the unlock prompt.
          needsUnlock = b.needsUnlock === true;
          attemptsLeft = b.attemptsLeft;
        } catch {}
      }
      throw Object.assign(new Error(msg), { status: res.status, code, needsUnlock, attemptsLeft, detail });
    }
    if (opts.raw) return res;
    if (ct.includes("application/json")) return res.json();
    return res;
  },

  // -------- auth --------
  // `org` is the organisation whose door this sign-in is at. The server checks
  // the account actually belongs to it and refuses otherwise — with a response
  // identical to a wrong password, so the form reveals nothing.
  login(email, password, org) {
    return this.fetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(org ? { email, password, org } : { email, password })
    });
  },
  // The organisations offered on the landing page. Public — it is what a visitor
  // sees before they have any identity.
  organisations() { return this.fetch("/api/auth/organisations").then(r => r.organisations || []); },
  // What the login screen should offer (oneAccess SSO vs local password form).
  // Scoped to one organisation when given: WAQF's door never offers SSO.
  authConfig(org) {
    return this.fetch(`/api/auth/config${org ? `?org=${encodeURIComponent(org)}` : ""}`);
  },
  // Exchange an oneAccess access token (from the SSO redirect ?token=) for a
  // SignFlow session. Returns { token, user }.
  oneAccessCallback(token) {
    return this.fetch("/api/auth/oneaccess/callback", { method: "POST", body: JSON.stringify({ token }) });
  },
  logout() {
    // Local-only — server has no /logout endpoint on this branch.
    this.setToken(null);
    return Promise.resolve();
  },
  me() { return this.fetch("/api/auth/me"); },
  // First-run capture of a oneAccess user's work email (becomes their primary
  // address for all notifications). Returns { user }.
  setWorkEmail(email) { return this.fetch("/api/auth/me/work-email", { method: "PUT", body: JSON.stringify({ email }) }); },

  // -------- WebAuthn / biometric sign-in --------
  webauthnRegisterOptions() { return this.fetch("/api/webauthn/register/options", { method: "POST" }); },
  webauthnRegisterVerify(body) { return this.fetch("/api/webauthn/register/verify", { method: "POST", body: JSON.stringify(body) }); },
  webauthnLoginOptions(email) { return this.fetch("/api/webauthn/login/options", { method: "POST", body: JSON.stringify(email ? { email } : {}) }); },
  webauthnLoginVerify(body) { return this.fetch("/api/webauthn/login/verify", { method: "POST", body: JSON.stringify(body) }); },
  webauthnCredentials() { return this.fetch("/api/webauthn/credentials").then(r => r.credentials); },
  webauthnRemoveCredential(id) { return this.fetch(`/api/webauthn/credentials/${id}`, { method: "DELETE" }); },

  // -------- executive ↔ assistant mapping --------
  execAssistLinks() { return this.fetch("/api/executive-assistants").then(r => r.links); },
  assistantCandidates() { return this.fetch("/api/executive-assistants/assistant-candidates").then(r => r.candidates); },
  executiveCandidates() { return this.fetch("/api/executive-assistants/executive-candidates").then(r => r.candidates); },
  createExecAssistLink(body) { return this.fetch("/api/executive-assistants", { method: "POST", body: JSON.stringify(body) }).then(r => r.link); },
  updateExecAssistLink(id, body) { return this.fetch(`/api/executive-assistants/${id}`, { method: "PUT", body: JSON.stringify(body) }).then(r => r.link); },
  deleteExecAssistLink(id) { return this.fetch(`/api/executive-assistants/${id}`, { method: "DELETE" }); },
  // -------- assistant acting on behalf --------
  assistExecutives() { return this.fetch("/api/assist/executives").then(r => r.executives); },
  assistRequests(executiveId) { return this.fetch(`/api/assist/${executiveId}/requests`); }, // { requests, scope }
  // instant / addDate: the same choices an approver makes in their own drawer.
  assistApprove(executiveId, id, { instant, addDate } = {}) {
    return this.fetch(`/api/assist/${executiveId}/requests/${id}/approve`, { method: "POST", body: JSON.stringify({ instant: !!instant, addDate: !!addDate }) });
  },
  assistReject(executiveId, id, reason, voice) {
    const url = `/api/assist/${executiveId}/requests/${id}/reject`;
    if (voice) {
      const fd = new FormData();
      fd.append("reason", reason || "");
      fd.append("voice", voice, "voice-note");
      return this.fetch(url, { method: "POST", body: fd });
    }
    return this.fetch(url, { method: "POST", body: JSON.stringify({ reason }) });
  },
  assistRecommend(executiveId, id, recommendation) {
    return this.fetch(`/api/assist/${executiveId}/requests/${id}/recommend`, { method: "POST", body: JSON.stringify({ recommendation }) });
  },
  // The signature that would be stamped on the executive's behalf, for the preview.
  async assistSignatureBlob(executiveId) {
    const res = await this.fetch(`/api/assist/${executiveId}/signature-image`, { raw: true });
    return URL.createObjectURL(await res.blob());
  },
  // HQHB Signature register (admin): search, and one Sign Number's full trace.
  adminSignRegister({ q = "", limit = 50, offset = 0 } = {}) {
    return this.fetch(`/api/admin/sign-register?q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}`);
  },
  adminSignNumber(signNo) { return this.fetch(`/api/admin/sign-register/${encodeURIComponent(signNo)}`); },
  // Admin → Integrations (HQHB, Super Admin only): the connected systems, their
  // keys, guide, documents, activity, health and change history. Everyone else
  // gets 404 from every one of these.
  integrationsList() { return this.fetch("/api/admin/integrations"); },
  integrationsCreate(body) { return this.fetch("/api/admin/integrations", { method: "POST", body: JSON.stringify(body) }); },
  integrationGet(slug) { return this.fetch(`/api/admin/integrations/${slug}`); },
  integrationUpdate(slug, body) { return this.fetch(`/api/admin/integrations/${slug}`, { method: "PATCH", body: JSON.stringify(body) }); },
  integrationShowKey(slug, password) { return this.fetch(`/api/admin/integrations/${slug}/key/show`, { method: "POST", body: JSON.stringify({ password }) }); },
  integrationNewKey(slug, password) { return this.fetch(`/api/admin/integrations/${slug}/key/new`, { method: "POST", body: JSON.stringify({ password }) }); },
  integrationStopOldKey(slug) { return this.fetch(`/api/admin/integrations/${slug}/key/stop-old`, { method: "POST" }); },
  integrationDocuments(slug, p = {}) { return this.fetch(`/api/admin/integrations/${slug}/documents?${new URLSearchParams(p)}`); },
  integrationCalls(slug, p = {}) { return this.fetch(`/api/admin/integrations/${slug}/calls?${new URLSearchParams(p)}`); },
  async integrationCallsCsv(slug, p = {}) {
    const res = await this.fetch(`/api/admin/integrations/${slug}/calls?${new URLSearchParams({ ...p, format: "csv" })}`, { raw: true });
    return res.blob();
  },
  integrationHealth(slug) { return this.fetch(`/api/admin/integrations/${slug}/health`); },
  integrationChanges(slug, p = {}) { return this.fetch(`/api/admin/integrations/${slug}/changes?${new URLSearchParams(p)}`); },
  integrationGuide(slug) { return this.fetch(`/api/admin/integrations/${slug}/guide`); },
  // What the executive was sent to read (Document flow review / CC), and the file.
  assistForInfo(executiveId) { return this.fetch(`/api/assist/${executiveId}/for-info`).then(r => r.documents); },
  async assistForInfoFileUrl(executiveId, documentId) {
    const res = await this.fetch(`/api/assist/${executiveId}/for-info/${documentId}/file`, { raw: true });
    return URL.createObjectURL(await res.blob());
  },
  assistSetSignature(executiveId, dataUrl) { return this.fetch(`/api/assist/${executiveId}/signature`, { method: "PUT", body: JSON.stringify({ dataUrl }) }); },
  // -------- approve directly from the email (token-authenticated) --------
  emailApprovePreview(token) { return this.fetch("/api/email-approve/preview", { method: "POST", body: JSON.stringify({ token }) }); },
  emailApprove(token) { return this.fetch("/api/email-approve", { method: "POST", body: JSON.stringify({ token }) }); },
  forgotPassword(email) {
    return this.fetch("/api/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
  },
  // Self-service password reset via emailed OTP (no admin approval).
  sendResetOtp(email) {
    return this.fetch("/api/auth/forgot-password/send-otp", { method: "POST", body: JSON.stringify({ email }) });
  },
  resetWithOtp({ email, otp, newPassword }) {
    return this.fetch("/api/auth/forgot-password/verify-otp", { method: "POST", body: JSON.stringify({ email, otp, newPassword }) });
  },
  changePassword(currentPassword, newPassword) {
    return this.fetch("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword })
    });
  },

  // -------- self-registration --------
  register({ name, email, password, teamName, reportingManager }) {
    return this.fetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password, teamName, reportingManager })
    });
  },
  listRegistrations() { return this.fetch("/api/registrations"); }, // { registrations, pending }
  approveRegistration(id) { return this.fetch(`/api/registrations/${id}/approve`, { method: "POST" }); },
  rejectRegistration(id, reason) {
    return this.fetch(`/api/registrations/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
  },

  // -------- password reset requests --------
  requestReset({ email, newPassword }) {
    return this.fetch("/api/auth/request-reset", { method: "POST", body: JSON.stringify({ email, newPassword }) });
  },
  listPasswordResets() { return this.fetch("/api/password-resets"); }, // { resets, pending }
  approvePasswordReset(id) { return this.fetch(`/api/password-resets/${id}/approve`, { method: "POST" }); },
  rejectPasswordReset(id, reason) {
    return this.fetch(`/api/password-resets/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
  },

  // -------- teams --------
  listTeams() { return this.fetch("/api/teams").then(r => r.teams); },
  createTeam(name) { return this.fetch("/api/teams", { method: "POST", body: JSON.stringify({ name }) }); },
  // Renaming is safe for everything that points at a team by id — members,
  // approvers and past requests all do. The server refuses the HOD team, whose
  // name the Shz Saab dashboard looks up.
  renameTeam(id, name) { return this.fetch(`/api/teams/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }); },
  deleteTeam(id) { return this.fetch(`/api/teams/${id}`, { method: "DELETE" }); },
  grantAuthority(teamId, userId) { return this.fetch(`/api/teams/${teamId}/authority/${userId}`, { method: "PUT" }); },
  revokeAuthority(teamId, userId) { return this.fetch(`/api/teams/${teamId}/authority/${userId}`, { method: "DELETE" }); },

  // -------- users --------
  listUsers() { return this.fetch("/api/users").then(r => r.users); },
  listDuplicateUsers() { return this.fetch("/api/users/duplicates").then(r => r.pairs); },
  oneAccessUsers() { return this.fetch("/api/users/oneaccess").then(r => r.users); },
  setUserItsId(id, its) { return this.fetch(`/api/users/${id}/its-id`, { method: "PUT", body: JSON.stringify({ its }) }); }, // -> { ok, its, collision }
  setUserEmail(id, email) { return this.fetch(`/api/users/${id}/email`, { method: "PUT", body: JSON.stringify({ email }) }); },
  setUserRole(id, role) { return this.fetch(`/api/users/${id}/role`, { method: "PUT", body: JSON.stringify({ role }) }); },
  mergeCandidates() { return this.fetch("/api/users/merge-candidates").then(r => r.candidates); },
  mergeUsers(survivorId, loserId) { return this.fetch("/api/users/merge", { method: "POST", body: JSON.stringify({ survivorId, loserId }) }); },
  reactivateUser(id) { return this.fetch(`/api/users/${id}/reactivate`, { method: "PUT" }); },
  createUser(data) { return this.fetch("/api/users", { method: "POST", body: JSON.stringify(data) }); },
  bulkCreateUsers(rows) { return this.fetch("/api/users/bulk", { method: "POST", body: JSON.stringify({ rows }) }); },
  deleteUser(id) { return this.fetch(`/api/users/${id}`, { method: "DELETE" }); },
  setUserTeam(userId, teamId) {
    return this.fetch(`/api/users/${userId}/team`, { method: "PUT", body: JSON.stringify({ teamId: teamId || null }) });
  },
  inviteUser(userId) {
    return this.fetch(`/api/users/${userId}/invite`, { method: "POST" });
  },
  bulkInvite(ids) {
    return this.fetch("/api/users/bulk-invite", { method: "POST", body: JSON.stringify({ ids }) });
  },
  resetUserPassword(userId, password) {
    // Pass a password string to set explicitly; omit/empty to auto-generate.
    const body = password ? { password } : {};
    return this.fetch(`/api/users/${userId}/reset-password`, {
      method: "POST",
      body: JSON.stringify(body)
    });
  },

  // -------- live updates (SSE) --------
  // EventSource cannot send headers, so the stream is opened with a
  // short-lived ticket fetched over the normal authenticated channel.
  eventsTicket() { return this.fetch("/api/events/ticket", { method: "POST" }); },

  // -------- high-contrast (inverted) display --------
  setMyDarkMode(on, variant = null) {
    return this.fetch("/api/users/me/dark-mode", { method: "PUT", body: JSON.stringify({ on, ...(variant ? { variant } : {}) }) });
  },
  setDarkModeAccess(userId, allowed) {
    return this.fetch(`/api/users/${userId}/dark-mode-access`, { method: "PUT", body: JSON.stringify({ allowed }) });
  },

  // -------- my signatures (multiple, tagged) --------
  mySignatures() { return this.fetch("/api/users/me/signatures").then(r => r.signatures); },
  addMySignature({ dataUrl, label }) {
    return this.fetch("/api/users/me/signatures", { method: "POST", body: JSON.stringify({ dataUrl, label }) }).then(r => r.signature);
  },
  setDefaultSignature(id) {
    return this.fetch(`/api/users/me/signatures/${id}`, { method: "PUT", body: JSON.stringify({ makeDefault: true }) }).then(r => r.signature);
  },
  renameMySignature(id, label) {
    return this.fetch(`/api/users/me/signatures/${id}`, { method: "PUT", body: JSON.stringify({ label }) }).then(r => r.signature);
  },
  deleteMySignature(id) { return this.fetch(`/api/users/me/signatures/${id}`, { method: "DELETE" }); },
  // One-time background clean of a signature saved before the cutout existed.
  // Pass { dataUrl } with the cleaned image, or { skip: true } when it was
  // inspected and left alone — either way it is not looked at again.
  markSignatureBackground(id, body) {
    return this.fetch(`/api/users/me/signatures/${id}/background`,
      { method: "POST", body: JSON.stringify(body || {}) }).then(r => r.signature);
  },
  restoreSignatureOriginal(id) {
    return this.fetch(`/api/users/me/signatures/${id}/background/revert`,
      { method: "POST", body: "{}" }).then(r => r.signature);
  },
  async mySignatureBlob(id) {
    try {
      const res = await this.fetch(`/api/users/me/signatures/${id}/image`, { raw: true });
      return URL.createObjectURL(await res.blob());
    } catch { return null; }
  },

  setMySignature(dataUrl) {
    return this.fetch("/api/users/me/signature", {
      method: "PUT", body: JSON.stringify({ dataUrl })
    });
  },
  setUserSignature(userId, file) {
    const fd = new FormData(); fd.append("signature", file);
    return this.fetch(`/api/users/${userId}/signature`, { method: "PUT", body: fd });
  },
  bulkUploadSignatures(files) {
    const fd = new FormData();
    for (const f of files) fd.append("signatures", f, f.name);
    return this.fetch("/api/users/signatures/bulk", { method: "POST", body: fd });
  },

  // -------- requests --------
  listRequests() { return this.fetch("/api/requests").then(r => r.requests); },
  createRequest({ file, targetTeamId, marker, workflow, direct, signers, selfMarks, signerDateFields, instantApproval, note, requestType, rotation, confidential, deferNotify }) {
    const fd = new FormData();
    fd.append("file", file, file.name);
    if (rotation) fd.append("rotation", String(rotation));
    if (workflow) fd.append("workflow", JSON.stringify(workflow));
    if (direct) fd.append("direct", "true");
    if (signers) fd.append("signers", JSON.stringify(signers));
    if (selfMarks) fd.append("selfMarks", JSON.stringify(selfMarks));
    if (signerDateFields) fd.append("signerDateFields", JSON.stringify(signerDateFields));
    if (targetTeamId) fd.append("targetTeamId", targetTeamId);
    if (marker) fd.append("marker", JSON.stringify(marker));
    if (instantApproval) fd.append("instantApproval", "true");
    if (note) fd.append("note", note);
    if (requestType) fd.append("requestType", requestType);
    if (confidential) fd.append("confidential", "true");
    if (deferNotify) fd.append("deferNotify", "true");
    return this.fetch("/api/requests", { method: "POST", body: fd });
  },
  // ---------- supporting documents that nobody signs (HQHB only) ----------
  // A batch where only one document needs a signature sends the rest as these:
  // they ride along on the signed document's request and the approver reads them
  // to decide. The routes are absent (404) on any other organisation's box.
  // sortOrder is the position the requestor arranged, relative to the document
  // being signed: negative renders before it, positive after.
  // opts.needsSignature + opts.boxes: a supporting PDF the approver signs with
  // the same approval (added while a request is returned for changes).
  addAttachment(requestId, file, sortOrder = 1, opts = {}) {
    const fd = new FormData();
    fd.append("file", file, file.name);
    fd.append("sortOrder", String(sortOrder));
    if (opts.needsSignature) {
      fd.append("needsSignature", "true");
      fd.append("boxes", JSON.stringify(opts.boxes || []));
    }
    return this.fetch(`/api/requests/${requestId}/attachments`, { method: "POST", body: fd });
  },
  attachments(requestId) {
    return this.fetch(`/api/requests/${requestId}/attachments`).then(r => r.attachments || []);
  },
  removeAttachment(requestId, attachmentId) {
    return this.fetch(`/api/requests/${requestId}/attachments/${attachmentId}`, { method: "DELETE" });
  },
  // An object URL, not a plain href: the route needs the bearer token, which a
  // bare <a href> would not carry.
  // signed: the copy stamped by the approval, once there is one.
  async attachmentBlob(requestId, attachmentId, signed = false) {
    const res = await this.fetch(`/api/requests/${requestId}/attachments/${attachmentId}/file${signed ? "?signed=1" : ""}`, { raw: true });
    return URL.createObjectURL(await res.blob());
  },
  // ---------- What's new: which feature videos this user has been shown ----------
  whatsNew() { return this.fetch("/api/whats-new"); },                       // { seen: [id], joinedAt }
  markFeatureSeen(id) { return this.fetch("/api/whats-new/seen", { method: "POST", body: JSON.stringify({ id }) }); },
  // My 2026: the signed-in person's own year (HQHB) — { available, show, id, … }
  myYear() { return this.fetch("/api/my-year"); },
  myPraise() { return this.fetch("/api/my-year/praise"); },
  // ---------- "Recommend changes" (HQHB only) ----------
  // The approver whose turn it is sends the request back with what to change.
  recommendChanges(id, recommendation) {
    return this.fetch(`/api/requests/${id}/recommend`, { method: "POST", body: JSON.stringify({ recommendation }) });
  },
  // The requestor sends it back to the same approver: a reply, and optionally a
  // revised main document (only while nobody has signed) with the approver's
  // boxes placed on it.
  resubmitRequest(id, { reply, file, boxes } = {}) {
    const fd = new FormData();
    if (reply) fd.append("reply", reply);
    if (file) fd.append("file", file, file.name);
    if (file && boxes?.length) fd.append("boxes", JSON.stringify(boxes));
    return this.fetch(`/api/requests/${id}/resubmit`, { method: "POST", body: fd });
  },
  // After a deferred batch: one summary email per signer, every document named.
  notifyBatch(ids) {
    return this.fetch("/api/requests/notify-batch", { method: "POST", body: JSON.stringify({ ids }) });
  },
  searchUsers(q) { return this.fetch(`/api/users/search?q=${encodeURIComponent(q)}`).then(r => r.users); },

  // -------- personal folders --------
  folders() { return this.fetch("/api/folders"); },                                   // { folders, placements }
  createFolder(name) { return this.fetch("/api/folders", { method: "POST", body: JSON.stringify({ name }) }).then(r => r.folder); },
  renameFolder(id, name) { return this.fetch(`/api/folders/${id}`, { method: "PUT", body: JSON.stringify({ name }) }).then(r => r.folder); },
  deleteFolder(id) { return this.fetch(`/api/folders/${id}`, { method: "DELETE" }); },
  // folderId null = back to the main list
  fileRequest(requestId, folderId) {
    return this.fetch(`/api/folders/items/${requestId}`, { method: "PUT", body: JSON.stringify({ folderId }) });
  },
  // several at once; the server moves all of them or none
  fileRequests(requestIds, folderId) {
    return this.fetch("/api/folders/items", { method: "PUT", body: JSON.stringify({ requestIds, folderId }) });
  },

  // -------- executive-assistant document flow (HQHB only) --------
  eaExecutives() { return this.fetch("/api/ea-flow/executives").then(r => r.executives); },
  eaBoards() { return this.fetch("/api/ea-flow/boards").then(r => r.boards); },
  eaCreateBoard(name) { return this.fetch("/api/ea-flow/boards", { method: "POST", body: JSON.stringify({ name }) }).then(r => r.board); },
  eaRenameBoard(id, name) { return this.fetch(`/api/ea-flow/boards/${id}`, { method: "PUT", body: JSON.stringify({ name }) }).then(r => r.board); },
  eaDeleteBoard(id) { return this.fetch(`/api/ea-flow/boards/${id}`, { method: "DELETE" }); },
  eaAddStage(boardId, body) { return this.fetch(`/api/ea-flow/boards/${boardId}/stages`, { method: "POST", body: JSON.stringify(body) }).then(r => r.stage); },
  eaUpdateStage(id, body) { return this.fetch(`/api/ea-flow/stages/${id}`, { method: "PUT", body: JSON.stringify(body) }).then(r => r.stage); },
  eaDeleteStage(id) { return this.fetch(`/api/ea-flow/stages/${id}`, { method: "DELETE" }); },
  eaOrderStages(boardId, stageIds) { return this.fetch(`/api/ea-flow/boards/${boardId}/stages/order`, { method: "PUT", body: JSON.stringify({ stageIds }) }).then(r => r.stages); },
  eaDocuments(boardId) { return this.fetch(`/api/ea-flow/boards/${boardId}/documents`).then(r => r.documents); },
  // stageId files the document straight into a stage other than the first;
  // boxes are required when that stage asks for a signature, exactly as they
  // are when moving a card into one.
  // route / plannedBoxes: the guided "Add a paper" sends what each step does
  // for THIS paper and where everyone signs along with the file, so it is all
  // settled before anybody is asked.
  eaAddDocument(boardId, { file, title, note, stageId, boxes, route, plannedBoxes }) {
    const fd = new FormData();
    fd.append("file", file, file.name);
    if (title) fd.append("title", title);
    if (note) fd.append("note", note);
    if (stageId) fd.append("stageId", stageId);
    if (boxes?.length) fd.append("boxes", JSON.stringify(boxes));
    if (route?.length) fd.append("route", JSON.stringify(route));
    if (plannedBoxes && Object.keys(plannedBoxes).length) fd.append("plannedBoxes", JSON.stringify(plannedBoxes));
    return this.fetch(`/api/ea-flow/boards/${boardId}/documents`, { method: "POST", body: fd }).then(r => r.document);
  },
  // The card's current bytes (the signed copy once signed), as a blob URL.
  async eaDocumentFileUrl(id) {
    const res = await this.fetch(`/api/ea-flow/documents/${id}/file`, { raw: true });
    return URL.createObjectURL(await res.blob());
  },
  eaUpdateDocument(id, body) { return this.fetch(`/api/ea-flow/documents/${id}`, { method: "PUT", body: JSON.stringify(body) }).then(r => r.document); },
  eaDeleteDocument(id) { return this.fetch(`/api/ea-flow/documents/${id}`, { method: "DELETE" }); },
  // boxes are required when the destination is a signature stage
  eaMove(id, { toStageId, boxes }) { return this.fetch(`/api/ea-flow/documents/${id}/move`, { method: "POST", body: JSON.stringify({ toStageId, boxes }) }).then(r => r.document); },
  // Files for Senior Executive Management: what employees sent to my executives.
  eaInbox() { return this.fetch("/api/ea-flow/inbox"); }, // { executives, items }
  eaInboxToBoard(requestId, { boardId, stageId }) {
    return this.fetch(`/api/ea-flow/inbox/${requestId}/board`, { method: "POST", body: JSON.stringify({ boardId, stageId }) }).then(r => r.document);
  },
  // Ask the signatory of the stage the card is already in.
  eaSend(id, { boxes } = {}) { return this.fetch(`/api/ea-flow/documents/${id}/send`, { method: "POST", body: JSON.stringify({ boxes }) }).then(r => r.document); },
  // Nudges only the people on this card's CC stage who have not opened it.
  eaRemindCc(id) { return this.fetch(`/api/ea-flow/documents/${id}/cc-remind`, { method: "POST", body: "{}" }); },
  // Share ONE document with people to read, without changing the board.
  eaSendForReview(id, userIds) { return this.fetch(`/api/ea-flow/documents/${id}/review`, { method: "POST", body: JSON.stringify({ userIds }) }); },
  // Replaces the whole signature layout: { stageId: [box, …] }.
  eaPlanBoxes(id, boxesByStage) { return this.fetch(`/api/ea-flow/documents/${id}/planned-boxes`, { method: "PUT", body: JSON.stringify({ boxesByStage }) }); },
  // A route for each document: what each stage does for THIS paper, and who.
  eaRoute(id) { return this.fetch(`/api/ea-flow/documents/${id}/route`).then(r => r.route); },
  eaSetRoute(id, stages) { return this.fetch(`/api/ea-flow/documents/${id}/route`, { method: "PUT", body: JSON.stringify({ stages }) }).then(r => r.document); },
  eaResetRoute(id) { return this.fetch(`/api/ea-flow/documents/${id}/route`, { method: "DELETE" }).then(r => r.document); },
  // Stamps the stage the card is on as approved. Answers with the stage that
  // comes next, so the board can offer to move it on.
  eaApprove(id) { return this.fetch(`/api/ea-flow/documents/${id}/approve`, { method: "POST", body: "{}" }); },
  eaUnapprove(id) { return this.fetch(`/api/ea-flow/documents/${id}/approve`, { method: "DELETE" }).then(r => r.document); },
  eaDashboard(boardId) { return this.fetch(`/api/ea-flow/boards/${boardId}/dashboard`); },

  // -------- documents shared with ME for information (a CC stage) --------
  // A separate API from ea-flow: the reader is an executive or approver, never
  // the assistant whose board it came from.
  ccForMe() { return this.fetch("/api/ea-cc").then(r => r.documents); },
  // The Executive's Document flow tab: the asks above PLUS the signatures the
  // flow requested of them, so everything sent through it is in one place.
  docFlowForMe() { return this.fetch("/api/ea-cc").then(r => ({ notices: r.documents || [], signatures: r.signatures || [] })); },
  async ccFileUrl(id) {
    const res = await this.fetch(`/api/ea-cc/${id}/file`, { raw: true });
    return URL.createObjectURL(await res.blob());
  },
  ccMarkSeen(id) { return this.fetch(`/api/ea-cc/${id}/seen`, { method: "POST", body: "{}" }); },
  // The answer to a review or a held approval. The card is waiting on it.
  ccSignOff(id) { return this.fetch(`/api/ea-cc/${id}/signoff`, { method: "POST", body: "{}" }); },

  // -------- documents a connected system (HRMS, FACTS…) sent ME to sign --------
  // No system in the address: each document says which system it is from. A box
  // with no connected systems answers an empty list; a failure reads as "none".
  hrmsMine() { return this.fetch("/api/connected/mine"); },
  hrmsHandoff(code) { return this.fetch("/api/connected/handoff", { method: "POST", body: JSON.stringify({ code }) }); },
  hrmsReturn(requestId) { return this.fetch(`/api/connected/return/${encodeURIComponent(requestId)}`); },
  // Issues submitted on the reops form and handed to us — admin only.
  // Report a problem or suggest an improvement from inside the app.
  reportIssue({ message, category, page, files }) {
    // Multipart only when something is attached, so the plain case stays a
    // plain JSON post.
    if (!files || !files.length) {
      return this.fetch("/api/issues", { method: "POST", body: JSON.stringify({ message, category, page }) });
    }
    const fd = new FormData();
    fd.append("message", message);
    if (category) fd.append("category", category);
    if (page) fd.append("page", page);
    for (const f of files) fd.append("files", f, f.name);
    return this.fetch("/api/issues", { method: "POST", body: fd });
  },
  issueReports() { return this.fetch("/api/issues"); },
  // instant: true finalises immediately; false/omitted keeps the 1-hour
  // rejection window. The approver chooses at approval time.
  // addDate (HQHB): when the requestor placed no date field, stamp today's date
  // in a smaller box under the signature.
  approveRequest(id, instant, signatureId = null, addDate = false) {
    return this.fetch(`/api/requests/${id}/approve`, {
      method: "POST",
      body: JSON.stringify({ instant: !!instant, ...(signatureId ? { signatureId } : {}), ...(addDate ? { addDate: true } : {}) }),
    });
  },
  batchApproveRequests(ids, instant) {
    return this.fetch("/api/requests/batch-approve", { method: "POST", body: JSON.stringify({ ids, instant: !!instant }) });
  },
  // voice: optional Blob with the approver's recorded note — sent as multipart.
  rejectRequest(id, reason, voice) {
    if (voice) {
      const fd = new FormData();
      fd.append("reason", reason || "");
      fd.append("voice", voice, "voice-note");
      return this.fetch(`/api/requests/${id}/reject`, { method: "POST", body: fd });
    }
    return this.fetch(`/api/requests/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  async getRejectVoiceBlob(id) {
    const res = await this.fetch(`/api/requests/${id}/reject-voice`, { raw: true });
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
  withdrawRequest(id) { return this.fetch(`/api/requests/${id}/withdraw`, { method: "POST" }); },
  // Requestor withdraws their OWN still-pending request.
  cancelRequest(id) { return this.fetch(`/api/requests/${id}/cancel`, { method: "POST" }); },
  remindRequest(id) { return this.fetch(`/api/requests/${id}/reminder`, { method: "POST" }); },
  forceFinalizeRequest(id) { return this.fetch(`/api/requests/${id}/force-finalize`, { method: "POST" }); },

  // -------- sign your own document (stateless — returns the signed PDF) --------
  async selfSignDocument({ file, marks, rotation }) {
    const fd = new FormData();
    fd.append("file", file, file.name);
    fd.append("marks", JSON.stringify(marks));
    if (rotation) fd.append("rotation", String(rotation));
    const res = await this.fetch("/api/requests/self-sign", { method: "POST", body: fd, raw: true });
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },

  // -------- saved workflow templates (My Workflows) --------
  listWorkflowTemplates() { return this.fetch("/api/workflow-templates").then(r => r.templates); },
  createWorkflowTemplate({ name, steps }) {
    return this.fetch("/api/workflow-templates", { method: "POST", body: JSON.stringify({ name, steps }) });
  },
  updateWorkflowTemplate(id, { name, steps }) {
    return this.fetch(`/api/workflow-templates/${id}`, { method: "PUT", body: JSON.stringify({ name, steps }) });
  },
  deleteWorkflowTemplate(id) { return this.fetch(`/api/workflow-templates/${id}`, { method: "DELETE" }); },

  // -------- in-app notifications + email toggle --------
  listNotifications() { return this.fetch("/api/notifications"); }, // { unread, notifications }
  markNotificationsRead(ids) {
    return this.fetch("/api/notifications/read", { method: "POST", body: JSON.stringify(ids && ids.length ? { ids } : {}) });
  },
  setEmailNotifications(enabled) {
    return this.fetch("/api/auth/me/email-notifications", { method: "PUT", body: JSON.stringify({ enabled }) });
  },

  // -------- admin / reports --------
  listEmails() { return this.fetch("/api/emails").then(r => r.emails); },
  downloadReportCsv() {
    // Returns a blob URL for download
    return this.fetch("/api/reports/csv", { raw: true }).then(async res => {
      const blob = await res.blob();
      return URL.createObjectURL(blob);
    });
  },

  /* DISABLED: expense feature commented out
  // -------- expenses --------
  // POST is public (login page) — fetch wrapper omits the auth header when no token is set.
  submitExpense({ amount, paidBy, date, repaymentDone, description }) {
    return this.fetch("/api/expenses", {
      method: "POST",
      body: JSON.stringify({ amount, paidBy, date, repaymentDone, description })
    });
  },
  listExpenses() { return this.fetch("/api/expenses"); }, // returns { expenses, summary }
  setExpenseRepayment(id, done) {
    return this.fetch(`/api/expenses/${id}/repayment`, {
      method: "PATCH",
      body: JSON.stringify({ done })
    });
  },
  */

  // -------- authenticated file blobs --------
  // download: a copy taken away; whole: printing it. For a signed PDF both give
  // the signed document WITH its supporting documents, as one PDF.
  async getRequestFileBlob(id, kind = "file", { download = false, whole = false } = {}) {
    const q = download ? "?download=1" : whole ? "?package=1" : "";
    const res = await this.fetch(`/api/requests/${id}/${kind}${q}`, { raw: true });
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },

  // -------- "Send for Shz Saab Approval" (WAQF HOD tracking board) --------
  // Forward one of my own fully-signed documents to the HOD, optional comment.
  forwardForShz(requestId, comment) {
    return this.fetch("/api/shz/forward", { method: "POST", body: JSON.stringify({ requestId, comment: comment || "" }) }).then(r => r.forward);
  },
  // HOD dashboard: everything sent for Shz Saab approval.
  shzForwards() { return this.fetch("/api/shz/forwards").then(r => r.forwards); },
  // Which of my documents have already been sent (requestId -> forwardedAt ms).
  shzSent() { return this.fetch("/api/shz/sent").then(r => r.sent).catch(() => ({})); },
  // { sent: {requestId: at}, manzuri: {requestId: {receivedAt, note, fileName, uploadedAt}} }
  shzSentAll() { return this.fetch("/api/shz/sent").then(r => ({ sent: r.sent || {}, manzuri: r.manzuri || {} })).catch(() => ({ sent: {}, manzuri: {} })); },
  // The Manzuri (Shz Saab's approval) is back: mark it received, optionally
  // with the uploaded copy and a note. A later call can add/replace the file.
  recordManzuri(requestId, { file, note } = {}) {
    const fd = new FormData();
    fd.append("received", "true");
    if (file) fd.append("file", file, file.name);
    if (note) fd.append("note", note);
    return this.fetch(`/api/shz/manzuri/${requestId}`, { method: "POST", body: fd }).then(r => r.manzuri);
  },
  async manzuriBlob(requestId) {
    const res = await this.fetch(`/api/shz/manzuri/${requestId}/file`, { raw: true });
    return URL.createObjectURL(await res.blob());
  },

  // -------- confidential documents --------
  // Email a fresh unlock code, then exchange it for a 60-second viewing window.
  async requestUnlockCode(id) {
    return this.fetch(`/api/requests/${id}/unlock`, { method: "POST" });
  },
  async verifyUnlockCode(id, code) {
    return this.fetch(`/api/requests/${id}/unlock/verify`, {
      method: "POST", body: JSON.stringify({ code }),
    });
  },
  async getSignatureBlob(userId) {
    try {
      const res = await this.fetch(`/api/users/${userId}/signature`, { raw: true });
      const blob = await res.blob();
      return URL.createObjectURL(blob);
    } catch { return null; }
  }
};

api.init();
