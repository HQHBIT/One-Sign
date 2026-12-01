// ============================================================
//   THE INTEGRATION GUIDE — what a connected system's owner is handed.
//   ------------------------------------------------------------
//   Built from the system's own row, so every address in it is the real one.
//   Data, not markup: Admin → Integrations renders it and prints it.
//
//   The key is NEVER in here. The guide says "the key you were given"; the
//   Super Admin hands the key over separately, from the Connection section.
//
//   The contract described is the one in routes/hrms-connect.js. Change a
//   field or an error word there and it must change here too — the test in
//   connected-systems.test.mjs checks every error word is listed.
// ============================================================
import { parseOrigins } from "./connectedSystems.js";

export const KEY_WORDS = "<the key you were given>";

// Every error word the connect router can answer with.
export const ERROR_WORDS = [
  ["unauthorized", "401", "The key is missing or wrong.", "Send the key exactly as given, as: Authorization: Bearer <key>. If a new key was issued, switch to it."],
  ["missing_file", "400", "No file came with the document.", "Attach the PDF in the field named file."],
  ["not_pdf", "400", "The file is not a PDF.", "Send a real PDF (not an image or a Word file renamed)."],
  ["file_too_large", "413", "The PDF is larger than SignFlow accepts (30 MB).", "Send a smaller PDF."],
  ["bad_signer_its", "400", "signerIts was empty.", "Send the ITS number of the person who must sign."],
  ["bad_reference", "400", "reference was empty.", "Send your own reference for the document (any text, up to 191 characters)."],
  ["bad_lines", "400", "lines is missing or a box in it is unusable.", "Send 1 to 20 boxes, each with page, x, y, w, h, all inside the page. See “Where the signature goes”."],
  ["bad_return_url", "400", "returnUrl (or your document's page address) is not on an address SignFlow has on file for you.", "Use a page on your registered address, or ask the SignFlow administrator to add the new address."],
  ["unknown_signer", "409", "Nobody active in SignFlow has that ITS number.", "Check the number. The person needs an active SignFlow account carrying that ITS number."],
  ["rejected_document", "400–422", "SignFlow could not accept the document (the message says why).", "Read the message; usually the PDF is damaged or protected."],
  ["not_found", "404", "No document of yours has that id.", "Use the id SignFlow returned when you sent the document."],
  ["not_signed", "409", "The document is not signed yet.", "Not a fault. Ask again later, or wait for the person to return to your page."],
  ["not_pending", "409", "The document is no longer waiting (already signed, declined or withdrawn).", "Not a fault. The answer carries its current status."],
  ["pass_invalid", "401", "The one-time signing link was already used or is older than two minutes.", "Ask for a new pass and open the new link."],
];

// The notes SignFlow posts to the page that shows it in a panel (client:
// lib/hrmsReturn.js sends them). HRMS's page listens for its own two names.
export function panelNotes(slug) {
  return slug === "hrms"
    ? { done: "hrms-sign-done", closed: "hrms-sign-closed" }
    : { done: "signflow-sign-done", closed: "signflow-sign-closed" };
}

