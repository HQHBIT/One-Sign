import mysql from "mysql2/promise";
import bcrypt from "bcryptjs";
import { redactEmailBody } from "./redact.js";

const {
  DB_HOST = "localhost",
  DB_PORT = "3306",
  DB_USER = "root",
  DB_PASSWORD = "",
  DB_NAME = "signflow",
  DB_SOCKET_PATH = ""
} = process.env;

// Prefer socket when provided (helpful on some Linux setups); fall back to TCP otherwise.
const baseConfig = {
  user: DB_USER,
  password: DB_PASSWORD,
  charset: "utf8mb4",
  dateStrings: false,
  supportBigNumbers: true,
  namedPlaceholders: false,
  multipleStatements: false,
  ...(DB_SOCKET_PATH
    ? { socketPath: DB_SOCKET_PATH }
    : { host: DB_HOST, port: parseInt(DB_PORT, 10) })
};

let pool = null;

/** Public — obtain the pool (must be called after init()). */
export function getPool() {
  if (!pool) throw new Error("DB not initialised. Call initDb() first.");
  return pool;
}

/** Convenience query wrappers. */
export async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}
export async function queryOne(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows[0] || null;
}
export async function execute(sql, params = []) {
  const [result] = await pool.execute(sql, params);
  return result;
}

