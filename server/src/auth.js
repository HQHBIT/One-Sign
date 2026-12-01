import jwt from "jsonwebtoken";
import { queryOne, hydrateUser } from "./db.js";
import { SCOPE, SCOPED_TTL, scopeAllows, EMPTY_FOR_SCOPED } from "./hrmsHandoff.js";

const SECRET = process.env.JWT_SECRET || "dev-secret-change-me";

export function signToken(userId) {
  return jwt.sign({ sub: userId }, SECRET, { expiresIn: "30d" });
}

// A sign-in limited to one request, given for an HRMS hand-off (hrmsHandoff.js).
export function signScopedToken(userId, requestId) {
  return jwt.sign({ sub: userId, scope: SCOPE, rid: requestId }, SECRET, { expiresIn: SCOPED_TTL });
}

// A limited sign-in reaches only its own request's screens. Returns true when
// this function has answered the request itself (refused, or answered empty).
function limitToScope(req, res, payload) {
  const path = String(req.originalUrl || "").split("?")[0].replace(/\/+$/, "");
  if (req.method === "GET" && EMPTY_FOR_SCOPED.has(path)) { res.json(EMPTY_FOR_SCOPED.get(path)); return true; }
  if (!scopeAllows(req.method, path, payload.rid)) {
    res.status(403).json({ error: "Not available while signing a document from HRMS", code: "HRMS_SCOPED" });
    return true;
  }
  req.scopedRequestId = payload.rid;
  if (req.method === "GET" && path === "/api/requests") {
    // The request list holds that one request only.
    const send = res.json.bind(res);
    const only = (list) => list.filter((r) => r && r.id === payload.rid);
    res.json = (body) => send(Array.isArray(body) ? only(body) : Array.isArray(body?.requests) ? { ...body, requests: only(body.requests) } : body);
  }
  return false;
}

export async function authRequired(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Missing token" });
  try {
    const payload = jwt.verify(token, SECRET);
    if (payload.scope && payload.scope !== SCOPE) return res.status(401).json({ error: "Invalid token" });
    if (payload.scope === SCOPE && limitToScope(req, res, payload)) return;
    const row = await queryOne("SELECT * FROM users WHERE id = ?", [payload.sub]);
    if (!row) return res.status(401).json({ error: "User not found" });
    req.user = await hydrateUser(row);
    req.userRow = row;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid token" });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    next();
  };
}

// A "signer" is anyone in the approve/sign flow. An Executive is a senior
// Approver, so it shares every code path that today checks for 'approver'.
// Use this instead of a bare role === "approver" comparison.
export const SIGNER_ROLES = ["approver", "executive"];
export const isSigner = (role) => SIGNER_ROLES.includes(role);

// Single-purpose signed tokens for links in emails (e.g. approve-from-email).
// Scoped by `purpose` so a token minted for one action can never be replayed
// against another endpoint, and short-lived relative to session tokens.
export function signActionToken(purpose, payload, ttl = "7d") {
  return jwt.sign({ purpose, ...payload }, SECRET, { expiresIn: ttl });
}
export function verifyActionToken(purpose, token) {
  const claims = jwt.verify(token, SECRET);
  if (claims.purpose !== purpose) throw new Error("Wrong token purpose");
  return claims;
}
