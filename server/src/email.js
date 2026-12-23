import sgMail from "@sendgrid/mail";
import { execute, query } from "./db.js";
import { redactEmailBody } from "./redact.js";

const apiKey = process.env.SENDGRID_API_KEY;
const fromEmail = process.env.SENDGRID_FROM_EMAIL || "noreply@hqhb.in";
const fromName = process.env.SENDGRID_FROM_NAME || "HQHB SignFlow";

if (apiKey) {
  sgMail.setApiKey(apiKey);
  console.log("[email] SendGrid configured — emails will be delivered.");
} else {
  console.log("[email] No SENDGRID_API_KEY. Emails will be logged to DB only (visible in Admin → SendGrid log).");
}

// ────────────────────────────────────────────────────────────────────────────
//  BRAND — edit these to restyle every email at once.
//  Colours mirror the app's design tokens (client StyleTag.jsx). The logo is a
//  hosted PNG (email clients can't render the SVG); it sits on the navy header
//  band, so we use the CREAM ("light") logo. Override any of these via env.
// ────────────────────────────────────────────────────────────────────────────
const BRAND = {
  // Fallback only. The address an email links to belongs to the RECIPIENT's
  // organisation and is resolved per send — see baseUrl() below. This value is
  // what a recipient we cannot place falls back to.
  appUrl: (process.env.APP_PUBLIC_URL || "https://signflow.umooriqtesadiyah.org").replace(/\/+$/, ""),
  logoUrl: process.env.EMAIL_LOGO_URL || "",   // when unset, taken from that organisation's own address
  fromName,
  greeting: "Afzalus Salaam,",   // salutation before the recipient's name — edit to taste
  navy:  "#0F1A2E",
  gold:  "#B8894A",
  cream: "#F5F1E8",
  paper: "#FAF7F0",
  shell: "#EFEAE0",   // outer page background
  ink:   "#0F1A2E",
  body:  "#2C3646",   // paragraph text
  muted: "#8A8577",   // labels / captions
  line:  "#ECE7DB",   // hairline borders
};
// The logo is NOT resolved here any more: it hangs off whichever address the
// email is pointing at, so it is derived inside layout() per email.

// HTML-escape every piece of personalization we drop into markup.
const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// A status chip (matches the app's pills).
function pill(text, kind) {
  const map = {
    pending:  { bg: "#F4E4C1", fg: "#8B6914" },
    approved: { bg: "#C8D9C5", fg: "#2D5F2F" },
    rejected: { bg: "#E8C5C5", fg: "#7A2222" },
    neutral:  { bg: "#E7E1D3", fg: "#1B2A4A" },
  };
  const c = map[kind] || map.neutral;
  return `<span style="display:inline-block;padding:5px 12px;border-radius:999px;background:${c.bg};color:${c.fg};font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;">${esc(text)}</span>`;
}

// A body paragraph. `inner` may contain trusted inline HTML (e.g. <strong>);
// callers escape any personalization before embedding it.
const p = (inner) => `<p style="margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.62;color:${BRAND.body};">${inner}</p>`;

// A small caption line (muted, smaller).
const caption = (inner) => `<p style="margin:0 0 14px;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.55;color:${BRAND.muted};">${inner}</p>`;

// The greeting line: the salutation (BRAND.greeting, which carries its own
// punctuation) followed by the recipient's name.
const greet = (name) => p(`${esc(BRAND.greeting)} ${esc(name)}`);

// Where THIS recipient reaches SignFlow. sendEmail resolves ctx.appUrl from the
// recipient's organisation before rendering; every link in every template goes
// through here so none of them can quietly fall back to the wrong tenant.
const baseUrl = (c) => String((c && c.appUrl) || BRAND.appUrl).replace(/\/+$/, "");

// Deep link to a specific request in the app. Falls back to the app root when no
// requestId is in the context, so the button is always a valid link.
// "5 Dec 2026, 5:43 pm" in India time — when a withdrawal happened.
const withdrawnOn = (c) => new Date(Number(c.withdrawnAt) || Date.now()).toLocaleString("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
});
const requestUrl = (c) => (c && c.requestId ? `${baseUrl(c)}/?request=${encodeURIComponent(c.requestId)}` : baseUrl(c));
// Retention notice: the removal date in IST, and the outcome in words.
const removeDate = (c) => (c?.removeOn ? new Date(Number(c.removeOn)).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "soon");
const OUTCOME = { approved: "Approved and signed", rejected: "Rejected", withdrawn: "Withdrawn" };