// ============================================================
//   INIT: create DB if absent, run schema, seed
// ============================================================
export async function initDb() {
  // 1) Connect without a schema to ensure the database exists.
  const bootstrap = await mysql.createConnection(baseConfig);
  await bootstrap.query(
    `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await bootstrap.end();

  // 2) Now create a pool against the database.
  pool = mysql.createPool({ ...baseConfig, database: DB_NAME, waitForConnections: true, connectionLimit: 10 });

  // 3) Schema migration — idempotent DDL.
  await runSchema();

  // 4) Seed if empty.
  await seedIfEmpty();

  console.log(`[db] MySQL connected → ${DB_USER}@${DB_HOST}:${DB_PORT}/${DB_NAME}`);
}

// `params` is optional — DDL never needs it, but a seeding INSERT does.
async function tryExec(sql, params) {
  try { await pool.query(sql, params); }
  catch (e) {
    const code = e?.code || "";
    const ignorable = [
      "ER_DUP_FIELDNAME", "ER_DUP_KEYNAME", "ER_TABLE_EXISTS_ERROR",
      "ER_CANT_DROP_FIELD_OR_KEY", "ER_FK_DUP_NAME", "ER_DUP_CONSTRAINT_NAME"
    ];
    if (ignorable.includes(code)) return;
    // 1060 dup col, 1061 dup key, 1050 table exists, 1091 can't drop FK, 1826 dup FK name, 3822 dup check name
    if ([1060, 1061, 1050, 1091, 1826, 3822].includes(e?.errno)) return;
    console.warn(`[db migrate] ${sql.slice(0, 80)}… → ${code || e?.errno}: ${e.message}`);
    throw e;
  }
}

async function runSchema() {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS teams (
      id            VARCHAR(64)  NOT NULL PRIMARY KEY,
      name          VARCHAR(191) NOT NULL UNIQUE,
      created_at    BIGINT       NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS users (
      id              VARCHAR(64)  NOT NULL PRIMARY KEY,
      email           VARCHAR(191) NOT NULL UNIQUE,
      password_hash   VARCHAR(255) NOT NULL,
      name            VARCHAR(191) NOT NULL,
      role            ENUM('admin','requestor','approver') NOT NULL,
      signature_path  VARCHAR(255) DEFAULT NULL,
      team_id         VARCHAR(64)  DEFAULT NULL,
      created_at      BIGINT       NOT NULL,
      CONSTRAINT fk_users_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS signing_authority (
      user_id  VARCHAR(64) NOT NULL,
      team_id  VARCHAR(64) NOT NULL,
      PRIMARY KEY (user_id, team_id),
      CONSTRAINT fk_sa_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      CONSTRAINT fk_sa_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS requests (
      id                     VARCHAR(64)  NOT NULL PRIMARY KEY,
      requestor_id           VARCHAR(64)  NOT NULL,
      file_name              VARCHAR(255) NOT NULL,
      file_path              VARCHAR(255) NOT NULL,
      file_type              ENUM('pdf','xlsx') NOT NULL,
      target_team_id         VARCHAR(64)  NOT NULL,
      marker_json            TEXT         NOT NULL,
      note                   TEXT,
      status                 ENUM('pending','approved_pending','approved','rejected') NOT NULL,
      created_at             BIGINT       NOT NULL,
      approver_id            VARCHAR(64)  DEFAULT NULL,
      approved_at            BIGINT       DEFAULT NULL,
      finalized_at           BIGINT       DEFAULT NULL,
      rejected_at            BIGINT       DEFAULT NULL,
      reject_reason          TEXT,
      applied_signature_path VARCHAR(255) DEFAULT NULL,
      signed_file_path       VARCHAR(255) DEFAULT NULL,
      INDEX idx_requests_status (status),
      INDEX idx_requests_requestor (requestor_id),
      INDEX idx_requests_team (target_team_id),
      CONSTRAINT fk_req_requestor FOREIGN KEY (requestor_id) REFERENCES users(id),
      CONSTRAINT fk_req_team FOREIGN KEY (target_team_id) REFERENCES teams(id),
      CONSTRAINT fk_req_approver FOREIGN KEY (approver_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS reminders (
      id          INT AUTO_INCREMENT PRIMARY KEY,
      request_id  VARCHAR(64) NOT NULL,
      sent_at     BIGINT NOT NULL,
      INDEX idx_reminders_request (request_id),
      CONSTRAINT fk_rem_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS emails (
      id         INT AUTO_INCREMENT PRIMARY KEY,
      to_email   VARCHAR(191) NOT NULL,
      subject    VARCHAR(500) NOT NULL,
      body       TEXT         NOT NULL,
      template   VARCHAR(64)  NOT NULL,
      sent_at    BIGINT       NOT NULL,
      delivered  TINYINT(1)   NOT NULL DEFAULT 0,
      error      TEXT,
      INDEX idx_emails_sentat (sent_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS request_steps (
      id           VARCHAR(64)  NOT NULL PRIMARY KEY,
      request_id   VARCHAR(64)  NOT NULL,
      step_order   INT          NOT NULL,
      team_id      VARCHAR(64)  NOT NULL,
      status       ENUM('pending','active','done','rejected') NOT NULL DEFAULT 'pending',
      created_at   BIGINT       NOT NULL,
      UNIQUE KEY uq_request_step (request_id, step_order),
      INDEX idx_steps_request (request_id),
      CONSTRAINT fk_steps_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
      CONSTRAINT fk_steps_team FOREIGN KEY (team_id) REFERENCES teams(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS request_step_signers (
      id              VARCHAR(64)  NOT NULL PRIMARY KEY,
      step_id         VARCHAR(64)  NOT NULL,
      signer_order    INT          NOT NULL,
      user_id         VARCHAR(64)  NOT NULL,
      page            INT          NOT NULL DEFAULT 1,
      marker_x        DOUBLE       NOT NULL,
      marker_y        DOUBLE       NOT NULL,
      marker_w        DOUBLE       NOT NULL,
      marker_h        DOUBLE       NOT NULL,
      status          ENUM('pending','signed','rejected') NOT NULL DEFAULT 'pending',
      signed_at       BIGINT       DEFAULT NULL,
      signature_path  VARCHAR(255) DEFAULT NULL,
      INDEX idx_signers_step (step_id),
      INDEX idx_signers_user (user_id),
      CONSTRAINT fk_signers_step FOREIGN KEY (step_id) REFERENCES request_steps(id) ON DELETE CASCADE,
      CONSTRAINT fk_signers_user FOREIGN KEY (user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS registrations (
      id                VARCHAR(64)  NOT NULL PRIMARY KEY,
      name              VARCHAR(191) NOT NULL,
      email             VARCHAR(191) NOT NULL,
      password_hash     VARCHAR(255) NOT NULL,
      team_name         VARCHAR(191) DEFAULT NULL,
      reporting_manager VARCHAR(191) DEFAULT NULL,
      status            ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
      reject_reason     TEXT,
      created_at        BIGINT       NOT NULL,
      decided_at        BIGINT       DEFAULT NULL,
      decided_by        VARCHAR(64)  DEFAULT NULL,
      INDEX idx_registrations_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS password_resets (
      id                 VARCHAR(64)  NOT NULL PRIMARY KEY,
      user_id            VARCHAR(64)  DEFAULT NULL,
      email              VARCHAR(191) NOT NULL,
      new_password_hash  VARCHAR(255) NOT NULL,
      new_password_plain VARCHAR(255) DEFAULT NULL,
      status             ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
      reject_reason      TEXT,
      created_at         BIGINT       NOT NULL,
      decided_at         BIGINT       DEFAULT NULL,
      decided_by         VARCHAR(64)  DEFAULT NULL,
      INDEX idx_pwreset_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    // --- DISABLED: expense feature commented out — expenses table creation ---
    // `CREATE TABLE IF NOT EXISTS expenses (
    //   id              INT AUTO_INCREMENT PRIMARY KEY,
    //   amount          DECIMAL(12,2) NOT NULL,
    //   paid_by         VARCHAR(191)  NOT NULL,
    //   expense_date    DATE          NOT NULL,
    //   repayment_done  TINYINT(1)    NOT NULL DEFAULT 0,
    //   description     VARCHAR(500)  DEFAULT NULL,
    //   created_at      BIGINT        NOT NULL,
    //   INDEX idx_expenses_created (created_at)
    // ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  ];
  for (const s of stmts) await pool.query(s);

  // Idempotent column additions for legacy installs
  await tryExec(`ALTER TABLE requests ADD COLUMN instant_approval TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE requests ADD COLUMN current_step INT NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE requests MODIFY COLUMN marker_json TEXT NULL`);
  await tryExec(`ALTER TABLE requests MODIFY COLUMN target_team_id VARCHAR(64) NULL`);

  // Track the viewer rotation the requestor was using when they placed each signer's
  // marker. Server pre-rotates the signature by this amount so it aligns with the page
  // text in whatever orientation the requestor intended.
  await tryExec(`ALTER TABLE request_step_signers ADD COLUMN rotation INT NOT NULL DEFAULT 0`);

  // Quick Actions: classify each request by type so requestors pick a flow up-front and
  // approvers can filter / batch-approve same-type requests together.
  await tryExec(`ALTER TABLE requests ADD COLUMN request_type VARCHAR(32) NOT NULL DEFAULT 'general'`);

  // Native width/height ratio of the signature image, persisted on upload so the
  // requestor's marker box can snap to that aspect at placement time.
  await tryExec(`ALTER TABLE users ADD COLUMN signature_aspect DOUBLE DEFAULT NULL`);

  // Plaintext copy of the most recent temp password set by the reset / invite
  // / forgot-password flows. Kept ALONGSIDE the bcrypt hash (which is what we
  // actually use for authentication). Visible to admins on the Users page so
  // they can share credentials manually with users who don't have email
  // access. Persists until the next reset on that user.
  // SECURITY NOTE: This is an internal-tool tradeoff. Standard apps never
  // store plaintext passwords. If this code is repurposed for a public
  // product, remove these columns and rely on the email log instead.
  await tryExec(`ALTER TABLE users ADD COLUMN last_temp_password VARCHAR(64) DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD COLUMN last_temp_password_at BIGINT DEFAULT NULL`);

  // oneAccess SSO: mirror the external ITS id + which identity provider owns the
  // account. auth_provider = 'local' (password) or 'oneaccess' (SSO).
  await tryExec(`ALTER TABLE users ADD COLUMN its_id VARCHAR(120) DEFAULT NULL`);
  // Widen its_id for existing DBs: oneAccess sends a numeric ITS for members but an
  // email for system/admin accounts (e.g. admin@onelogin.com), which overflowed 16.
  await tryExec(`ALTER TABLE users MODIFY COLUMN its_id VARCHAR(120) DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD COLUMN auth_provider VARCHAR(16) NOT NULL DEFAULT 'local'`);
  await tryExec(`ALTER TABLE users ADD INDEX idx_users_its_id (its_id)`);
  // Raw department string as sent by oneAccess (e.g. "IT"). Resolved to a team on
  // login; kept for audit + re-mapping. Locally-created users may leave it null.
  await tryExec(`ALTER TABLE users ADD COLUMN department VARCHAR(120) DEFAULT NULL`);
  // oneAccess community identifiers (reference only — not used for routing).
  await tryExec(`ALTER TABLE users ADD COLUMN jamaat VARCHAR(120) DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD COLUMN jamiaat VARCHAR(120) DEFAULT NULL`);

  // Allow user deletion: make user-referencing columns nullable + change FKs to ON DELETE SET NULL.
  // Each ALTER is independent and idempotent (tryExec swallows "duplicate"/"unknown FK" errors).
  await tryExec(`ALTER TABLE requests MODIFY COLUMN requestor_id VARCHAR(64) NULL`);
  await tryExec(`ALTER TABLE request_step_signers MODIFY COLUMN user_id VARCHAR(64) NULL`);

  // Drop existing strict FKs (errors are ignored if FK was already replaced)
  await tryExec(`ALTER TABLE requests DROP FOREIGN KEY fk_req_requestor`);
  await tryExec(`ALTER TABLE requests DROP FOREIGN KEY fk_req_approver`);
  await tryExec(`ALTER TABLE request_step_signers DROP FOREIGN KEY fk_signers_user`);

  // Re-add with ON DELETE SET NULL
  await tryExec(`ALTER TABLE requests ADD CONSTRAINT fk_req_requestor FOREIGN KEY (requestor_id) REFERENCES users(id) ON DELETE SET NULL`);
  await tryExec(`ALTER TABLE requests ADD CONSTRAINT fk_req_approver FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE SET NULL`);
  await tryExec(`ALTER TABLE request_step_signers ADD CONSTRAINT fk_signers_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL`);

  // Self-registration: carry the applicant's typed context onto the approved user.
  await tryExec(`ALTER TABLE users ADD COLUMN reporting_manager VARCHAR(191) DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD COLUMN requested_team VARCHAR(191) DEFAULT NULL`);

  // Direct (person-to-person) requests: a step has no team.
  await tryExec(`ALTER TABLE request_steps MODIFY COLUMN team_id VARCHAR(64) NULL`);

  // Admin-visible credential for self-registered users: keep the chosen password
  // in plaintext (like the temp passwords), so it can be carried onto the user at approval.
  await tryExec(`ALTER TABLE registrations ADD COLUMN password_plain VARCHAR(255) DEFAULT NULL`);

  // Placeable date fields that fill with a signer's ACTUAL signing date.
  //  - per-signer date fields for direct / workflow requests (JSON [{page,x,y,w,h}])
  //  - the team-approver's date fields for the legacy single/team path (stored on the request)
  await tryExec(`ALTER TABLE request_step_signers ADD COLUMN date_fields_json TEXT NULL`);
  // A signer may have MORE THAN ONE signature box on the document (multiple
  // signatures from the same person). boxes_json holds the full list; the legacy
  // marker_x/y/w/h columns keep the first box for back-compat. Null => single box.
  await tryExec(`ALTER TABLE request_step_signers ADD COLUMN boxes_json TEXT NULL`);
  await tryExec(`ALTER TABLE requests ADD COLUMN signer_date_fields_json TEXT NULL`);

  // Requestor can withdraw a still-pending request ('withdrawn' status + timestamp).
  // 'changes_requested' (HQHB): an approver sent it back with recommendations; it
  // sits with the requestor until they resubmit. Appended last so existing rows
  // keep their values.
  await tryExec(`ALTER TABLE requests MODIFY COLUMN status ENUM('pending','approved_pending','approved','rejected','withdrawn','changes_requested') NOT NULL`);
  await tryExec(`ALTER TABLE requests ADD COLUMN withdrawn_at BIGINT DEFAULT NULL`);
  // Retention by request type (HQHB, retention.js): the period stamped at
  // creation (NULL = kept indefinitely), when the requestor was sent their copy,
  // and when the files were removed. The row itself is never deleted.
  await tryExec(`ALTER TABLE requests ADD COLUMN retention_days INT NULL`);
  await tryExec(`ALTER TABLE requests ADD COLUMN retention_notified_at BIGINT NULL`);
  await tryExec(`ALTER TABLE requests ADD COLUMN files_purged_at BIGINT NULL`);

  // Optional voice note recorded by the approver when rejecting.
  await tryExec(`ALTER TABLE requests ADD COLUMN reject_voice_path VARCHAR(255) DEFAULT NULL`);

  // Per-user toggle: receive workflow emails or not (in-app always arrives).
  await tryExec(`ALTER TABLE users ADD COLUMN email_notifications TINYINT(1) NOT NULL DEFAULT 1`);

  // High-contrast (inverted) display for low-vision users. The ADMIN grants
  // access per user (dark_mode_allowed); the user then flips it on or off
  // (dark_mode_on), and the choice follows them across phone and web.
  await tryExec(`ALTER TABLE users ADD COLUMN dark_mode_allowed TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE users ADD COLUMN dark_mode_on TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE users ADD COLUMN dark_mode_variant VARCHAR(16) NOT NULL DEFAULT 'invert'`);

  // A user may keep several signatures (e.g. official + initials), each with a
  // label the approver picks from at signing time. users.signature_path stays
  // the DEFAULT and is kept in sync, so every legacy path — stamping, previews,
  // self-sign — keeps working unchanged; this table adds the named alternatives.
  await tryExec(`CREATE TABLE IF NOT EXISTS user_signatures (
    id         VARCHAR(64)  NOT NULL PRIMARY KEY,
    user_id    VARCHAR(64)  NOT NULL,
    label      VARCHAR(60)  NOT NULL,
    file_path  VARCHAR(255) NOT NULL,
    aspect     DOUBLE       DEFAULT NULL,
    is_default TINYINT(1)   NOT NULL DEFAULT 0,
    created_at BIGINT       NOT NULL,
    INDEX idx_us_user (user_id),
    CONSTRAINT fk_us_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Signatures uploaded before background removal existed have their paper baked
  // into the stored PNG, so they stamp as an opaque rectangle of someone's
  // notebook. They are cleaned once, on their owner's next sign-in.
  //   bg_cleaned    — processed (cleaned, or inspected and found already clean)
  //   original_path — the pre-clean file, kept so the change is reversible
  //   bg_cleaned_at — when it happened; with original_path this IS the audit trail
  await tryExec(`ALTER TABLE user_signatures ADD COLUMN bg_cleaned TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE user_signatures ADD COLUMN original_path VARCHAR(255) DEFAULT NULL`);
  await tryExec(`ALTER TABLE user_signatures ADD COLUMN bg_cleaned_at BIGINT DEFAULT NULL`);

  // ---------- confidential documents ----------
  // The file is stored encrypted (see confidential.js) and the IT Admin is
  // locked out in code. Viewing needs a fresh emailed code and lasts 60s.
  await tryExec(`ALTER TABLE requests ADD COLUMN confidential TINYINT(1) NOT NULL DEFAULT 0`);

  // An issued unlock code and, once used, the short window it opened. The code
  // itself is never stored — only its bcrypt hash.
  await tryExec(`CREATE TABLE IF NOT EXISTS confidential_unlocks (
    id              VARCHAR(64)  NOT NULL PRIMARY KEY,
    request_id      VARCHAR(64)  NOT NULL,
    user_id         VARCHAR(64)  NOT NULL,
    code_hash       VARCHAR(255) NOT NULL,
    issued_at       BIGINT       NOT NULL,
    code_expires_at BIGINT       NOT NULL,
    consumed_at     BIGINT       DEFAULT NULL,
    window_ends_at  BIGINT       DEFAULT NULL,
    attempts        INT          NOT NULL DEFAULT 0,
    INDEX idx_cu_req_user (request_id, user_id),
    CONSTRAINT fk_cu_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
    CONSTRAINT fk_cu_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Who opened what, and when. Records the ACT of access only — never content.
  await tryExec(`CREATE TABLE IF NOT EXISTS confidential_access_log (
    id         INT AUTO_INCREMENT PRIMARY KEY,
    request_id VARCHAR(64) NOT NULL,
    user_id    VARCHAR(64) NOT NULL,
    action     VARCHAR(24) NOT NULL,
    at         BIGINT      NOT NULL,
    ip         VARCHAR(64) DEFAULT NULL,
    INDEX idx_cal_request (request_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // ---------- "Send for Shz Saab Approval" — WAQF HOD tracking board ----------
  // A requestor forwards one of their OWN fully-signed documents to the HOD
  // (Shz Saab) for visibility. View-only: the HOD sees WHAT was sent and WHEN.
  // One forward per document, so request_id is unique. WAQF-only in the routes.
  await tryExec(`CREATE TABLE IF NOT EXISTS shz_forwards (
    id            VARCHAR(64)  NOT NULL PRIMARY KEY,
    request_id    VARCHAR(64)  NOT NULL UNIQUE,
    requestor_id  VARCHAR(64)  NOT NULL,
    comment       TEXT         DEFAULT NULL,
    forwarded_at  BIGINT       NOT NULL,
    org_id        VARCHAR(32)  NOT NULL,
    INDEX idx_shz_org (org_id),
    CONSTRAINT fk_shz_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
    CONSTRAINT fk_shz_requestor FOREIGN KEY (requestor_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // The Manzuri (Shz Saab's approval) coming back: when the requestor marked it
  // received, and the copy they uploaded — optional, and may come later.
  await tryExec(`ALTER TABLE shz_forwards ADD COLUMN manzuri_received_at BIGINT NULL`);
  await tryExec(`ALTER TABLE shz_forwards ADD COLUMN manzuri_note TEXT NULL`);
  await tryExec(`ALTER TABLE shz_forwards ADD COLUMN manzuri_file_path VARCHAR(255) NULL`);
  await tryExec(`ALTER TABLE shz_forwards ADD COLUMN manzuri_file_name VARCHAR(255) NULL`);
  await tryExec(`ALTER TABLE shz_forwards ADD COLUMN manzuri_file_type VARCHAR(16) NULL`);
  await tryExec(`ALTER TABLE shz_forwards ADD COLUMN manzuri_uploaded_at BIGINT NULL`);

  // Supporting documents that ride along with a request but are never signed.
  // A batch where only one document needs a signature sends the rest as these:
  // the approver reads them to decide, and the signed artefact stays exactly
  // the document they agreed to sign. Confidentiality is copied from the parent
  // request at upload — a confidential request must not leak through its
  // attachments. HQHB-only in the routes.
  await tryExec(`CREATE TABLE IF NOT EXISTS request_attachments (
    id           VARCHAR(64)  NOT NULL PRIMARY KEY,
    request_id   VARCHAR(64)  NOT NULL,
    file_name    VARCHAR(255) NOT NULL,
    file_path    VARCHAR(255) NOT NULL,
    file_type    ENUM('pdf','xlsx') NOT NULL,
    file_size    BIGINT       NOT NULL DEFAULT 0,
    confidential TINYINT(1)   NOT NULL DEFAULT 0,
    uploaded_by  VARCHAR(64)  NOT NULL,
    uploaded_at  BIGINT       NOT NULL,
    sort_order   INT          NOT NULL DEFAULT 1,
    INDEX idx_ra_request (request_id),
    CONSTRAINT fk_ra_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
    CONSTRAINT fk_ra_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Where a supporting document sits relative to the document being signed, as
  // the requestor arranged them: negative renders before it, positive after.
  await tryExec(`ALTER TABLE request_attachments ADD COLUMN sort_order INT NOT NULL DEFAULT 1`);

  // ---------- Recommend changes (HQHB) ----------
  // A supporting document may need a signature: the requestor places box(es) and
  // the approval that approves the main document stamps it too.
  await tryExec(`ALTER TABLE request_attachments ADD COLUMN needs_signature TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE request_attachments ADD COLUMN boxes_json TEXT NULL`);
  await tryExec(`ALTER TABLE request_attachments ADD COLUMN signed_file_path VARCHAR(255) NULL`);
  await tryExec(`ALTER TABLE request_attachments ADD COLUMN signed_at BIGINT NULL`);
  await tryExec(`ALTER TABLE request_attachments ADD COLUMN signed_by VARCHAR(64) NULL`);

  // One row per round of "please change this": who asked, what, when, and how
  // the requestor answered. The request's own status says where it sits now;
  // this keeps the conversation.
  await tryExec(`CREATE TABLE IF NOT EXISTS request_recommendations (
    id                VARCHAR(64)  NOT NULL PRIMARY KEY,
    request_id        VARCHAR(64)  NOT NULL,
    round             INT          NOT NULL,
    requested_by      VARCHAR(64)  NOT NULL,
    requested_at      BIGINT       NOT NULL,
    recommendation    TEXT         NOT NULL,
    resubmitted_at    BIGINT       NULL,
    reply             TEXT         NULL,
    document_replaced TINYINT(1)   NOT NULL DEFAULT 0,
    INDEX idx_rr_request (request_id),
    CONSTRAINT fk_rr_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // "What's new": which feature videos each user has already been shown, so a
  // video plays once per user however many devices they sign in from. The
  // feature catalogue itself ships with the client; only the ids live here.
  await tryExec(`CREATE TABLE IF NOT EXISTS feature_views (
    user_id    VARCHAR(64) NOT NULL,
    feature_id VARCHAR(64) NOT NULL,
    seen_at    BIGINT      NOT NULL,
    PRIMARY KEY (user_id, feature_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Saved workflow templates: a requestor's reusable routing (steps + signers).
  // Box placements are per-document, so only the ROUTE is stored; the requestor
  // attaches a document and places boxes each time they use it.
  await tryExec(`CREATE TABLE IF NOT EXISTS workflow_templates (
    id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    owner_id    VARCHAR(64)  NOT NULL,
    name        VARCHAR(120) NOT NULL,
    steps_json  TEXT         NOT NULL,
    created_at  BIGINT       NOT NULL,
    updated_at  BIGINT       NOT NULL,
    INDEX idx_wft_owner (owner_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // In-app notification centre — one row per workflow event per recipient.
  await tryExec(`CREATE TABLE IF NOT EXISTS notifications (
    id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    user_id     VARCHAR(64)  NOT NULL,
    type        VARCHAR(32)  NOT NULL,
    title       VARCHAR(255) NOT NULL,
    body        VARCHAR(500) DEFAULT NULL,
    request_id  VARCHAR(64)  DEFAULT NULL,
    created_at  BIGINT       NOT NULL,
    read_at     BIGINT       DEFAULT NULL,
    INDEX idx_notifications_user (user_id, read_at),
    INDEX idx_notifications_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Issues and improvement ideas reported from inside the app. The report is
  // emailed the moment it arrives; this table is the record, so nothing is lost
  // when an email bounces, and so the same person cannot flood the inbox — the
  // route counts recent rows to decide that.
  //
  // The reporter's name, email and role are copied in rather than joined from
  // users: a report should still read correctly after that account is renamed,
  // deactivated or merged into another.
  await tryExec(`CREATE TABLE IF NOT EXISTS issue_reports (
    id             VARCHAR(64)   NOT NULL PRIMARY KEY,
    org_id         VARCHAR(32)   DEFAULT NULL,
    user_id        VARCHAR(64)   DEFAULT NULL,
    reporter_name  VARCHAR(255)  DEFAULT NULL,
    reporter_email VARCHAR(255)  DEFAULT NULL,
    reporter_role  VARCHAR(32)   DEFAULT NULL,
    category       VARCHAR(16)   NOT NULL DEFAULT 'issue',
    message        TEXT          NOT NULL,
    page           VARCHAR(255)  DEFAULT NULL,
    user_agent     VARCHAR(500)  DEFAULT NULL,
    created_at     BIGINT        NOT NULL,
    emailed_to     VARCHAR(255)  DEFAULT NULL,
    emailed        TINYINT(1)    NOT NULL DEFAULT 0,
    INDEX idx_issue_reports_created (created_at),
    INDEX idx_issue_reports_user (user_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Personal folders for finished documents. Filing is PER PERSON: the same
  // document appears in the requestor's list and in each signer's, and one
  // person's tidying must not rearrange anyone else's screen — so placement
  // lives in folder_items keyed by (user, request), not on the request.
  //
  // The primary key on folder_items is what makes "one folder per document"
  // a rule the database keeps, not one the screen remembers to follow. The
  // cascades do the housekeeping: delete a folder and its documents fall back
  // into the main list; delete a document or a user and the placements go.
  await tryExec(`CREATE TABLE IF NOT EXISTS folders (
    id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    user_id     VARCHAR(64)  NOT NULL,
    org_id      VARCHAR(32)  DEFAULT NULL,
    name        VARCHAR(60)  NOT NULL,
    created_at  BIGINT       NOT NULL,
    UNIQUE KEY uq_folders_user_name (user_id, name),
    INDEX idx_folders_user (user_id),
    CONSTRAINT fk_folders_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await tryExec(`CREATE TABLE IF NOT EXISTS folder_items (
    user_id     VARCHAR(64)  NOT NULL,
    request_id  VARCHAR(64)  NOT NULL,
    folder_id   VARCHAR(64)  NOT NULL,
    added_at    BIGINT       NOT NULL,
    PRIMARY KEY (user_id, request_id),
    INDEX idx_folder_items_folder (folder_id),
    CONSTRAINT fk_folder_items_user    FOREIGN KEY (user_id)    REFERENCES users(id)    ON DELETE CASCADE,
    CONSTRAINT fk_folder_items_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
    CONSTRAINT fk_folder_items_folder  FOREIGN KEY (folder_id)  REFERENCES folders(id)  ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // --- executive-assistant document flow (HQHB) ------------------------------
  // An assistant keeps boards of stages and moves documents through them. A
  // stage may call for an executive's signature, in which case entering it
  // raises an ordinary request (ea_documents.request_id). Every move is one
  // ea_movements row; the dashboard's "how long did it sit where" is computed
  // from those rows and nothing else. Everything is scoped to the owning
  // assistant. See docs/superpowers/specs/2026-09-29-ea-document-flow-design.md.
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_boards (
    id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    owner_id    VARCHAR(64)  NOT NULL,
    org_id      VARCHAR(32)  DEFAULT NULL,
    name        VARCHAR(60)  NOT NULL,
    created_at  BIGINT       NOT NULL,
    UNIQUE KEY uq_ea_board_name (owner_id, name),
    INDEX idx_ea_boards_owner (owner_id),
    CONSTRAINT fk_ea_boards_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_stages (
    id                  VARCHAR(64)  NOT NULL PRIMARY KEY,
    board_id            VARCHAR(64)  NOT NULL,
    name                VARCHAR(60)  NOT NULL,
    position            INT          NOT NULL,
    requires_signature  TINYINT(1)   NOT NULL DEFAULT 0,
    signer_id           VARCHAR(64)  DEFAULT NULL,
    created_at          BIGINT       NOT NULL,
    UNIQUE KEY uq_ea_stage_name (board_id, name),
    INDEX idx_ea_stages_board (board_id, position),
    CONSTRAINT fk_ea_stages_board  FOREIGN KEY (board_id)  REFERENCES ea_boards(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_stages_signer FOREIGN KEY (signer_id) REFERENCES users(id)     ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_documents (
    id                VARCHAR(64)   NOT NULL PRIMARY KEY,
    board_id          VARCHAR(64)   NOT NULL,
    stage_id          VARCHAR(64)   NOT NULL,
    title             VARCHAR(120)  NOT NULL,
    note              TEXT,
    file_name         VARCHAR(255)  NOT NULL,
    file_path         VARCHAR(255)  NOT NULL,
    file_type         ENUM('pdf','xlsx') NOT NULL,
    request_id        VARCHAR(64)   DEFAULT NULL,
    created_by        VARCHAR(64)   NOT NULL,
    created_at        BIGINT        NOT NULL,
    entered_stage_at  BIGINT        NOT NULL,
    completed_at      BIGINT        DEFAULT NULL,
    INDEX idx_ea_documents_board (board_id, stage_id),
    CONSTRAINT fk_ea_documents_board   FOREIGN KEY (board_id)   REFERENCES ea_boards(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_documents_stage   FOREIGN KEY (stage_id)   REFERENCES ea_stages(id) ON DELETE RESTRICT,
    CONSTRAINT fk_ea_documents_request FOREIGN KEY (request_id) REFERENCES requests(id)  ON DELETE SET NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_movements (
    id             VARCHAR(64)  NOT NULL PRIMARY KEY,
    document_id    VARCHAR(64)  NOT NULL,
    from_stage_id  VARCHAR(64)  DEFAULT NULL,
    to_stage_id    VARCHAR(64)  NOT NULL,
    moved_at       BIGINT       NOT NULL,
    moved_by       VARCHAR(64)  NOT NULL,
    request_id     VARCHAR(64)  DEFAULT NULL,
    INDEX idx_ea_movements_doc (document_id, moved_at),
    CONSTRAINT fk_ea_movements_doc FOREIGN KEY (document_id) REFERENCES ea_documents(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Created HERE, before any ALTER below touches it (2026-11-30). It used to be
  // created further down, after its ALTERs: harmless on a box that already had
  // the table, fatal on a fresh database (UAT, wiped in September) — tryExec does
  // not ignore ER_NO_SUCH_TABLE, so the server refused to start.
  // A CC stage tells someone to LOOK at a document. They are not a signer, so
  // there is no request to hang this on: notified_at is when they were told,
  // viewed_at when they actually opened it — which is the only thing that makes
  // "for information" reportable rather than hopeful. One row per PERSON per
  // stage, so a document copied to five people is five separate answers to
  // "did they read it".
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_cc_notices (
    id           VARCHAR(64)  NOT NULL PRIMARY KEY,
    document_id  VARCHAR(64)  NOT NULL,
    stage_id     VARCHAR(64)  NOT NULL,
    user_id      VARCHAR(64)  NOT NULL,
    notified_at  BIGINT       NOT NULL,
    viewed_at    BIGINT       DEFAULT NULL,
    UNIQUE KEY uq_ea_cc (document_id, stage_id, user_id),
    INDEX idx_ea_cc_user (user_id, notified_at),
    CONSTRAINT fk_ea_cc_doc   FOREIGN KEY (document_id) REFERENCES ea_documents(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_cc_stage FOREIGN KEY (stage_id)    REFERENCES ea_stages(id)    ON DELETE CASCADE,
    CONSTRAINT fk_ea_cc_user  FOREIGN KEY (user_id)     REFERENCES users(id)        ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // What a stage ASKS OF someone, rather than only whether it wants a signature.
  //   plain      — a holding step; nobody is asked for anything
  //   signature  — raises a request to signer_id, and the card cannot leave until signed
  //   cc         — signer_id is shown the document FOR INFORMATION; they never sign
  //                and the card is free to move on
  //
  // stage_kind is the single source of truth. requires_signature is kept beside
  // it for one reason only: a server running the previous build during a deploy
  // reads that column, and must not mistake a CC stage for a signature stage.
  // It is written in exactly one place (signatureSettings in ea-flow.js) so the
  // two cannot drift, and stage_kind wins wherever they ever disagreed.
  await tryExec("ALTER TABLE ea_stages ADD COLUMN stage_kind ENUM('plain','signature','cc') NOT NULL DEFAULT 'plain'");
  // Backfill once, for the stages that existed before kinds did. Guarded on
  // 'plain' so a stage later changed by hand is never dragged back.
  await tryExec("UPDATE ea_stages SET stage_kind = 'signature' WHERE requires_signature = 1 AND stage_kind = 'plain'");
  // A fourth kind: a step whose whole job is to approve. Arriving there marks
  // the paper Approved and records the moment — nobody is asked for anything,
  // no request is raised, and nothing whatever is drawn onto the document.
  // Widening the ENUM is a separate statement from creating it, so a database
  // that already has the column gets the new value too.
  //
  // A fifth kind: read and sign off. The named person must open the document
  // and say they have read it, and that is recorded against them by name — but
  // nothing is drawn onto the paper and nothing is stamped on the card. It sits
  // between CC (shown it, never asked) and approval (marks the paper Approved).
  //
  // ONE statement, always the full list. These ran as two — first the four
  // kinds, then the five — and every start-up therefore NARROWED the column
  // before widening it again. With a 'review' stage in the table MySQL refuses
  // the narrowing ("Data truncated for column 'stage_kind'"), the error is not
  // one tryExec forgives, and the server did not start: the first flow given a
  // "Gives concern" step would have taken the box down at its next restart.
  // Never list fewer values here than the column already holds.
  await tryExec("ALTER TABLE ea_stages MODIFY COLUMN stage_kind ENUM('plain','signature','cc','approval','review') NOT NULL DEFAULT 'plain'");

  // Whether the person a stage names is emailed when a card arrives. On by
  // default, because that is how every stage behaved before the switch existed
  // — a new column must not silently stop existing boards notifying anyone.
  await tryExec("ALTER TABLE ea_stages ADD COLUMN notify_holder TINYINT(1) NOT NULL DEFAULT 1");

  // When the person a review or approval stage names said they had done it.
  // NULL means still waiting. Lives on the notice because that is already the
  // row that says "this person was asked about this document".
  await tryExec("ALTER TABLE ea_cc_notices ADD COLUMN signed_off_at BIGINT DEFAULT NULL");

  // The stages a card jumped straight over on its way here, as a JSON array of
  // stage ids. A skipped stage is otherwise indistinguishable from one the card
  // has not reached yet — both simply have no movement row — and the report
  // needs to tell a deliberate skip from work still to come.
  await tryExec("ALTER TABLE ea_movements ADD COLUMN skipped_stage_ids TEXT DEFAULT NULL");

  // Signature boxes placed BEFORE the card reaches the stage that needs them,
  // as { stageId: [box, …] }. An assistant preparing a paper that three people
  // must sign wants to lay out all three boxes once, on one view of the page,
  // and see them together — rather than being asked for one box at a time, days
  // apart, with no sight of where the others went.
  //
  // A plan, not a promise: the stage still raises its own request in its own
  // turn, and the boxes are simply already known by then.
  await tryExec("ALTER TABLE ea_documents ADD COLUMN planned_boxes_json TEXT DEFAULT NULL");
  // A card put on a board from "Files for Senior Executive Management": the
  // employee's own request it tracks. That request still goes to the executive
  // exactly as before; the card follows it (2026-10-31).
  await tryExec("ALTER TABLE ea_documents ADD COLUMN source_request_id VARCHAR(64) DEFAULT NULL");
  await tryExec("ALTER TABLE ea_documents ADD INDEX idx_ea_documents_source (source_request_id)");

  // Nudging someone who has not opened a document they were copied on. Kept on
  // the notice rather than in the `reminders` table, which hangs off a
  // request_id — a CC notice deliberately has no request behind it.
  await tryExec("ALTER TABLE ea_cc_notices ADD COLUMN reminded_at BIGINT DEFAULT NULL");
  await tryExec("ALTER TABLE ea_cc_notices ADD COLUMN reminder_count INT NOT NULL DEFAULT 0");

  // Where the ask came from. A CC STAGE copies everyone who passes through it;
  // a one-off REVIEW is somebody deciding that this particular paper needs
  // another pair of eyes. Same notice, same access, same reminders — but told
  // apart, so "did the CC stage work" is not quietly inflated by one-off sends.
  await tryExec("ALTER TABLE ea_cc_notices ADD COLUMN source ENUM('stage','adhoc') NOT NULL DEFAULT 'stage'");
  // A one-off review belongs to the DOCUMENT, not to whichever stage it
  // happened to be sitting on, so it survives the card moving on. Hence a
  // nullable stage_id. MySQL treats NULLs as distinct in a unique key, so the
  // ON DUPLICATE KEY refresh no longer catches a repeated ad-hoc send to the
  // same person — that is deduplicated in code instead, in sendForReview.
  await tryExec("ALTER TABLE ea_cc_notices MODIFY COLUMN stage_id VARCHAR(64) NULL");

  // Who a CC stage copies. A list, not a column: a paper is routinely shown to
  // several people at once, and signer_id can only ever hold one. It stays the
  // single SIGNER of a signature stage, which really is one person — a request
  // has one signer — so the two are deliberately not the same field.
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_stage_cc (
    stage_id  VARCHAR(64) NOT NULL,
    user_id   VARCHAR(64) NOT NULL,
    PRIMARY KEY (stage_id, user_id),
    INDEX idx_ea_stage_cc_user (user_id),
    CONSTRAINT fk_ea_stage_cc_stage FOREIGN KEY (stage_id) REFERENCES ea_stages(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_stage_cc_user  FOREIGN KEY (user_id)  REFERENCES users(id)     ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // CC stages made while a stage could only name one person keep that person.
  await tryExec(`INSERT IGNORE INTO ea_stage_cc (stage_id, user_id)
    SELECT id, signer_id FROM ea_stages WHERE stage_kind = 'cc' AND signer_id IS NOT NULL`);

  // "Tell Executive Management when a document reaches this stage" (owner,
  // 2026-11-24). Any stage kind may carry it — the assistant typically sets it
  // on the LAST stage, so arriving there tells the chosen executives that the
  // document is complete. A switch plus a list, like a CC stage's readers, but
  // separate from them: it says "this is finished", not "please read this".
  await tryExec("ALTER TABLE ea_stages ADD COLUMN notify_management TINYINT(1) NOT NULL DEFAULT 0");
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_stage_management (
    stage_id  VARCHAR(64) NOT NULL,
    user_id   VARCHAR(64) NOT NULL,
    PRIMARY KEY (stage_id, user_id),
    INDEX idx_ea_stage_mgmt_user (user_id),
    CONSTRAINT fk_ea_stage_mgmt_stage FOREIGN KEY (stage_id) REFERENCES ea_stages(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_stage_mgmt_user  FOREIGN KEY (user_id)  REFERENCES users(id)     ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // The executive told is given a notice like any reader — it is what puts the
  // document in their "For your information" list and lets them open it — told
  // apart by its source so CC and review figures are not inflated by it. Its own
  // statement: widening an ENUM is a MODIFY, and the ADD earlier is a no-op on a
  // box that already has the column.
  await tryExec("ALTER TABLE ea_cc_notices MODIFY COLUMN source ENUM('stage','adhoc','completion') NOT NULL DEFAULT 'stage'");

  // "This paper was approved here, at this moment." A record the assistant
  // makes, not a signature: the approval itself may have happened in a meeting,
  // on paper or over the phone, and the board is where it gets written down.
  //
  // One row per (document, stage), so a card carries its whole approval trail
  // as it travels — the next stage can see that the one before approved it, and
  // when. Approving a stage the card has come back to refreshes that stage's
  // own stamp rather than adding a second one.
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_approvals (
    id           VARCHAR(64)  NOT NULL PRIMARY KEY,
    document_id  VARCHAR(64)  NOT NULL,
    stage_id     VARCHAR(64)  NOT NULL,
    approved_at  BIGINT       NOT NULL,
    approved_by  VARCHAR(64)  NOT NULL,
    UNIQUE KEY uq_ea_approval (document_id, stage_id),
    INDEX idx_ea_approval_doc (document_id, approved_at),
    CONSTRAINT fk_ea_appr_doc   FOREIGN KEY (document_id) REFERENCES ea_documents(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_appr_stage FOREIGN KEY (stage_id)    REFERENCES ea_stages(id)    ON DELETE CASCADE,
    CONSTRAINT fk_ea_appr_user  FOREIGN KEY (approved_by) REFERENCES users(id)        ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // A route for each document (owner, 2026-12-22): what a stage does for ONE
  // paper — sign, concern, approve, inform or skip — and who does it. A row
  // exists only where the assistant changed the stage's usual setting. CREATE
  // only, after both parent tables exist (fresh-DB ordering).
  await tryExec(`CREATE TABLE IF NOT EXISTS ea_document_route (
    document_id  VARCHAR(64)  NOT NULL,
    stage_id     VARCHAR(64)  NOT NULL,
    action       ENUM('hold','sign','concern','approve','inform','skip') NOT NULL,
    person_id    VARCHAR(64)  NULL,
    people_json  TEXT         NULL,
    updated_at   BIGINT       NOT NULL,
    updated_by   VARCHAR(64)  NOT NULL,
    PRIMARY KEY (document_id, stage_id),
    CONSTRAINT fk_ea_route_doc   FOREIGN KEY (document_id) REFERENCES ea_documents(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_route_stage FOREIGN KEY (stage_id)    REFERENCES ea_stages(id)    ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Screenshots and screen recordings attached to a report. A JSON list rather
  // than a table of its own: they are only ever read with their report, never
  // queried across reports, and a report without its attachments is not a thing
  // we ever want. Each entry is { stored, name, type, size }.
  await tryExec("ALTER TABLE issue_reports ADD COLUMN attachments_json TEXT DEFAULT NULL");

  // --- oneAccess identity reconciliation ------------------------------------
  // A person can end up with a local @hqhb.in account AND a separate oneAccess
  // account (different email). We reconcile by ITS: the @hqhb.in account is the
  // keeper, the other's data is migrated onto it, then the duplicate is
  // DEACTIVATED (reversible) — never hard-deleted. active=0 hides it from login
  // and every picker; merged_into points at the survivor; user_merges records
  // exactly what moved. secondary_email lets the surviving account still be
  // found by the person's oneAccess (e.g. gmail) address without that address
  // displacing their primary work email.
  await tryExec(`ALTER TABLE users ADD COLUMN active TINYINT(1) NOT NULL DEFAULT 1`);
  await tryExec(`ALTER TABLE users ADD COLUMN secondary_email VARCHAR(191) DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD COLUMN merged_into VARCHAR(64) DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD COLUMN deactivated_at BIGINT DEFAULT NULL`);
  await tryExec(`ALTER TABLE users ADD INDEX idx_users_secondary_email (secondary_email)`);

  // oneAccess users confirm their WORK email on first sign-in — it becomes the
  // primary address used for every notification. DEFAULT 1 grandfathers every
  // existing account at add-time (they're never prompted); only brand-new
  // oneAccess sign-ins are inserted with 0, which is what triggers the prompt.
  await tryExec(`ALTER TABLE users ADD COLUMN work_email_set TINYINT(1) NOT NULL DEFAULT 1`);
  await tryExec(`CREATE TABLE IF NOT EXISTS user_merges (
    id             INT AUTO_INCREMENT PRIMARY KEY,
    survivor_id    VARCHAR(64)  NOT NULL,
    survivor_email VARCHAR(191) NOT NULL,
    merged_id      VARCHAR(64)  NOT NULL,
    merged_email   VARCHAR(191) NOT NULL,
    its_id         VARCHAR(120) DEFAULT NULL,
    moved_json     TEXT         NULL,
    performed_by   VARCHAR(64)  DEFAULT NULL,
    created_at     BIGINT       NOT NULL,
    INDEX idx_user_merges_survivor (survivor_id),
    INDEX idx_user_merges_merged (merged_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // oneAccess accounts are never admins — admin access is via the local
  // email/password login only. Downgrade any oneAccess-provider admin (e.g. an SSO
  // super-admin auto-promoted under the earlier rule) to requestor so it signs in
  // as a normal user; the admin role stays on the local account (it@hqhb.in).
  // Idempotent: updates 0 rows once none remain. Guarded so a transient error
  // never blocks boot.
  try { await pool.query("UPDATE users SET role = 'requestor' WHERE auth_provider = 'oneaccess' AND role = 'admin'"); }
  catch { /* users table shape not ready on a brand-new schema — next boot applies it */ }

  // Self-service password reset via a one-time email code (no admin approval).
  await tryExec(`CREATE TABLE IF NOT EXISTS password_otps (
    id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    email       VARCHAR(191) NOT NULL,
    otp_hash    VARCHAR(255) NOT NULL,
    expires_at  BIGINT       NOT NULL,
    attempts    INT          NOT NULL DEFAULT 0,
    used        TINYINT(1)   NOT NULL DEFAULT 0,
    created_at  BIGINT       NOT NULL,
    INDEX idx_password_otps_email (email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // WebAuthn / passkeys — biometric sign-in on a trusted device. We store ONLY a
  // public key + signature counter per enrolled device; never any biometric data.
  await tryExec(`CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id           VARCHAR(64)  NOT NULL PRIMARY KEY,
    user_id      VARCHAR(64)  NOT NULL,
    cred_id      VARCHAR(255) NOT NULL,
    public_key   TEXT         NOT NULL,
    counter      BIGINT       NOT NULL DEFAULT 0,
    transports   VARCHAR(255) DEFAULT NULL,
    device_label VARCHAR(120) DEFAULT NULL,
    created_at   BIGINT       NOT NULL,
    UNIQUE KEY uq_webauthn_cred (cred_id),
    INDEX idx_webauthn_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await tryExec(`CREATE TABLE IF NOT EXISTS webauthn_challenges (
    id          VARCHAR(64)  NOT NULL PRIMARY KEY,
    purpose     VARCHAR(16)  NOT NULL,
    user_id     VARCHAR(64)  DEFAULT NULL,
    challenge   VARCHAR(400) NOT NULL,
    expires_at  BIGINT       NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // --- Executive Assistant ---------------------------------------------------
  // Two new roles: 'executive' (a senior Approver — same signing/routing flow)
  // and 'executive_assistant' (acts on behalf of one or more executives). The
  // enum widening is additive: every existing role value stays valid, so a code
  // revert leaves the column fine. executive_assistants maps an assistant to an
  // executive and carries that link's delegation settings — can_approve (the
  // executive's standing on/off switch) and signature_source (whose signature is
  // stamped when the assistant signs). ON DELETE CASCADE cleans links when either
  // user is removed.
  await tryExec(`ALTER TABLE users MODIFY COLUMN role ENUM('admin','requestor','approver','executive','executive_assistant') NOT NULL`);
  await tryExec(`CREATE TABLE IF NOT EXISTS executive_assistants (
    id               VARCHAR(64)  NOT NULL PRIMARY KEY,
    executive_id     VARCHAR(64)  NOT NULL,
    assistant_id     VARCHAR(64)  NOT NULL,
    can_approve      TINYINT(1)   NOT NULL DEFAULT 0,
    signature_source ENUM('executive','assistant') NOT NULL DEFAULT 'executive',
    created_at       BIGINT       NOT NULL,
    created_by       VARCHAR(64)  DEFAULT NULL,
    UNIQUE KEY uq_exec_assistant (executive_id, assistant_id),
    KEY idx_ea_assistant (assistant_id),
    KEY idx_ea_executive (executive_id),
    CONSTRAINT fk_ea_exec FOREIGN KEY (executive_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_ea_asst FOREIGN KEY (assistant_id) REFERENCES users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // When an assistant approves on behalf of an executive, the request records the
  // executive as approver (their name/signature is on the document) AND the real
  // actor here, for the audit trail. Nullable → normal approvals leave it NULL.
  await tryExec(`ALTER TABLE requests ADD COLUMN acted_by_assistant_id VARCHAR(64) DEFAULT NULL`);
  // HQHB: when the everyone on a multi-signer route was told it is fully signed
  // (workflowComplete.js). Claimed atomically, so the email goes out once.
  await tryExec(`ALTER TABLE requests ADD COLUMN route_notified_at BIGINT DEFAULT NULL`);

  // --- Sign Numbers (HQHB, 2026-10-31) — signRegister.js ---------------------
  // Every signature gets its own number (SF-2026-000123), printed as a small
  // tag under it. The register is the record an administrator looks a number up
  // in — and since the audit page was removed, the ONLY one. `signer_ref` is the step
  // signer's id, or 'single' for a team request's one approver — unique per
  // request, so a rebuilt document reuses the numbers it already has.
  // A per-deployment secret, generated once and kept. It is what makes a sign
  // number impossible to invent: the check code stamped beside the number is
  // derived from it, so anyone can VERIFY a number but nobody outside this box
  // can MINT one. Kept in the database rather than an env var so it survives a
  // deploy and needs nothing set by hand on three separate boxes.
  await tryExec(`CREATE TABLE IF NOT EXISTS app_secrets (
    name       VARCHAR(64)  NOT NULL PRIMARY KEY,
    value      VARCHAR(128) NOT NULL,
    created_at BIGINT       NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  await tryExec(`CREATE TABLE IF NOT EXISTS sign_register (
    sign_no               VARCHAR(24)  NOT NULL PRIMARY KEY,
    year                  INT          NOT NULL,
    seq                   INT          NOT NULL,
    request_id            VARCHAR(64)  NOT NULL,
    signer_ref            VARCHAR(64)  NOT NULL,
    signer_id             VARCHAR(64)  NOT NULL,
    signer_name           VARCHAR(255) DEFAULT NULL,
    acted_by_assistant_id VARCHAR(64)  DEFAULT NULL,
    acted_by_name         VARCHAR(255) DEFAULT NULL,
    step_order            INT          DEFAULT NULL,
    signed_at             BIGINT       NOT NULL,
    ip                    VARCHAR(64)  DEFAULT NULL,
    user_agent            VARCHAR(255) DEFAULT NULL,
    doc_sha256            CHAR(64)     DEFAULT NULL,
    source                VARCHAR(16)  NOT NULL DEFAULT 'live',
    created_at            BIGINT       NOT NULL,
    UNIQUE KEY uq_sign_register_ref (request_id, signer_ref),
    UNIQUE KEY uq_sign_register_seq (year, seq),
    INDEX idx_sign_register_signer (signer_id, signed_at),
    INDEX idx_sign_register_signed (signed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // The check code as issued, stored so verification never has to recompute it
  // and so a secret rotation cannot silently invalidate every stamped document.
  // AFTER the CREATE (2026-11-30): before it, a fresh database refused to start.
  await tryExec("ALTER TABLE sign_register ADD COLUMN check_code VARCHAR(8) DEFAULT NULL");
  // What was signed, kept on the row itself: a register entry must still say
  // which document it was after that document is deleted.
  await tryExec("ALTER TABLE sign_register ADD COLUMN document_name VARCHAR(255) DEFAULT NULL");
  await tryExec("ALTER TABLE sign_register ADD COLUMN requested_by_name VARCHAR(255) DEFAULT NULL");
  await tryExec("ALTER TABLE sign_register ADD COLUMN confidential TINYINT(1) NOT NULL DEFAULT 0");
  // The fingerprint of the document as it was BEFORE anyone signed it, beside
  // doc_sha256 (the file that signature produced). It used to be printed on the
  // audit page; that page is gone (owner, 2026-11-02), and the register is now
  // the only place this is kept — so it is kept here rather than lost.
  await tryExec("ALTER TABLE sign_register ADD COLUMN original_sha256 CHAR(64) DEFAULT NULL");
  // Fingerprints of the signed files handed out (signRegister.js recordIssued).
  await tryExec(`CREATE TABLE IF NOT EXISTS issued_files (
    sha256     CHAR(64)     NOT NULL PRIMARY KEY,
    request_id VARCHAR(64)  DEFAULT NULL,
    signed_by  VARCHAR(255) DEFAULT NULL,
    file_name  VARCHAR(255) DEFAULT NULL,
    issued_at  BIGINT       NOT NULL,
    INDEX idx_issued_files_request (request_id, issued_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await tryExec(`CREATE TABLE IF NOT EXISTS sign_counters (
    year     INT NOT NULL PRIMARY KEY,
    last_seq INT NOT NULL
  ) ENGINE=InnoDB`);
  // Granular per-link rights the executive grants their assistant. Defaults keep
  // prior behavior: viewing on, everything else opt-in.
  await tryExec(`ALTER TABLE executive_assistants ADD COLUMN can_view TINYINT(1) NOT NULL DEFAULT 1`);
  await tryExec(`ALTER TABLE executive_assistants ADD COLUMN can_update_signature TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE executive_assistants ADD COLUMN can_notify TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE executive_assistants ADD COLUMN can_dashboard TINYINT(1) NOT NULL DEFAULT 0`);

  // ---------- organisations (multi-tenancy) ----------
  // SignFlow serves more than one organisation. Each has its own people and its
  // own login door; a member of one cannot sign in to another. The row id IS the
  // URL slug — this table has a handful of rows that are referenced by name in
  // URLs, so a separate opaque id would buy nothing.
  await tryExec(`CREATE TABLE IF NOT EXISTS organisations (
    id              VARCHAR(32)  NOT NULL PRIMARY KEY,
    name            VARCHAR(120) NOT NULL,
    logo_path       VARCHAR(255) DEFAULT NULL,
    allow_oneaccess TINYINT(1)   NOT NULL DEFAULT 0,
    allow_local     TINYINT(1)   NOT NULL DEFAULT 1,
    active          TINYINT(1)   NOT NULL DEFAULT 1,
    sort_order      INT          NOT NULL DEFAULT 0,
    created_at      BIGINT       NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // allow_oneaccess is a per-organisation permission, not a guarantee: the login
  // config endpoint ANDs it with oneAccessEnabled(), so an unconfigured server
  // still offers only local login.
  await tryExec(
    `INSERT IGNORE INTO organisations (id, name, logo_path, allow_oneaccess, allow_local, active, sort_order, created_at)
     VALUES ('hqhb', 'HQHB', '/org/hqhb.png', 1, 1, 1, 1, ?),
            ('waqf', 'WAQF Department', '/org/waqf.png', 0, 1, 1, 2, ?)`,
    [Date.now(), Date.now()]);

  // Where this organisation's people actually reach SignFlow. An email links
  // back to the app, and until now that link came from one process-wide value,
  // so every WAQF notification pointed at HQHB's address — a door its recipients
  // cannot open. The organisation is the right owner of this: a box may serve
  // more than one of them, so it cannot be answered per deployment.
  await tryExec(`ALTER TABLE organisations ADD COLUMN app_url VARCHAR(255) DEFAULT NULL`);
  // Backfilled rather than seeded, so boxes that already have these rows get the
  // value too — INSERT IGNORE above would skip them. Guarded on empty so an
  // address set by hand is never overwritten on the next boot.
  await tryExec(
    `UPDATE organisations SET app_url = 'https://signflow.umooriqtesadiyah.org'
      WHERE id = 'hqhb' AND (app_url IS NULL OR app_url = '')`);
  await tryExec(
    `UPDATE organisations SET app_url = 'https://signflow.waqftrust.com'
      WHERE id = 'waqf' AND (app_url IS NULL OR app_url = '')`);

  // Home organisation. DEFAULT 'hqhb' is a backstop only — every insert path sets
  // it explicitly. Without a default, the many existing INSERTs that predate this
  // column would start failing outright.
  await tryExec(`ALTER TABLE users ADD COLUMN org_id VARCHAR(32) NOT NULL DEFAULT 'hqhb'`);
  // A global user is selectable as an approver in OTHER organisations. It grants
  // approval reach only — never the ability to sign in to, or browse, that space.
  await tryExec(`ALTER TABLE users ADD COLUMN is_global TINYINT(1) NOT NULL DEFAULT 0`);
  await tryExec(`ALTER TABLE teams ADD COLUMN org_id VARCHAR(32) NOT NULL DEFAULT 'hqhb'`);
  // Denormalised from the requestor: derivable by join, but every list query
  // filters on it and the join is not worth paying each time.
  await tryExec(`ALTER TABLE requests ADD COLUMN org_id VARCHAR(32) NOT NULL DEFAULT 'hqhb'`);

  // Everything that existed before this feature belongs to HQHB.
  await tryExec(`UPDATE users    SET org_id = 'hqhb' WHERE org_id IS NULL OR org_id = ''`);
  await tryExec(`UPDATE teams    SET org_id = 'hqhb' WHERE org_id IS NULL OR org_id = ''`);
  await tryExec(`UPDATE requests SET org_id = 'hqhb' WHERE org_id IS NULL OR org_id = ''`);

  // A team name is unique WITHIN an organisation, not globally — otherwise only
  // one of the two "IT" departments could exist. MySQL names the implicit index
  // after the column, hence DROP INDEX `name`. Backfill above must come first, or
  // the new key would be built over NULLs.
  await tryExec(`ALTER TABLE teams DROP INDEX name`);
  await tryExec(`ALTER TABLE teams ADD UNIQUE KEY uq_teams_org_name (org_id, name)`);

  await tryExec(`ALTER TABLE users    ADD INDEX idx_users_org (org_id)`);
  await tryExec(`ALTER TABLE users    ADD INDEX idx_users_global (is_global)`);
  await tryExec(`ALTER TABLE requests ADD INDEX idx_requests_org (org_id)`);
  await tryExec(`ALTER TABLE users    ADD CONSTRAINT fk_users_org FOREIGN KEY (org_id) REFERENCES organisations(id)`);
  await tryExec(`ALTER TABLE teams    ADD CONSTRAINT fk_teams_org FOREIGN KEY (org_id) REFERENCES organisations(id)`);
  await tryExec(`ALTER TABLE requests ADD CONSTRAINT fk_requests_org FOREIGN KEY (org_id) REFERENCES organisations(id)`);

  // DISABLED: expense feature commented out — description column migration
  // await tryExec(`ALTER TABLE expenses ADD COLUMN description VARCHAR(500) DEFAULT NULL`);

  // HRMS connection (routes/hrms-connect.js): one row per document HRMS sent
  // for signature. The request itself is an ordinary direct request; this row
  // is what makes it HRMS's — the only documents HRMS may read back — and holds
  // where to send the signer afterwards.
  await tryExec(`CREATE TABLE IF NOT EXISTS hrms_documents (
    id              VARCHAR(64)   NOT NULL PRIMARY KEY,
    request_id      VARCHAR(64)   NOT NULL,
    reference       VARCHAR(191)  NOT NULL,
    signer_user_id  VARCHAR(64)   NOT NULL,
    title           VARCHAR(255)  NOT NULL,
    committee       VARCHAR(255)  DEFAULT NULL,
    stage           VARCHAR(120)  DEFAULT NULL,
    return_url      VARCHAR(1000) NOT NULL,
    hrms_url        VARCHAR(1000) DEFAULT NULL,
    created_at      BIGINT        NOT NULL,
    UNIQUE KEY uq_hrms_request (request_id),
    INDEX idx_hrms_reference (reference),
    INDEX idx_hrms_signer (signer_user_id, created_at),
    CONSTRAINT fk_hrms_request FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Admin → Integrations (HQHB): the systems allowed to send documents here for
  // signing — HRMS first. connectedSystems.js is the only reader and writer.
  // The key is kept twice: a fingerprint, which incoming calls are checked
  // against, and a sealed copy (confidential.js) used only to show it to the
  // Super Admin. org_id + slug is the identity, so two organisations sharing a
  // database never see each other's systems.
  // NOTE: every CREATE here comes BEFORE the ALTER below — on a fresh database
  // an ALTER on a table not yet created stops the server from starting.
  await tryExec(`CREATE TABLE IF NOT EXISTS connected_systems (
    id                  VARCHAR(64)  NOT NULL PRIMARY KEY,
    org_id              VARCHAR(32)  NOT NULL,
    slug                VARCHAR(40)  NOT NULL,
    name                VARCHAR(120) NOT NULL,
    enabled             TINYINT(1)   NOT NULL DEFAULT 1,
    key_hash            CHAR(64)     NOT NULL,
    key_sealed          TEXT         DEFAULT NULL,
    prev_key_hash       CHAR(64)     DEFAULT NULL,
    prev_key_expires_at BIGINT       DEFAULT NULL,
    return_origins      TEXT         NOT NULL,
    created_by          VARCHAR(64)  DEFAULT NULL,
    created_at          BIGINT       NOT NULL,
    updated_at          BIGINT       NOT NULL,
    UNIQUE KEY uq_connected_slug (org_id, slug)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // One row per server-to-server call a connected system made (connectLog.js).
  // Never the key, the file, the signature or the one-time pass. Kept 90 days.
  await tryExec(`CREATE TABLE IF NOT EXISTS connect_calls (
    id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
    org_id      VARCHAR(32)  NOT NULL,
    system_slug VARCHAR(40)  NOT NULL,
    at          BIGINT       NOT NULL,
    call_name   VARCHAR(60)  NOT NULL,
    status      SMALLINT     NOT NULL,
    outcome     VARCHAR(12)  NOT NULL,
    reason      VARCHAR(60)  DEFAULT NULL,
    reference   VARCHAR(191) DEFAULT NULL,
    signer_its  VARCHAR(120) DEFAULT NULL,
    request_id  VARCHAR(64)  DEFAULT NULL,
    took_ms     INT          NOT NULL DEFAULT 0,
    ip          VARCHAR(64)  DEFAULT NULL,
    bytes_in    BIGINT       DEFAULT NULL,
    INDEX idx_calls_system_at (org_id, system_slug, at),
    INDEX idx_calls_request (request_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Calls with a wrong or missing key are counted per caller per hour, not
  // listed one by one — a stranger hammering the address must not fill the log.
  await tryExec(`CREATE TABLE IF NOT EXISTS connect_wrong_keys (
    org_id      VARCHAR(32) NOT NULL,
    system_slug VARCHAR(40) NOT NULL,
    hour_start  BIGINT      NOT NULL,
    ip          VARCHAR(64) NOT NULL,
    attempts    INT         NOT NULL DEFAULT 0,
    last_at     BIGINT      NOT NULL,
    PRIMARY KEY (org_id, system_slug, hour_start, ip)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // Who did what to a connection: set up, key shown, new key, on/off, addresses.
  await tryExec(`CREATE TABLE IF NOT EXISTS connect_audit (
    id          BIGINT        NOT NULL AUTO_INCREMENT PRIMARY KEY,
    org_id      VARCHAR(32)   NOT NULL,
    system_slug VARCHAR(40)   NOT NULL,
    at          BIGINT        NOT NULL,
    actor_id    VARCHAR(64)   DEFAULT NULL,
    actor_name  VARCHAR(191)  DEFAULT NULL,
    action      VARCHAR(40)   NOT NULL,
    detail      VARCHAR(1000) DEFAULT NULL,
    INDEX idx_audit_system_at (org_id, system_slug, at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // The one-time passes (hrmsHandoff.js makes this table itself on first use;
  // made here too so the Integrations screen can read "opened" on a box where
  // no pass was ever issued). Same definition, so whichever runs first wins.
  await tryExec(`CREATE TABLE IF NOT EXISTS hrms_handoffs (
    code_hash   CHAR(64)    NOT NULL PRIMARY KEY,
    request_id  VARCHAR(64) NOT NULL,
    user_id     VARCHAR(64) NOT NULL,
    expires_at  BIGINT      NOT NULL,
    used_at     BIGINT      DEFAULT NULL,
    created_at  BIGINT      NOT NULL,
    INDEX idx_hrms_handoff_request (request_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  // What the other system's owner told us, kept beside its connection.
  await tryExec(`ALTER TABLE connected_systems ADD COLUMN contact_name VARCHAR(191) DEFAULT NULL`);
  await tryExec(`ALTER TABLE connected_systems ADD COLUMN contact_email VARCHAR(191) DEFAULT NULL`);
  await tryExec(`ALTER TABLE connected_systems ADD COLUMN notes TEXT`);

  // Which system sent each document. Everything before this column is HRMS's.
  await tryExec(`ALTER TABLE hrms_documents ADD COLUMN system_slug VARCHAR(40) NOT NULL DEFAULT 'hrms'`);
  await tryExec(`ALTER TABLE hrms_documents ADD INDEX idx_hrms_system (system_slug, created_at)`);

  // One-time, idempotent: redact plaintext passwords already sitting in the Email
  // log from before we started masking welcome / reset email bodies. Safe to run
  // on every boot — redactEmailBody is a no-op once a body is already masked.
  try {
    const [oldEmails] = await pool.query("SELECT id, body FROM emails WHERE body LIKE '%assword:%'");
    for (const e of oldEmails) {
      const masked = redactEmailBody(e.body);
      if (masked !== e.body) await pool.query("UPDATE emails SET body = ? WHERE id = ?", [masked, e.id]);
    }
  } catch { /* emails table not present yet on a brand-new schema — ignore */ }
}

async function seedIfEmpty() {
  // Opt-in only, and deliberately so. The accounts below carry passwords
  // written in plain sight in this file, so a box that seeds itself comes up
  // with a publicly known admin credential. That is exactly what happened when
  // the WAQF box first booted against an empty database: it minted
  // it@hqhb.in with the password below and served it on the public internet.
  //
  // Local development opts in with SEED_DEMO_DATA=true in server/.env. No
  // deploy workflow sets it, so no box can ever seed itself again.
  if (String(process.env.SEED_DEMO_DATA || "").toLowerCase() !== "true") return;

  const [rows] = await pool.query("SELECT COUNT(*) AS n FROM users");
  if (rows[0].n > 0) return;

  const now = Date.now();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const teams = [
      { id: "t_finance", name: "Finance Team" },
      { id: "t_it",      name: "IT Team" },
      { id: "t_ops",     name: "Operations Team" }
    ];
    for (const t of teams) {
      await conn.execute("INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)", [t.id, t.name, now]);
    }

    const users = [
      { id: "u_admin", email: "it@hqhb.in", password: "Taha@011023", name: "Taha (Admin)", role: "admin", team_id: null },
      { id: "u_req",   email: "mufaddal.safdari@hqhb.in", password: "Mufaddal@1995", name: "Mufaddal Safdari", role: "requestor", team_id: "t_finance" },
      { id: "u_app",   email: "moiz.barwani@hqhb.in", password: "Moiz@9207", name: "Moiz Barwani", role: "approver", team_id: null }
    ];
    for (const u of users) {
      const hash = bcrypt.hashSync(u.password, 10);
      await conn.execute(
        "INSERT INTO users (id, email, password_hash, name, role, team_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [u.id, u.email, hash, u.name, u.role, u.team_id, now]
      );
    }

    await conn.execute("INSERT INTO signing_authority (user_id, team_id) VALUES (?, ?)", ["u_app", "t_finance"]);
    await conn.execute("INSERT INTO signing_authority (user_id, team_id) VALUES (?, ?)", ["u_app", "t_ops"]);

    await conn.commit();
    console.log("[db] Seeded 3 users + 3 teams.");
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

// ============================================================
//   Hydrators — shape rows for the API
// ============================================================
// The organisations a user may choose between on the landing page. Ordered for
// display; inactive ones are hidden rather than deleted so their data survives.
export async function listOrganisations({ includeInactive = false } = {}) {
  const rows = await query(
    `SELECT * FROM organisations ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort_order ASC, name ASC`
  );
  return rows.map(shapeOrganisation);
}

export async function getOrganisation(id) {
  const row = await queryOne("SELECT * FROM organisations WHERE id = ?", [String(id || "")]);
  return row ? shapeOrganisation(row) : null;
}

function shapeOrganisation(r) {
  return {
    id: r.id,
    name: r.name,
    logoPath: r.logo_path || null,
    // A permission, not a promise: the login-config endpoint ANDs this with
    // oneAccessEnabled() so an unconfigured server still offers local only.
    allowOneAccess: !!Number(r.allow_oneaccess),
    allowLocal: !!Number(r.allow_local),
    active: !!Number(r.active)
  };
}

export async function hydrateUser(row) {
  if (!row) return null;
  const [auth] = await pool.execute("SELECT team_id FROM signing_authority WHERE user_id = ?", [row.id]);
  const authTeams = auth.map(r => r.team_id);
  // WAQF "Send for Shz Saab Approval": the HOD dashboard is shown to whoever is on
  // the team named "HOD" in this user's organisation — an approver on it, or a
  // member of it. No dedicated role; membership of that team IS being the HOD.
  const [hodRows] = await pool.execute(
    "SELECT id FROM teams WHERE org_id = ? AND LOWER(name) = 'hod' LIMIT 1",
    [row.org_id || "hqhb"]
  );
  const hodTeamId = hodRows[0]?.id || null;
  const isHod = !!hodTeamId && (authTeams.includes(hodTeamId) || row.team_id === hodTeamId);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    // Home organisation. Every non-admin query scopes to this; it is also what a
    // login attempt is checked against, so a member of one organisation cannot
    // sign in through another's door.
    orgId: row.org_id || "hqhb",
    // Selectable as an approver in OTHER organisations. Approval reach only — it
    // grants no ability to sign in to, or browse, that organisation.
    isGlobal: !!Number(row.is_global),
    team: row.team_id,
    department: row.department || null,
    jamaat: row.jamaat || null,
    jamiaat: row.jamiaat || null,
    itsId: row.its_id || null,
    secondaryEmail: row.secondary_email || null,
    authProvider: row.auth_provider || "local",
    active: row.active == null ? true : !!Number(row.active),
    mergedInto: row.merged_into || null,
    // True only for a brand-new oneAccess account that hasn't confirmed its work
    // email yet — drives the one-time "enter your work email" prompt.
    needsWorkEmail: (row.auth_provider === "oneaccess") && Number(row.work_email_set) === 0,
    emailNotifications: row.email_notifications == null ? true : !!Number(row.email_notifications),
    darkModeAllowed: !!Number(row.dark_mode_allowed),
    darkModeOn: !!Number(row.dark_mode_allowed) && !!Number(row.dark_mode_on),
    darkModeVariant: row.dark_mode_variant || "invert",
    hasSignature: !!row.signature_path,
    signatureAspect: row.signature_aspect != null ? Number(row.signature_aspect) : null,
    signingAuthorityTeams: authTeams,
    // WAQF HOD tracking board: true when this user sits on the "HOD" team.
    isHod,
    hodTeamId,
    // No temp password here: this shape goes to the user themselves (/me, login,
    // settings), where it showed in the browser's network tab. The IT Admin's
    // user screen gets it from hydrateUserForAdmin below.
  };
}

// The admin's view of an account: everything above plus the plaintext
// most-recent temp password (reset / invite / forgot-password; null otherwise),
// which IT Admin is meant to see. Only admin-only routes may send this.
export async function hydrateUserForAdmin(row) {
  if (!row) return null;
  return {
    ...(await hydrateUser(row)),
    lastTempPassword: row.last_temp_password || null,
    lastTempPasswordAt: row.last_temp_password_at != null ? Number(row.last_temp_password_at) : null,
  };
}

// Parse a stored date-fields JSON column into an array (never throws).
function parseJsonArr(json) {
  if (!json) return [];
  try { const a = typeof json === "string" ? JSON.parse(json) : json; return Array.isArray(a) ? a : []; }
  catch { return []; }
}

export async function hydrateRequest(row) {
  if (!row) return null;
  // Rounds of "please change this" (HQHB). Empty everywhere else.
  const [recs] = await pool.execute(
    `SELECT r.*, u.name AS requested_by_name FROM request_recommendations r
       LEFT JOIN users u ON u.id = r.requested_by
      WHERE r.request_id = ? ORDER BY r.round ASC`,
    [row.id]
  );
  const [rems] = await pool.execute(
    "SELECT sent_at FROM reminders WHERE request_id = ? ORDER BY sent_at ASC",
    [row.id]
  );
  const [names] = await pool.execute(
    "SELECT u1.name AS requestor_name, u2.name AS approver_name FROM (SELECT 1) x " +
    "LEFT JOIN users u1 ON u1.id = ? LEFT JOIN users u2 ON u2.id = ?",
    [row.requestor_id, row.approver_id || null]
  );

  // Workflow steps + signers (with user names)
  const [steps] = await pool.execute(
    "SELECT * FROM request_steps WHERE request_id = ? ORDER BY step_order ASC",
    [row.id]
  );
  const stepIds = steps.map(s => s.id);
  let signers = [];
  if (stepIds.length > 0) {
    const placeholders = stepIds.map(() => "?").join(",");
    const [sgn] = await pool.execute(
      `SELECT s.*, u.name AS user_name, u.email AS user_email
         FROM request_step_signers s
         LEFT JOIN users u ON u.id = s.user_id
        WHERE s.step_id IN (${placeholders})
        ORDER BY s.step_id, s.signer_order ASC`,
      stepIds
    );
    signers = sgn;
  }
  const stepsHydrated = steps.map(st => ({
    id: st.id,
    order: st.step_order,
    teamId: st.team_id,
    status: st.status,
    signers: signers.filter(s => s.step_id === st.id).map(s => ({
      id: s.id,
      order: s.signer_order,
      userId: s.user_id,
      userName: s.user_name,
      userEmail: s.user_email,
      page: s.page,
      x: Number(s.marker_x),
      y: Number(s.marker_y),
      w: Number(s.marker_w),
      h: Number(s.marker_h),
      rotation: Number(s.rotation || 0),
      status: s.status,
      signedAt: s.signed_at ? Number(s.signed_at) : null,
      dateFields: parseJsonArr(s.date_fields_json),
      // All signature boxes for this signer (multi-box). Falls back to the single
      // legacy marker box so older requests hydrate unchanged.
      boxes: (parseJsonArr(s.boxes_json).length
        ? parseJsonArr(s.boxes_json)
        : [{ page: s.page, x: Number(s.marker_x), y: Number(s.marker_y), w: Number(s.marker_w), h: Number(s.marker_h) }])
    }))
  }));

  return {
    id: row.id,
    requestorId: row.requestor_id,
    requestorName: names[0]?.requestor_name || null,
    fileName: row.file_name,
    fileType: row.file_type,
    targetTeamId: row.target_team_id,
    marker: row.marker_json ? (typeof row.marker_json === "string" ? JSON.parse(row.marker_json) : row.marker_json) : null,
    signerDateFields: parseJsonArr(row.signer_date_fields_json),
    note: row.note || "",
    status: row.status,
    createdAt: Number(row.created_at),
    approverId: row.approver_id,
    approverName: names[0]?.approver_name || null,
    approvedAt: row.approved_at ? Number(row.approved_at) : null,
    finalizedAt: row.finalized_at ? Number(row.finalized_at) : null,
    rejectedAt: row.rejected_at ? Number(row.rejected_at) : null,
    rejectReason: row.reject_reason,
    hasRejectVoice: !!row.reject_voice_path,
    // Excel requests signed before real .xlsx stamping existed point at a
    // ".signed.json" manifest, not a document — those still serve the original.
    hasSignedFile: !!row.signed_file_path && !/\.json$/i.test(row.signed_file_path),
    reminders: rems.map(r => Number(r.sent_at)),
    requestType: row.request_type || "general",
    // Retention (HQHB): when the files go, and whether they already have.
    retentionDays: row.retention_days ? Number(row.retention_days) : null,
    expiresAt: (() => {
      const decided = Number(row.finalized_at || row.rejected_at || row.withdrawn_at || 0);
      return row.retention_days && decided && ["approved", "rejected", "withdrawn"].includes(row.status)
        ? decided + Number(row.retention_days) * 86400000 : null;
    })(),
    filesPurgedAt: row.files_purged_at ? Number(row.files_purged_at) : null,
    confidential: !!row.confidential,
    instantApproval: !!row.instant_approval,
    currentStep: Number(row.current_step || 0),
    workflow: stepsHydrated,
    recommendations: recs.map(r => ({
      id: r.id,
      round: Number(r.round),
      requestedBy: r.requested_by,
      requestedByName: r.requested_by_name || null,
      requestedAt: Number(r.requested_at),
      recommendation: r.recommendation,
      resubmittedAt: r.resubmitted_at ? Number(r.resubmitted_at) : null,
      reply: r.reply || "",
      documentReplaced: !!Number(r.document_replaced),
    }))
  };
}
