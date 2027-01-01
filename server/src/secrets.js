// Random values this deployment makes once and keeps for itself (app_secrets).
import crypto from "node:crypto";
import { queryOne, execute } from "./db.js";

const cache = new Map();

export async function serverSecret(name) {
  if (cache.has(name)) return cache.get(name);
  const read = async () => (await queryOne("SELECT value FROM app_secrets WHERE name = ?", [name]))?.value;
  let value = await read();
  if (!value) {
    const made = crypto.randomBytes(32).toString("hex");
    // INSERT IGNORE, not INSERT: two workers booting together must not each
    // mint a secret and have the loser use one nobody else can check.
    await execute("INSERT IGNORE INTO app_secrets (name, value, created_at) VALUES (?, ?, ?)", [name, made, Date.now()]);
    value = (await read()) || made;
  }
  cache.set(name, value);
  return value;
}