// A label/value detail box. Rows with an empty value are dropped.
function details(rows, { mono = false, accent = false } = {}) {
  const list = rows.filter((r) => r && r.value);
  if (!list.length) return "";
  const valFont = mono ? "'Courier New',monospace" : "Arial,Helvetica,sans-serif";
  const trs = list.map((r) => `
        <tr>
          <td style="padding:7px 16px 7px 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:${BRAND.muted};white-space:nowrap;vertical-align:top;">${esc(r.label)}</td>
          <td style="padding:7px 0;font-family:${valFont};font-size:14px;color:${BRAND.ink};font-weight:bold;word-break:break-word;">${esc(r.value)}</td>
        </tr>`).join("");
  const bg = accent ? "#FBF7EE" : BRAND.paper;
  const border = accent ? BRAND.gold : BRAND.line;
  return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 22px;background:${bg};border:1px solid ${border};border-radius:8px;">
        <tr><td style="padding:12px 18px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${trs}
          </table>
        </td></tr>
      </table>`;
}

// A call-to-action button (bulletproof table cell; Outlook shows a solid rect).
function button(label, url, kind = "gold") {
  const bg = kind === "navy" ? BRAND.navy : kind === "green" ? "#2D8A46" : BRAND.gold;
  return `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 6px;">
        <tr><td align="center" bgcolor="${bg}" style="border-radius:8px;">
          <a href="${esc(url)}" target="_blank" style="display:inline-block;padding:13px 32px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;color:${BRAND.cream};text-decoration:none;border-radius:8px;">${esc(label)}</a>
        </td></tr>
      </table>`;
}

// The shared shell: navy header + cream logo + gold rule, white body, footer.
function layout({ preheader, pillHtml, heading, contentHtml, appUrl }) {
  const base = baseUrl({ appUrl });
  const host = base.replace(/^https?:\/\//, "");
  // Served from the same address the email points at, so a WAQF notification
  // does not pull its artwork from HQHB's host.
  const logoUrl = BRAND.logoUrl || `${base}/signflow-logo-light.png`;
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<title>${esc(BRAND.fromName)}</title>
<style>
  @media only screen and (max-width:620px){ .sf-pad{padding-left:24px!important;padding-right:24px!important;} }
</style>
</head>
<body style="margin:0;padding:0;background:${BRAND.shell};-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${BRAND.shell};">${esc(preheader || "")}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.shell};">
    <tr><td align="center" style="padding:28px 12px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#FFFFFF;border-radius:14px;overflow:hidden;">
        <tr><td align="center" style="background:${BRAND.navy};padding:30px 40px 26px;">
          <img src="${esc(logoUrl)}" alt="${esc(BRAND.fromName)}" width="146" style="display:block;width:146px;max-width:58%;height:auto;border:0;outline:none;text-decoration:none;">
        </td></tr>
        <tr><td style="height:4px;line-height:4px;font-size:0;background:${BRAND.gold};">&nbsp;</td></tr>
        <tr><td class="sf-pad" style="padding:34px 40px 30px;">
          ${pillHtml ? `<div style="margin:0 0 14px;">${pillHtml}</div>` : ""}
          <h1 style="margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:23px;line-height:1.25;color:${BRAND.ink};font-weight:normal;">${esc(heading)}</h1>
          ${contentHtml}
        </td></tr>
        <tr><td class="sf-pad" style="background:${BRAND.paper};padding:22px 40px;border-top:1px solid ${BRAND.line};">
          <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#9A9484;">
            Automated message from ${esc(BRAND.fromName)} — please don't reply to this email.<br>
            <a href="${esc(base)}" target="_blank" style="color:${BRAND.gold};text-decoration:none;">${esc(host)}</a>
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ────────────────────────────────────────────────────────────────────────────
//  TEMPLATES — each returns { subject, html, text }.
//  `text` is the plain-text fallback (sent alongside the HTML for deliverability
//  and stored — redacted — in the Email log). Keep the "Password:" / "New
//  password:" labels at line start so redact.js can mask them in the log.
// ────────────────────────────────────────────────────────────────────────────
const templates = {
  new_request: (c) => ({
    subject: `New signature request: ${c.requestorName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.requestorName} sent "${c.fileName}" for your approval`,
      pillHtml: pill("Awaiting your approval", "pending"),
      heading: "New signature request",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName)}</strong> has submitted a document for your approval.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Team", value: c.teamName },
          { label: "Requested by", value: c.requestorName },
        ]) +
        (c.approveToken
          ? button("Approve", `${baseUrl(c)}/?approveToken=${encodeURIComponent(c.approveToken)}`, "green")
          : "") +
        button(c.approveToken ? "View the document" : "Review & sign", requestUrl(c), "gold") +
        caption(c.approveToken
          ? "Approve signs it with your signature on file and notifies the requestor — or open the document to review it first."
          : "Sign in to SignFlow to review and sign the document."),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName} has submitted "${c.fileName}" for your approval.`,
      c.teamName ? `Team: ${c.teamName}` : null, ``,
      c.approveToken ? `Approve directly: ${baseUrl(c)}/?approveToken=${encodeURIComponent(c.approveToken)}` : null,
      `View the document: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].filter((x) => x !== null).join("\n"),
  }),

  // Mid-workflow hand-off: the previous signer has signed and it is now THIS
  // person's turn. Names the signer explicitly so the recipient knows why the
  // document has reached them.
  your_turn: (c) => ({
    subject: `Your signature is next: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.previousSignerName || "The previous signer"} has signed — it's now your turn`,
      pillHtml: pill("Awaiting your signature", "pending"),
      heading: "It's your turn to sign",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.previousSignerName || "The previous signer")}</strong> has signed the document, and it is now waiting for your approval.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Signed by", value: c.previousSignerName },
          { label: "Raised by", value: c.requestorName },
        ]) +
        button("Review & sign", requestUrl(c), "gold") +
        caption("Sign in to SignFlow to review and sign the document."),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.previousSignerName || "The previous signer"} has signed "${c.fileName}", and it is now waiting for your approval.`,
      c.requestorName ? `Raised by: ${c.requestorName}` : null, ``,
      `Review & sign: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].filter((x) => x !== null).join("\n"),
  }),

  approved: (c) => ({
    subject: `Approved: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.approverName} approved "${c.fileName}"`,
      pillHtml: pill("Approved", "approved"),
      heading: "Your document was approved",
      contentHtml:
        greet(c.requestorName) +
        p(`Your document has been approved by <strong>${esc(c.approverName)}</strong>. The signed file is available under Approved Requests.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Approved by", value: c.approverName },
        ]) +
        button("View document", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `Your document "${c.fileName}" has been approved by ${c.approverName}.`,
      `The signed file is available under Approved Requests.`, ``,
      `View the document: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // HQHB: a multi-signer route is fully signed — to everyone who signed it,
  // with the signed copy attached when it fits (workflowComplete.js).
  workflow_complete: (c) => ({
    subject: `Fully signed: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `"${c.fileName}" has been signed by everyone on its route`,
      pillHtml: pill("Fully signed", "approved"),
      heading: "Signed by everyone",
      contentHtml:
        greet(c.name) +
        p(`<strong>${esc(c.fileName)}</strong>, which you signed, has now been signed by everyone on its route.` +
          (c.attached ? " The signed copy is attached." : " The signed copy is in SignFlow.")) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Sent by", value: c.requestorName },
          { label: "Signed by", value: (c.signers || []).join(", ") },
        ]) +
        button("View in SignFlow", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.name}`, ``,
      `"${c.fileName}", which you signed, has now been signed by everyone on its route.`,
      c.attached ? `The signed copy is attached.` : `The signed copy is in SignFlow.`, ``,
      `Sent by: ${c.requestorName}`,
      `Signed by: ${(c.signers || []).join(", ")}`, ``,
      `View it: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // A CC stage: someone is asked to READ a document, not sign it. The wording
  // has to be unmistakable about that, or a careful executive sits waiting for
  // a signature box that is never coming.
  // `reminder` makes this the SECOND ask rather than a second copy of the
  // first. One template either way: the thing being said is the same, and two
  // would drift into saying it two different ways.
  ea_cc_notice: (c) => {
    // A concern or an approval wants an answer; plain information does not.
    const ask = c.asks === "concern" ? { subj: "Your concern is needed", pill: "Concern needed", what: "open it and give your concern" }
      : c.asks === "approve" ? { subj: "Your approval is needed", pill: "Approval needed", what: "open it and approve it" }
        : null;
    if (ask && !c.reminder) {
      return {
        subject: `${ask.subj}: ${c.title}`,
        html: layout({ appUrl: c.appUrl,
          preheader: `${c.title} — please ${ask.what}. No signature is needed.`,
          pillHtml: pill(ask.pill, "pending"),
          heading: ask.subj,
          contentHtml:
            greet(c.name) +
            p(`Please ${ask.what}: <strong>${esc(c.title)}</strong>. <strong>No signature is needed</strong>, and the document waits for you before it moves on.`) +
            details([{ label: "Document", value: c.title }, { label: "Stage", value: c.stageName }]) +
            button("Open the document", requestUrl(c), "navy") +
            caption("You will also find it under “For your information” when you sign in."),
        }),
        text: [
          `${BRAND.greeting} ${c.name}`, ``,
          `Please ${ask.what}: "${c.title}". No signature is needed.`,
          c.stageName ? `Stage: ${c.stageName}` : null, ``,
          `Open it: ${requestUrl(c)}`, ``,
          `— ${BRAND.fromName}`,
        ].filter((x) => x !== null).join("\n"),
      };
    }
    return ({
      subject: c.reminder ? `Reminder — still to read: ${c.title}` : `For your information: ${c.title}`,
      html: layout({ appUrl: c.appUrl,
        preheader: c.reminder
          ? `${c.title} is still waiting to be read — no signature needed`
          : `${c.title} has been shared with you to read — no signature needed`,
        pillHtml: pill(c.reminder ? "Still to read" : "For information", c.reminder ? "pending" : "neutral"),
        heading: c.reminder ? "A document is still waiting to be read" : "A document has been shared with you",
        contentHtml:
          greet(c.name) +
          p(c.reminder
            ? `<strong>${esc(c.title)}</strong> was shared with you to read and has not been opened yet. <strong>No signature is needed</strong> — this is for your information only.`
            : `<strong>${esc(c.title)}</strong> has been shared with you to read. <strong>No signature is needed</strong> — this is for your information only.`) +
          details([
            { label: "Document", value: c.title },
            { label: "Stage", value: c.stageName },
          ]) +
          button("Open the document", requestUrl(c), "navy") +
          caption("You will also find it under “For your information” when you sign in."),
      }),
      text: [
        `${BRAND.greeting} ${c.name}`, ``,
        c.reminder
          ? `"${c.title}" was shared with you to read and has not been opened yet. No signature is needed.`
          : `"${c.title}" has been shared with you to read. No signature is needed.`,
        c.stageName ? `Stage: ${c.stageName}` : null, ``,
        `Open it: ${requestUrl(c)}`, ``,
        `— ${BRAND.fromName}`,
      ].filter((x) => x !== null).join("\n"),
    });
  },

  // To Executive Management when a document reaches a stage the assistant set
  // to tell them — typically the board's last stage, so "it is complete".
  ea_completion_notice: (c) => ({
    subject: `Completed: ${c.title}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.title} has reached ${c.stageName} — for your information`,
      pillHtml: pill("Completed", "approved"),
      heading: "A document has been completed",
      contentHtml:
        greet(c.name) +
        p(`<strong>${esc(c.title)}</strong> has reached <strong>${esc(c.stageName)}</strong>. This is for your information — <strong>nothing is needed from you</strong>.`) +
        details([
          { label: "Document", value: c.title },
          { label: "Stage", value: c.stageName },
          { label: "From", value: c.fromName },
        ]) +
        button("Open the document", requestUrl(c), "navy") +
        caption(c.attached
          ? "The document is attached. You will also find it under “For your information” when you sign in."
          : "You will find it under “For your information” when you sign in."),
    }),
    text: [
      `${BRAND.greeting} ${c.name}`, ``,
      `"${c.title}" has reached ${c.stageName}. This is for your information — nothing is needed from you.`,
      c.fromName ? `From: ${c.fromName}` : null,
      c.attached ? `The document is attached.` : null, ``,
      `Open it: ${requestUrl(c)}`, ``,
      `— ${BRAND.fromName}`,
    ].filter((x) => x !== null).join("\n"),
  }),

  // To the EXECUTIVE when their assistant acts on their behalf — names the
  // assistant and the action so delegation is never invisible to the owner.
  ea_action: (c) => ({
    subject: `${c.assistantName} ${c.action} "${c.fileName}" on your behalf`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.assistantName} ${c.action} "${c.fileName}" on your behalf`,
      pillHtml: pill("On your behalf", "neutral"),
      heading: "Your assistant acted on your behalf",
      contentHtml:
        greet(c.executiveName) +
        p(`Your assistant <strong>${esc(c.assistantName)}</strong> has <strong>${esc(c.action)}</strong> the document below on your behalf.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Action", value: c.action },
          { label: "Performed by", value: c.assistantName },
        ]) +
        button("Review the document", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.executiveName}`, ``,
      `Your assistant ${c.assistantName} has ${c.action} the document "${c.fileName}" on your behalf.`, ``,
      `Review it: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // The requestor withdrew a document that was waiting with this approver.
  withdrawn: (c) => ({
    subject: `Withdrawn: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.requestorName} withdrew "${c.fileName}" — nothing is needed from you`,
      pillHtml: pill("Withdrawn", "neutral"),
      heading: "A document was withdrawn",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName)}</strong> has withdrawn a document they had sent for your approval. Nothing is needed from you.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Team", value: c.teamName },
          { label: "Withdrawn by", value: c.requestorName },
          { label: "Withdrawn on", value: withdrawnOn(c) },
        ]) +
        caption("The earlier request email for this document no longer opens it. If it is sent again, you will get a new request."),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName} has withdrawn "${c.fileName}", which they had sent for your approval. Nothing is needed from you.`,
      c.teamName ? `Team: ${c.teamName}` : null,
      `Withdrawn on: ${withdrawnOn(c)}`, ``,
      `The earlier request email for this document no longer opens it. If it is sent again, you will get a new request.`, ``,
      `— ${BRAND.fromName}`,
    ].filter((x) => x !== null).join("\n"),
  }),

  rejected: (c) => ({
    subject: `Rejected: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.approverName} rejected "${c.fileName}"`,
      pillHtml: pill("Rejected", "rejected"),
      heading: "Your document was rejected",
      contentHtml:
        greet(c.requestorName) +
        p(`Your document was rejected by <strong>${esc(c.approverName)}</strong>.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Rejected by", value: c.approverName },
          { label: "Reason", value: c.reason || "" },
        ]) +
        button("View document", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `Your document "${c.fileName}" was rejected by ${c.approverName}${c.reason ? `.\nReason: ${c.reason}` : "."}`, ``,
      `View the document: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // HQHB "Recommend changes": the approver sent the document back to the
  // requestor with what needs to change.
  // Retention (HQHB): the requestor's copy, two days before the files go.
  retention_notice: (c) => ({
    subject: `Your copy of ${c.fileName} — stored until ${removeDate(c)}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `"${c.fileName}" will be removed from SignFlow on ${removeDate(c)}`,
      pillHtml: pill("Storage ending", "pending"),
      heading: "Keep your copy of this document",
      contentHtml:
        greet(c.requestorName) +
        p(`The storage period for this document ends on <strong>${esc(removeDate(c))}</strong>, after which it will be removed from SignFlow.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Outcome", value: OUTCOME[c.outcome] || c.outcome || "" },
          { label: "Removed on", value: removeDate(c) },
        ]) +
        p(c.attached
          ? `Your ${c.outcome === "approved" ? "signed " : ""}copy is attached to this email — please save it.`
          : `Download your copy from SignFlow before ${esc(removeDate(c))}.`) +
        button("Open in SignFlow", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `The storage period for "${c.fileName}" ends on ${removeDate(c)}, after which it will be removed from SignFlow.`,
      c.attached ? `Your copy is attached to this email — please save it.` : `Download your copy from SignFlow before ${removeDate(c)}: ${requestUrl(c)}`,
      ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  changes_requested: (c) => ({
    subject: `Changes requested: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.approverName} asked for changes to "${c.fileName}"`,
      pillHtml: pill("Changes requested", "pending"),
      heading: "Changes requested on your document",
      contentHtml:
        greet(c.requestorName) +
        p(`<strong>${esc(c.approverName)}</strong> reviewed your document and asked for some changes before signing.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Requested by", value: c.approverName },
          { label: "What to change", value: c.recommendation || "" },
        ]) +
        p(`Open it from <strong>Returned for changes</strong>, make the changes, add any supporting documents, and resubmit. It goes straight back to ${esc(c.approverName)}.`) +
        button("Revise & resubmit", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `${c.approverName} asked for changes to "${c.fileName}" before signing.`,
      `What to change: ${c.recommendation || ""}`, ``,
      `Open it from "Returned for changes", make the changes and resubmit: ${requestUrl(c)}`, ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // The requestor resubmitted after making the changes; back with the approver.
  resubmitted: (c) => ({
    subject: `Resubmitted with changes: ${c.fileName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.requestorName} resubmitted "${c.fileName}"`,
      pillHtml: pill("Resubmitted", "pending"),
      heading: "A document is back with you",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName)}</strong> made the changes you asked for and resubmitted the document.`) +
        details([
          { label: "Document", value: c.fileName },
          { label: "Their reply", value: c.reply || "(no reply)" },
          { label: "Document replaced", value: c.documentReplaced ? "Yes — a revised version" : "No" },
        ]) +
        button("Review document", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName} resubmitted "${c.fileName}" with the changes you asked for.`,
      c.reply ? `Their reply: ${c.reply}` : `No reply was added.`,
      c.documentReplaced ? `The document was replaced with a revised version.` : ``, ``,
      `Review it: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  reminder: (c) => ({
    subject: `Reminder: "${c.fileName}" awaiting approval`,
    html: layout({ appUrl: c.appUrl,
      preheader: `Reminder: "${c.fileName}" is pending your approval`,
      pillHtml: pill("Awaiting your approval", "pending"),
      heading: "A document is awaiting your approval",
      contentHtml:
        greet(c.approverName) +
        p(`This is a gentle reminder from <strong>${esc(c.requestorName)}</strong> about a document pending your approval.`) +
        details([{ label: "Document", value: c.fileName }]) +
        button("Review & sign", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `This is a reminder from ${c.requestorName} about "${c.fileName}" pending your approval.`, ``,
      `Review & sign: ${requestUrl(c)}`, ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  welcome: (c) => {
    const url = c.signInUrl || baseUrl(c);
    return {
      subject: `Welcome to ${BRAND.fromName} — your account is ready`,
      html: layout({ appUrl: c.appUrl,
        preheader: "Your SignFlow account is ready — here are your sign-in details",
        pillHtml: pill("Account ready", "neutral"),
        heading: "Welcome to SignFlow",
        contentHtml:
          greet(c.name) +
          p(`An account has been created for you on <strong>${esc(BRAND.fromName)}</strong>.` +
            (c.teamName ? ` You've been added to the <strong>${esc(c.teamName)}</strong> team${c.isApprover ? " as a signing authority" : ""}.` : "")) +
          details([
            { label: "Sign-in URL", value: url },
            { label: "Email", value: c.email },
            { label: "Password", value: c.password },
          ], { mono: true, accent: true }) +
          p(`Please sign in and change your password once you're set up.`) +
          (c.isApprover ? caption("As an approver, you'll also need to register your signature on first sign-in.") : "") +
          button("Sign in", url, "gold"),
      }),
      text: [
        `${BRAND.greeting} ${c.name}`, ``,
        `An account has been created for you on ${BRAND.fromName}.`,
        c.teamName ? `You have been added to the ${c.teamName} team${c.isApprover ? " as a signing authority" : ""}.` : null, ``,
        `Sign-in URL:  ${url}`,
        `Email:        ${c.email}`,
        `Password:     ${c.password}`, ``,
        `Please sign in and change your password once you're set up.`,
        c.isApprover ? `As an approver, you will also need to register your signature on first sign-in.` : null, ``,
        `— ${BRAND.fromName}`,
      ].filter((x) => x !== null).join("\n"),
    };
  },

  reset_password: (c) => {
    const url = c.signInUrl || baseUrl(c);
    return {
      subject: `Your ${BRAND.fromName} password has been reset`,
      html: layout({ appUrl: c.appUrl,
        preheader: "Your SignFlow password has been reset",
        pillHtml: pill("Password reset", "neutral"),
        heading: "Your password was reset",
        contentHtml:
          greet(c.name) +
          p(c.byAdmin
            ? `An administrator has reset your password on <strong>${esc(BRAND.fromName)}</strong>.`
            : `You (or someone with your email) requested a password reset on <strong>${esc(BRAND.fromName)}</strong>.`) +
          details([
            { label: "Sign-in URL", value: url },
            { label: "Email", value: c.email },
            { label: "New password", value: c.password },
          ], { mono: true, accent: true }) +
          caption("If you didn't request this, contact your administrator immediately — your old password no longer works.") +
          button("Sign in", url, "gold"),
      }),
      text: [
        `${BRAND.greeting} ${c.name}`, ``,
        c.byAdmin
          ? `An administrator has reset your password on ${BRAND.fromName}.`
          : `You (or someone with your email) requested a password reset on ${BRAND.fromName}.`, ``,
        `Sign-in URL:  ${url}`,
        `Email:        ${c.email}`,
        `New password: ${c.password}`, ``,
        `If you didn't request this, please contact your administrator immediately —`,
        `your old password will no longer work.`, ``,
        `— ${BRAND.fromName}`,
      ].join("\n"),
    };
  },

  // Self-service password reset: a one-time code the user enters to set a new
  // password themselves. The code is NEVER put in the subject (subjects are logged
  // unredacted) and sits on a "Reset code:" line in the text version so redact.js
  // masks it in the Email log — keeping the reset the user's alone.
  password_otp: (c) => ({
    subject: `Your ${BRAND.fromName} password reset code`,
    html: layout({ appUrl: c.appUrl,
      preheader: "Your one-time password reset code",
      pillHtml: pill("Password reset", "neutral"),
      heading: "Your password reset code",
      contentHtml:
        greet(c.name) +
        p(`Use the one-time code below to reset your <strong>${esc(BRAND.fromName)}</strong> password. It's valid for ${esc(String(c.minutes))} minutes.`) +
        details([{ label: "Reset code", value: c.otp }], { mono: true, accent: true }) +
        caption("Enter this code on the reset screen, then choose your new password. If you didn't request this, ignore this email — your password won't change."),
    }),
    text: [
      `${BRAND.greeting} ${c.name}`, ``,
      `You requested a password reset on ${BRAND.fromName}.`, ``,
      `Reset code: ${c.otp}`,
      `This code is valid for ${c.minutes} minutes.`, ``,
      `Enter it on the reset screen, then choose a new password.`,
      `If you didn't request this, ignore this email — your password won't change.`, ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // ---------- confidential documents ----------
  // These templates deliberately NEVER carry the file name or note. A subject
  // line like "PR Termination - <person>.pdf" would leak the substance to
  // anyone who sees the inbox, defeating the point of marking it confidential.
  //
  // ONE exception, owner 2026-11-18: when the requestor's own document is
  // signed, the email names it — in the BODY only. It is their document; with
  // several confidential requests open they could not otherwise tell which one
  // was signed. The subject and preheader (what an inbox list shows) stay
  // generic, and the name is never attached or linked to anything readable
  // without signing in.
  confidential_unlock_code: (c) => ({
    subject: `Your ${BRAND.fromName} document unlock code`,
    html: layout({ appUrl: c.appUrl,
      preheader: "Your one-time code to open a confidential document",
      pillHtml: pill("Confidential", "neutral"),
      heading: "Your unlock code",
      contentHtml:
        greet(c.name) +
        p(`Use the one-time code below to open the confidential document. It's valid for ${esc(String(c.minutes))} minutes.`) +
        details([{ label: "Unlock code", value: c.code }], { mono: true, accent: true }) +
        caption("If you didn't ask to open a document, ignore this email — nothing has been opened."),
    }),
    text: [
      `${BRAND.greeting} ${c.name}`, ``,
      `Use this one-time code to open the confidential document.`, ``,
      `Unlock code: ${c.code}`,
      `Valid for ${c.minutes} minutes.`, ``,
      `If you didn't ask to open a document, ignore this email.`, ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // A batch routed to one signer: every document listed by the name the
  // requestor uploaded, one Review button. Confidential batches arrive with the
  // names already redacted and switch to count-only wording.
  new_request_batch: (c) => ({
    subject: c.confidential
      ? `${c.count} confidential documents need your signature`
      : `${c.count} documents need your signature`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.requestorName || "A colleague"} sent ${c.count} documents for your signature`,
      pillHtml: pill(c.confidential ? "Confidential" : "Signature requested", "pending"),
      heading: `${c.count} documents need your signature`,
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName || "A colleague")}</strong> has sent you <strong>${esc(String(c.count))}</strong> documents to review and sign${c.confidential ? ". Their names are not included in this email." : ":"}`) +
        (c.confidential ? "" : details((c.fileNames || []).map((n, i) => ({ label: `${i + 1}.`, value: n })))) +
        button("Review & sign", requestUrl(c), "gold") +
        caption("Each document is reviewed and signed on its own — you can approve them together from Pending approvals, or act on any one individually."),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName || "A colleague"} has sent you ${c.count} documents to review and sign${c.confidential ? "." : ":"}`,
      ...(c.confidential ? [] : (c.fileNames || []).map((n, i) => `  ${i + 1}. ${n}`)), ``,
      `Review & sign: ${requestUrl(c)}`, ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  confidential_new_request: (c) => ({
    subject: `A confidential document needs your signature`,
    html: layout({ appUrl: c.appUrl,
      preheader: "A confidential document is waiting for you",
      pillHtml: pill("Confidential", "neutral"),
      heading: "A confidential document needs your signature",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName || "A colleague")}</strong> has sent you a confidential document to sign.`) +
        p(`Its name and contents are not included in this email. Open ${esc(BRAND.fromName)} and request an unlock code to view it.`) +
        button("Open SignFlow", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName || "A colleague"} has sent you a confidential document to sign.`,
      `Its name and contents are deliberately not included in this email.`, ``,
      `Open ${BRAND.fromName} and request an unlock code to view it:`,
      requestUrl(c), ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  confidential_your_turn: (c) => ({
    subject: `Your signature is next on a confidential document`,
    html: layout({ appUrl: c.appUrl,
      preheader: "A confidential document is waiting for your approval",
      pillHtml: pill("Confidential", "neutral"),
      heading: "Your signature is next",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.previousSignerName || "The previous signer")}</strong> has signed the confidential document, and it is now waiting for your approval.`) +
        p(`Its name and contents are not included in this email. Open ${esc(BRAND.fromName)} and request an unlock code to view it.`) +
        button("Open SignFlow", requestUrl(c), "gold"),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.previousSignerName || "The previous signer"} has signed the confidential document, and it is now waiting for your approval.`,
      `Its name and contents are deliberately not included in this email.`, ``,
      requestUrl(c), ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // HQHB: a multi-signer route is fully signed — to everyone who signed it,
  // with the signed copy attached when it fits (workflowComplete.js).
  confidential_workflow_complete: (c) => ({
    subject: `A confidential document you signed is now fully signed`,
    html: layout({ appUrl: c.appUrl,
      preheader: "A confidential document is fully signed",
      pillHtml: pill("Confidential", "approved"),
      heading: "Fully signed",
      contentHtml:
        greet(c.name) +
        p(`A confidential document you signed has now been signed by everyone on its route.`) +
        p(`Open ${esc(BRAND.fromName)} and request an unlock code to view it.`) +
        button("Open SignFlow", requestUrl(c), "green"),
    }),
    text: [
      `${BRAND.greeting} ${c.name}`, ``,
      `A confidential document you signed has now been signed by everyone on its route.`, ``,
      requestUrl(c), ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  confidential_approved: (c) => ({
    subject: `Your confidential document has been signed`,
    html: layout({ appUrl: c.appUrl,
      preheader: "Your confidential document is signed",
      pillHtml: pill("Confidential", "approved"),
      heading: "Your confidential document has been signed",
      contentHtml:
        greet(c.requestorName) +
        p(`<strong>${esc(c.approverName || "The approver")}</strong> has signed your confidential document.`) +
        (c.fileName ? details([
          { label: "Document", value: c.fileName },
          { label: "Signed by", value: c.approverName || "The approver" },
        ]) : "") +
        p(`Open ${esc(BRAND.fromName)} and request an unlock code to view or download it.`) +
        button("Open SignFlow", requestUrl(c), "green"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `${c.approverName || "The approver"} has signed your confidential document${c.fileName ? ` "${c.fileName}"` : ""}.`, ``,
      requestUrl(c), ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // Never attached and never named: the copy is fetched in SignFlow, behind
  // the same sign-in and emailed code as ever.
  confidential_retention_notice: (c) => ({
    subject: `A confidential document's storage ends on ${removeDate(c)}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `Download your confidential document before ${removeDate(c)}`,
      pillHtml: pill("Confidential", "pending"),
      heading: "Download your confidential document",
      contentHtml:
        greet(c.requestorName) +
        p(`The storage period for one of your confidential documents ends on <strong>${esc(removeDate(c))}</strong>, after which it will be removed from SignFlow.`) +
        p(`For its protection it is not attached. Open SignFlow to download your copy before then.`) +
        button("Open SignFlow", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `The storage period for one of your confidential documents ends on ${removeDate(c)}.`,
      `It is not attached, for its protection. Download your copy in SignFlow before then: ${requestUrl(c)}`,
      ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // Confidential variants name neither the document nor what to change.
  confidential_changes_requested: (c) => ({
    subject: `Changes requested on your confidential document`,
    html: layout({ appUrl: c.appUrl,
      preheader: "Changes were requested on your confidential document",
      pillHtml: pill("Confidential", "pending"),
      heading: "Changes requested on your confidential document",
      contentHtml:
        greet(c.requestorName) +
        p(`<strong>${esc(c.approverName || "The approver")}</strong> asked for changes to your confidential document.`) +
        p(`What to change is not included in this email. Open ${esc(BRAND.fromName)} to read it.`) +
        button("Open SignFlow", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `${c.approverName || "The approver"} asked for changes to your confidential document.`,
      `What to change is deliberately not included in this email.`, ``,
      requestUrl(c), ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  confidential_resubmitted: (c) => ({
    subject: `A confidential document was resubmitted`,
    html: layout({ appUrl: c.appUrl,
      preheader: "A confidential document is back with you",
      pillHtml: pill("Confidential", "pending"),
      heading: "A confidential document is back with you",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName || "The requestor")}</strong> resubmitted a confidential document with the changes you asked for.`) +
        button("Open SignFlow", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName || "The requestor"} resubmitted a confidential document with the changes you asked for.`, ``,
      requestUrl(c), ``, `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  confidential_withdrawn: (c) => ({
    subject: `A confidential document sent to you was withdrawn`,
    html: layout({ appUrl: c.appUrl,
      preheader: "A confidential document was withdrawn — nothing is needed from you",
      pillHtml: pill("Withdrawn", "neutral"),
      heading: "A confidential document was withdrawn",
      contentHtml:
        greet(c.approverName) +
        p(`<strong>${esc(c.requestorName || "A colleague")}</strong> has withdrawn a confidential document they had sent for your approval. Nothing is needed from you.`) +
        p("Its name is not included in this email.") +
        details([{ label: "Withdrawn on", value: withdrawnOn(c) }]),
    }),
    text: [
      `${BRAND.greeting} ${c.approverName}`, ``,
      `${c.requestorName || "A colleague"} has withdrawn a confidential document they had sent for your approval. Nothing is needed from you.`,
      `Its name is deliberately not included in this email.`,
      `Withdrawn on: ${withdrawnOn(c)}`, ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  confidential_rejected: (c) => ({
    subject: `Your confidential document was rejected`,
    html: layout({ appUrl: c.appUrl,
      preheader: "Your confidential document was rejected",
      pillHtml: pill("Confidential", "rejected"),
      heading: "Your confidential document was rejected",
      contentHtml:
        greet(c.requestorName) +
        p(`<strong>${esc(c.approverName || "The approver")}</strong> rejected your confidential document.`) +
        p(`The reason is not included in this email. Open ${esc(BRAND.fromName)} to read it.`) +
        button("Open SignFlow", requestUrl(c), "navy"),
    }),
    text: [
      `${BRAND.greeting} ${c.requestorName}`, ``,
      `${c.approverName || "The approver"} rejected your confidential document.`,
      `The reason is deliberately not included in this email.`, ``,
      requestUrl(c), ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),

  // Somebody reported a problem, or asked for an improvement, from inside the
  // app. This one goes to whoever looks after SignFlow rather than to a user,
  // so it is written for them: what was said, who said it, and the screen they
  // were on — because "it doesn't work" is the commonest report there is.
  issue_report: (c) => ({
    subject: `${c.category === "enhancement" ? "Enhancement" : "Issue"} reported by ${c.reporterName}`,
    html: layout({ appUrl: c.appUrl,
      preheader: `${c.reporterName}: ${String(c.message || "").slice(0, 90)}`,
      pillHtml: pill(c.category === "enhancement" ? "Enhancement" : "Issue reported",
        c.category === "enhancement" ? "pending" : "rejected"),
      heading: c.category === "enhancement" ? "An improvement was suggested" : "Someone reported an issue",
      contentHtml:
        String(c.message || "").split(/\n{2,}/).map((para) => p(esc(para).replace(/\n/g, "<br>"))).join("") +
        details([
          { label: "Reported by", value: c.reporterName },
          { label: "Email", value: c.reporterEmail },
          { label: "Role", value: c.reporterRole },
          { label: "Organisation", value: c.org },
          { label: "Screen", value: c.page },
          { label: "When", value: c.at },
        ]) +
        (Array.isArray(c.attachments) && c.attachments.length
          ? p(`<strong>Attached:</strong> ${c.attachments.map((a) => esc(a)).join(", ")}` +
              (c.attachmentsUrl ? `<br><span style="font-size:13px;">Open them in ${esc(c.attachmentsUrl)}.</span>` : ""))
          : "") +
        caption(`Browser: ${esc(c.userAgent || "not reported")}`),
    }),
    text: [
      `${c.category === "enhancement" ? "Enhancement" : "Issue"} reported in ${BRAND.fromName}`, ``,
      String(c.message || ""), ``,
      `Reported by: ${c.reporterName} <${c.reporterEmail}> (${c.reporterRole})`,
      `Organisation: ${c.org}`,
      `Screen: ${c.page}`,
      `When: ${c.at}`,
      ...(Array.isArray(c.attachments) && c.attachments.length
        ? [`Attached: ${c.attachments.join(", ")}`, c.attachmentsUrl ? `Open them in ${c.attachmentsUrl}.` : null].filter(Boolean)
        : []),
      `Browser: ${c.userAgent || "not reported"}`, ``,
      `— ${BRAND.fromName}`,
    ].join("\n"),
  }),
};

// Confidential requests swap in the redacted variant of whichever workflow
// email would otherwise be sent. Called by notifyUser.
export function confidentialTemplate(template) {
  const map = {
    new_request: "confidential_new_request",
    your_turn: "confidential_your_turn",
    approved: "confidential_approved",
    workflow_complete: "confidential_workflow_complete",
    rejected: "confidential_rejected",
    withdrawn: "confidential_withdrawn",
    changes_requested: "confidential_changes_requested",
    resubmitted: "confidential_resubmitted",
    retention_notice: "confidential_retention_notice",
  };
  return map[template] || template;
}

// Every template name. Exported so a test can assert something about ALL of
// them at once, and a template added later cannot quietly escape it.
export const templateNames = Object.keys(templates);

// Render a template without sending — used by the preview generator + tests.
export function renderTemplate(template, ctx) {
  const t = templates[template];
  if (!t) throw new Error(`Unknown template: ${template}`);
  return t(ctx);
}

// The address the recipient's own organisation is served at, or null when this
// address belongs to nobody we know — an external signer, a changed address, a
// test. Never throws: a link pointing at the fallback is a far smaller failure
// than an email that does not go out at all.
async function appUrlFor(email) {
  try {
    const rows = await query(
      `SELECT o.app_url FROM users u
         JOIN organisations o ON o.id = u.org_id
        WHERE LOWER(u.email) = LOWER(?) LIMIT 1`, [email]);
    return rows?.[0]?.app_url || null;
  } catch { return null; }
}

// attachments: [{ bytes, filename, type }] — the primary recipient only; an
// assistant's copy never carries the document.
export async function sendEmail({ to, template, ctx, attachments, _isAssistantCopy }) {
  if (!to) return;
  // Assistants with the "receive notifications" right get a copy of every email
  // their executive receives (the executive still gets theirs — both receive).
  // _isAssistantCopy stops a copy from fanning out again.
  if (!_isAssistantCopy) {
    try {
      const eas = await query(`
        SELECT a.email FROM executive_assistants ea
        JOIN users e ON e.id = ea.executive_id
        JOIN users a ON a.id = ea.assistant_id
        WHERE LOWER(e.email) = LOWER(?) AND ea.can_notify = 1 AND a.active = 1
      `, [to]);
      for (const r of eas) {
        sendEmail({ to: r.email, template, ctx, _isAssistantCopy: true }).catch(() => {});
      }
    } catch { /* copies must never block the primary email */ }
  }
  // Resolved per recipient rather than per process. An assistant receiving a
  // copy is dispatched through sendEmail again, so they resolve to their OWN
  // organisation's address — the one they can actually sign in to. An explicit
  // ctx.appUrl (the preview generator sets one) always wins.
  const ctxWithUrl = { ...ctx, appUrl: ctx?.appUrl || (await appUrlFor(to)) || BRAND.appUrl };
  const { subject, html, text } = renderTemplate(template, ctxWithUrl);
  // We SEND both `html` (branded) and `text` (fallback). We LOG only the
  // plain-text version, redacted — never the HTML, never a plaintext password.
  let logBody = redactEmailBody(text);
  // A confidential template that names the document to its requestor must not
  // put that name in the Email log, which administrators read.
  if (String(template).startsWith("confidential_") && ctx?.fileName) {
    logBody = logBody.split(String(ctx.fileName)).join("[confidential document]");
  }
  const sentAt = Date.now();

  if (!apiKey) {
    await execute(
      "INSERT INTO emails (to_email, subject, body, template, sent_at, delivered, error) VALUES (?, ?, ?, ?, ?, 0, NULL)",
      [to, subject, logBody, template, sentAt]
    );
    return { delivered: false, logged: true };
  }

  try {
    await sgMail.send({
      to, from: { email: fromEmail, name: fromName }, subject, text, html,
      ...(attachments?.length ? { attachments: attachments.map(a => ({
        content: Buffer.from(a.bytes).toString("base64"), filename: a.filename, type: a.type, disposition: "attachment",
      })) } : {}),
    });
    await execute(
      "INSERT INTO emails (to_email, subject, body, template, sent_at, delivered, error) VALUES (?, ?, ?, ?, ?, 1, NULL)",
      [to, subject, logBody, template, sentAt]
    );
    return { delivered: true };
  } catch (err) {
    const msg = err?.response?.body?.errors?.[0]?.message || err.message || "Unknown SendGrid error";
    console.error("[email] Send failed:", msg);
    await execute(
      "INSERT INTO emails (to_email, subject, body, template, sent_at, delivered, error) VALUES (?, ?, ?, ?, ?, 0, ?)",
      [to, subject, logBody, template, sentAt, msg]
    );
    return { delivered: false, error: msg };
  }
}
