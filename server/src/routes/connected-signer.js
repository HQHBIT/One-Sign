// ============================================================
//   /api/connected — the SIGNER's side of every connected system.
//   ------------------------------------------------------------
//   routes/hrms-connect.js is what a system's own server calls, under its own
//   address (/api/connect/hrms, /api/connect/facts) and with its own key.
//   These three are what the SignFlow app itself asks on behalf of the person
//   signing — and a person does not belong to a system: the same approver may
//   have documents from HRMS and from FACTS. So there is no system in the
//   address; the document says which system it is, and a system that is
//   switched off in Admin → Integrations simply stops appearing.
//
//     GET  /mine               my documents from every switched-on system
//     GET  /return/:requestId  where to send me back to, and the system's name
//     POST /handoff            spend a one-time pass: a sign-in for that one document
//
//   Nothing here needs a system's key, and nothing here signs anything.
// ============================================================
import { Router } from "express";
import { authRequired, signScopedToken } from "../auth.js";
import { redeemPass } from "../hrmsHandoff.js";
import { documentsFor, returnFor, systemOfRequest } from "../hrmsConnect.js";
import { recordCall } from "../connectLog.js";

const router = Router();

router.get("/mine", authRequired, async (req, res, next) => {
  try { res.json(await documentsFor(req.user.id)); } catch (e) { next(e); }
});

router.get("/return/:requestId", authRequired, async (req, res, next) => {
  try {
    const back = await returnFor(req.params.requestId, req.user.id);
    if (!back) return res.status(404).json({ error: "not_found" });
    res.json(back);
  } catch (e) { next(e); }
});

// No sign-in: the pass IS the credential. It works once, within two minutes,
// and only while the document's system is switched on. A good pass is written
// to that system's activity log; a bad one is not (anybody can post rubbish
// here, and rubbish must not be able to fill a log).
router.post("/handoff", async (req, res, next) => {
  const started = Date.now();
  try {
    const spent = await redeemPass(req.body?.code);
    const system = spent ? await systemOfRequest(spent.requestId) : null;
    if (!system) {
      return res.status(401).json({ error: "pass_invalid", message: "This signing link has expired — open it again from where you started." });
    }
    res.json({ token: signScopedToken(spent.userId, spent.requestId), requestId: spent.requestId, system: { slug: system.slug, name: system.name } });
    recordCall({ slug: system.slug, callName: "POST /handoff", status: 200, requestId: spent.requestId, tookMs: Date.now() - started, ip: req.ip });
  } catch (e) { next(e); }
});

export default router;
