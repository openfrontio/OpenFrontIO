import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { Pool } from "pg";

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = "fw_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, max: 5 })
  : null;

function cookieValue(req: Request, name: string): string | null {
  const raw = req.headers.cookie ?? "";
  for (const part of raw.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}
function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
function setSessionCookie(res: Response, token: string): void {
  const secure = process.env.GAME_ENV !== "dev";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? "; Secure" : ""}`);
}
function clearSessionCookie(res: Response): void {
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${process.env.GAME_ENV !== "dev" ? "; Secure" : ""}`);
}
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split(":");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = (await scrypt(password, Buffer.from(saltHex, "hex"), expected.length)) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function getPool(res: Response): Pool | null {
  if (!pool) {
    res.status(503).json({ error: "database_unavailable" });
    return null;
  }
  return pool;
}
async function issueSession(req: Request, res: Response, accountId: string): Promise<void> {
  const db = getPool(res);
  if (!db) return;
  const token = randomBytes(32).toString("base64url");
  await db.query(
    "INSERT INTO flockoswars_sessions (account_id, token_hash, expires_at, user_agent) VALUES ($1, $2, NOW() + INTERVAL '30 days', $3)",
    [accountId, tokenHash(token), String(req.headers["user-agent"] ?? "").slice(0, 300)],
  );
  setSessionCookie(res, token);
}
async function currentAccount(req: Request) {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token || !pool) return null;
  const result = await pool.query(
    `SELECT a.id, a.username FROM flockoswars_sessions s
     JOIN flockoswars_accounts a ON a.id = s.account_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()`,
    [tokenHash(token)],
  );
  return result.rows[0] ?? null;
}

export function registerFlockosAuthRoutes(app: Express): void {
  app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
  app.post("/api/auth/register", async (req, res) => {
    const db = getPool(res);
    if (!db) return;
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
      return res.status(400).json({ error: "invalid_username", message: "Le pseudo doit contenir 3 à 24 caractères : lettres, chiffres ou _." });
    }
    if (password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: "invalid_password", message: "Le mot de passe doit contenir entre 8 et 128 caractères." });
    }
    try {
      const passwordHash = await hashPassword(password);
      const inserted = await db.query(
        "INSERT INTO flockoswars_accounts (username, username_normalized, password_hash) VALUES ($1, $2, $3) ON CONFLICT (username_normalized) DO NOTHING RETURNING id, username",
        [username, username.toLowerCase(), passwordHash],
      );
      if (!inserted.rowCount) return res.status(409).json({ error: "username_taken", message: "Ce pseudo est déjà utilisé." });
      const account = inserted.rows[0];
      await db.query("INSERT INTO flockoswars_profiles (account_id, display_name) VALUES ($1, $2)", [account.id, account.username]);
      await db.query("INSERT INTO flockoswars_progression (account_id) VALUES ($1)", [account.id]);
      await issueSession(req, res, account.id);
      return res.status(201).json({ account: { id: account.id, username: account.username } });
    } catch (error) {
      console.error("FlockosWars registration failed", error);
      return res.status(500).json({ error: "server_error", message: "Impossible de créer le compte pour le moment." });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    const db = getPool(res);
    if (!db) return;
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!username || !password) return res.status(400).json({ error: "missing_credentials", message: "Renseigne ton pseudo et ton mot de passe." });
    try {
      const result = await db.query(
        "SELECT id, username, password_hash FROM flockoswars_accounts WHERE username_normalized = $1",
        [username.toLowerCase()],
      );
      const account = result.rows[0];
      if (!account || !(await verifyPassword(password, account.password_hash))) {
        return res.status(401).json({ error: "invalid_credentials", message: "Pseudo ou mot de passe incorrect." });
      }
      await db.query("UPDATE flockoswars_accounts SET last_login_at = NOW() WHERE id = $1", [account.id]);
      await issueSession(req, res, account.id);
      return res.json({ account: { id: account.id, username: account.username } });
    } catch (error) {
      console.error("FlockosWars login failed", error);
      return res.status(500).json({ error: "server_error", message: "Connexion impossible pour le moment." });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    try {
      const account = await currentAccount(req);
      if (!account) return res.status(401).json({ error: "not_signed_in" });
      return res.json({ account });
    } catch (error) {
      console.error("FlockosWars session lookup failed", error);
      return res.status(500).json({ error: "server_error" });
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    const token = cookieValue(req, SESSION_COOKIE);
    if (token && pool) {
      await pool.query("UPDATE flockoswars_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL", [tokenHash(token)]);
    }
    clearSessionCookie(res);
    return res.status(204).end();
  });
}