export function guideFor(system, publicUrl) {
  const site = String(publicUrl || "").replace(/\/+$/, "");
  const baseUrl = `${site}/api/connect/${system.slug}`;
  const name = system.name;
  const returns = parseOrigins(system.return_origins).origins;
  const yours = returns[0] || "https://your-system.example.org";
  const auth = `Authorization: Bearer ${KEY_WORDS}`;
  // HRMS was built against these two names; every other system gets the plain ones.
  const isHrms = system.slug === "hrms";
  const urlField = isHrms ? "hrmsUrl" : "systemUrl";
  const notes = panelNotes(system.slug);

  const sections = [
    {
      id: "how", title: "1. How it works",
      body: [
        { p: `${name} sends a PDF to SignFlow for one named person to sign. That person signs it in SignFlow, with their own SignFlow signature. ${name} then collects the signed PDF. SignFlow is the signing centre; ${name} stays the place the work is done.` },
        { steps: [
          `${name}'s server sends the PDF, the signer's ITS number and where the signature goes.`,
          "SignFlow files it for that person and answers with an id and a signing link.",
          `The person opens the signing link from ${name} (or finds the document in their own SignFlow list) and signs or declines.`,
          `SignFlow sends the person back to the page ${name} asked for.`,
          `${name}'s server asks SignFlow where the document stands, and collects the signed PDF.`,
        ] },
        { p: "SignFlow never calls your system. Every call is made by your server to SignFlow." },
      ],
    },
    {
      id: "before", title: "2. Before you start",
      body: [
        { table: { head: ["What", "Value"], rows: [
          ["SignFlow address for your calls", baseUrl],
          ["Your key", "Handed to you separately by the SignFlow administrator. Treat it like a password."],
          ["Your address(es) on file", returns.length ? returns.join(", ") : "None yet — give the SignFlow administrator the web address of your system."],
        ] } },
        { p: "SignFlow only sends people back to, and only lets itself be shown inside, pages on the address(es) on file. A new environment (test, staging) needs its address added first." },
      ],
    },
    {
      id: "auth", title: "3. Signing every call",
      body: [
        { p: "Every call from your server carries the key in this header:" },
        { code: auth },
        { list: [
          "Keep the key on your server only. Never put it in a web page, a mobile app or a browser request.",
          "Use HTTPS only.",
          "If a new key is issued, the old one keeps working for 24 hours so you can switch without a gap.",
        ] },
      ],
    },
    {
      id: "calls", title: "4. The calls",
      body: [
        { h: "4.1 Send a document" },
        { code: `POST ${baseUrl}/documents\n${auth}\nContent-Type: multipart/form-data` },
        { table: { head: ["Field", "Required", "Meaning"], rows: [
          ["file", "yes", "The PDF (up to 30 MB)."],
          ["signerIts", "yes", "ITS number of the person who must sign."],
          ["reference", "yes", "Your own reference for this document. Sending the same reference again while it is still waiting returns the same document instead of making a second one."],
          ["title", "no", "What the signer sees as the document's name."],
          ["committee", "no", "Shown to the signer as a note."],
          ["stage", "no", "Shown to the signer as a note."],
          ["lines", "yes", "Where the signature goes: a JSON list of boxes. See section 5."],
          ["returnUrl", "yes", "The page on your system to send the person back to after they sign or decline."],
          [urlField, "no", "A page on your system for this document, shown as a link in the signer's SignFlow list."],
        ] } },
        { code: `curl -X POST "${baseUrl}/documents" \\\n  -H "${auth}" \\\n  -F "file=@approval.pdf;type=application/pdf" \\\n  -F "signerIts=30443308" \\\n  -F "reference=committee:42:stage:3" \\\n  -F "title=Approval file — Finance committee" \\\n  -F 'lines=[{"page":2,"x":10,"y":80,"w":25,"h":6}]' \\\n  -F "returnUrl=${yours}/approvals/42"` },
        { p: "Answer — 201 when filed, 200 when the same reference was already waiting:" },
        { code: `{ "id": "req_…", "status": "pending", "signUrl": "${site}/?request=req_…&from=${system.slug}" }` },
        { p: "Keep the id. Open signUrl in the person's browser when they click Approve on your side." },

        { h: "4.2 Where it stands" },
        { code: `GET ${baseUrl}/documents/{id}\n${auth}` },
        { code: `{ "id": "req_…", "reference": "committee:42:stage:3", "status": "signed",\n  "signedAt": 1764580000000, "signerName": "…", "signNo": "SF-2026-000123-AB", "rejectReason": null }` },

        { h: "4.3 The signature that was used" },
        { code: `GET ${baseUrl}/documents/{id}/signature\n${auth}` },
        { p: "Answers the signature image (PNG) once the document is signed; 409 not_signed before that." },

        { h: "4.4 The signed PDF" },
        { code: `GET ${baseUrl}/documents/{id}/signed\n${auth}` },
        { p: "Answers the signed PDF (application/pdf) once signed; 409 not_signed before that. Store your own copy; SignFlow keeps one too." },

        { h: "4.5 Withdraw a document" },
        { code: `POST ${baseUrl}/documents/{id}/cancel\n${auth}` },
        { p: "Only while it is still waiting. Otherwise 409 not_pending, with the current status." },

        { h: "4.6 Let the person sign without signing in again" },
        { code: `POST ${baseUrl}/documents/{id}/handoff\n${auth}` },
        { code: `{ "expiresIn": 120, "signUrl": "${site}/?request=req_…&from=${system.slug}&handoff=…" }` },
        { list: [
          "Ask for the pass at the moment the person clicks, and open that signUrl straight away.",
          "The pass works once, within two minutes.",
          "It signs the person in for that one document only, for thirty minutes. Nothing else in their SignFlow is reachable through it.",
          "Only ask for a pass for the person your system has itself signed in as the named signer.",
        ] },
      ],
    },
    {
      id: "lines", title: "5. Where the signature goes",
      body: [
        { p: "lines is a JSON list of 1 to 20 boxes. Each box is where one signature is stamped." },
        { table: { head: ["Field", "Meaning"], rows: [
          ["page", "Page number, starting at 1."],
          ["x", "Left edge of the box, as a percentage of the page width (0 = left edge)."],
          ["y", "Top edge of the box, as a percentage of the page height (0 = top edge)."],
          ["w", "Width of the box, as a percentage of the page width."],
          ["h", "Height of the box, as a percentage of the page height."],
        ] } },
        { code: `[{ "page": 2, "x": 10, "y": 80, "w": 25, "h": 6 }]` },
        { p: "The box must lie inside the page (x + w and y + h no more than 100). The signature is fitted inside the box without being stretched." },
      ],
    },
    {
      id: "statuses", title: "6. Statuses",
      body: [
        { table: { head: ["Status", "Meaning", "What to do"], rows: [
          ["pending", "Waiting for the person.", "Nothing. Ask again later."],
          ["signed", "Signed. signedAt and signNo are filled.", "Collect the signed PDF (4.4)."],
          ["rejected", "The person declined, or asked for changes. rejectReason says why.", "Show the reason. To try again, send a new document."],
          ["cancelled", "Withdrawn by your system (4.5).", "Nothing."],
        ] } },
      ],
    },
    {
      id: "errors", title: "7. When a call is refused",
      body: [
        { p: "A refused call answers with a JSON body: { \"error\": \"<word>\" }. The words:" },
        { table: { head: ["Error", "Code", "What happened", "What to do"], rows: ERROR_WORDS } },
        { p: "A 404 with { \"error\": \"Not found\" } on every call means the connection is switched off on the SignFlow side. A 5xx is SignFlow's own fault: retry once after a minute, then report it." },
      ],
    },
    {
      id: "framing", title: "8. Showing SignFlow inside your own page",
      body: [
        { p: "You may open signUrl in a new tab, or show it inside a panel (an iframe) on your own page. SignFlow allows itself to be framed only by the address(es) on file for you:" },
        { code: returns.length ? returns.join("\n") : "(none on file yet)" },
        { p: "From any other address the browser will refuse to show it." },
        { p: "Opened in a tab, SignFlow sends the browser to your returnUrl when the person finishes. Shown inside a panel on your page, it does not navigate: it posts a note to your page instead, addressed to your returnUrl's address only, and your page closes the panel:" },
        { code: `window.addEventListener("message", (e) => {\n  if (e.origin !== "${site}") return;            // only SignFlow\n  const m = e.data || {};\n  if (m.source !== "signflow") return;\n  if (m.type === "${notes.done}") { /* signed or declined: close the panel, ask where document m.requestId stands */ }\n  if (m.type === "${notes.closed}") { /* closed without finishing: close the panel */ }\n});` },
        { table: { head: ["Note", "Meaning"], rows: [
          [notes.done, "The person signed or declined. Ask where the document stands (4.2)."],
          [notes.closed, "The person closed the document without finishing. It is still waiting."],
        ] } },
      ],
    },
    {
      id: "plan", title: "9. Go-live plan",
      body: [
        { checklist: [
          "Give the SignFlow administrator your system's web address (test and live).",
          "Receive SignFlow's address and your key. Store the key in your server's secret store.",
          "Send a test document to a test person. Expect 201 with an id and a signUrl.",
          "Send the same reference again. Expect 200 with the same id.",
          "Open the signUrl as that person and sign. Expect to land back on your returnUrl.",
          "Ask where it stands. Expect status signed, with a Sign Number.",
          "Collect the signed PDF and the signature image.",
          "Send another and decline it. Expect status rejected with the reason.",
          "Send another and withdraw it. Expect status cancelled.",
          "Send one with a wrong key. Expect 401 unauthorized.",
          "Send one with a returnUrl on another address. Expect 400 bad_return_url.",
          "Send one for an ITS number that does not exist. Expect 409 unknown_signer.",
          "Ask the SignFlow administrator to confirm each of these appears in the Activity log.",
          "Switch your live system to the live address and key.",
        ] },
      ],
    },
    {
      id: "contact", title: "10. Who to contact, and what to quote",
      body: [
        { p: "Contact the SignFlow administrator (IT). Quote your reference and the date and time of the call. Every call you make is in SignFlow's activity log with its result and reason, so it can be found in seconds." },
        { p: "Never send your key in an email, a chat or a ticket. If it may have been exposed, ask for a new one." },
      ],
    },
  ];

  return { system: { slug: system.slug, name }, baseUrl, generatedAt: Date.now(), sections };
}
