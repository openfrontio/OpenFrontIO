import { randomBytes, scrypt as scryptCallback, createHash, timingSafeEqual } from "node:crypto";
import { type Express, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { Pool } from "pg";

function scrypt(password: string, salt: Buffer, keyLength: number, options: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey as Buffer);
    });
  });
}
const SESSION_COOKIE = "fw_session";
const SESSION_DAYS = 30;
const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
let pool: Pool | null = null;

function database(): Pool | null {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;
  if (!pool) {
    pool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ssl: connectionString.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined,
    });
  }
  return pool;
}

function sessionCookie(token: string, maxAge: number) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function sessionToken(req: Request): string | null {
  const cookie = req.headers.cookie ?? "";
  const entry = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return entry ? decodeURIComponent(entry.slice(SESSION_COOKIE.length + 1)) : null;
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 })) as Buffer;
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, saltHex, hashHex] = stored.split(":");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = (await scrypt(password, Buffer.from(saltHex, "hex"), expected.length, { N: 16384, r: 8, p: 1 })) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function safeUser(row: { id: string; username: string; created_at: Date }) {
  return { id: row.id, username: row.username, createdAt: row.created_at };
}

async function createSession(req: Request, res: Response, accountId: string): Promise<void> {
  const db = database();
  if (!db) throw new Error("database_unavailable");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await db.query(
    "INSERT INTO flockoswars_sessions (account_id, token_hash, expires_at, user_agent) VALUES ($1, $2, $3, $4)",
    [accountId, tokenHash(token), expiresAt, req.get("user-agent")?.slice(0, 300) ?? null],
  );
  res.setHeader("Set-Cookie", sessionCookie(token, SESSION_DAYS * 86400));
}

async function currentAccount(req: Request) {
  const db = database();
  const token = sessionToken(req);
  if (!db || !token) return null;
  const result = await db.query(
    `SELECT a.id, a.username, a.created_at
     FROM flockoswars_sessions s
     JOIN flockoswars_accounts a ON a.id = s.account_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()
     LIMIT 1`,
    [tokenHash(token)],
  );
  return result.rows[0] ?? null;
}

function unavailable(res: Response) {
  return res.status(503).json({ error: "database_unavailable" });
}

export function registerFlockosWarsAuthRoutes(app: Express): void {
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "too_many_attempts" },
  });

  app.get("/api/auth/health", async (_req, res) => {
    const db = database();
    if (!db) return unavailable(res);
    try {
      await db.query("SELECT 1");
      return res.json({ status: "ok" });
    } catch {
      return unavailable(res);
    }
  });

  app.post("/api/auth/register", authLimiter, async (req, res) => {
    const db = database();
    if (!db) return unavailable(res);
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: "invalid_username" });
    if (password.length < 10 || password.length > 128) return res.status(400).json({ error: "invalid_password" });

    const client = await db.connect();
    try {
      const normalized = username.toLowerCase();
      const passwordHash = await hashPassword(password);
      await client.query("BEGIN");
      const inserted = await client.query(
        "INSERT INTO flockoswars_accounts (username, username_normalized, password_hash) VALUES ($1, $2, $3) RETURNING id, username, created_at",
        [username, normalized, passwordHash],
      );
      const account = inserted.rows[0];
      await client.query("INSERT INTO flockoswars_profiles (account_id, display_name) VALUES ($1, $2)", [account.id, username]);
      await client.query("INSERT INTO flockoswars_progression (account_id) VALUES ($1)", [account.id]);
      await client.query("COMMIT");
      await createSession(req, res, account.id);
      return res.status(201).json({ user: safeUser(account) });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if ((error as { code?: string }).code === "23505") return res.status(409).json({ error: "username_taken" });
      console.error("FlockosWars account registration failed", error);
      return res.status(500).json({ error: "registration_failed" });
    } finally {
      client.release();
    }
  });

  app.post("/api/auth/login", authLimiter, async (req, res) => {
    const db = database();
    if (!db) return unavailable(res);
    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!USERNAME_RE.test(username) || password.length > 128 || password.length === 0) {
      return res.status(400).json({ error: "invalid_credentials" });
    }
    try {
      const result = await db.query(
        "SELECT id, username, password_hash, created_at FROM flockoswars_accounts WHERE username_normalized = $1 LIMIT 1",
        [username.toLowerCase()],
      );
      const account = result.rows[0];
      if (!account || !(await verifyPassword(password, account.password_hash))) {
        return res.status(401).json({ error: "invalid_credentials" });
      }
      await db.query("UPDATE flockoswars_accounts SET last_login_at = NOW() WHERE id = $1", [account.id]);
      await createSession(req, res, account.id);
      return res.json({ user: safeUser(account) });
    } catch (error) {
      console.error("FlockosWars login failed", error);
      return res.status(500).json({ error: "login_failed" });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    if (!database()) return unavailable(res);
    try {
      const account = await currentAccount(req);
      return account ? res.json({ user: safeUser(account) }) : res.status(401).json({ error: "not_authenticated" });
    } catch {
      return unavailable(res);
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    const db = database();
    const token = sessionToken(req);
    if (!db) return unavailable(res);
    if (token) await db.query("UPDATE flockoswars_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL", [tokenHash(token)]).catch(() => undefined);
    res.setHeader("Set-Cookie", sessionCookie("", 0));
    return res.json({ ok: true });
  });

  app.get("/api/profile", async (req, res) => {
    const db = database();
    if (!db) return unavailable(res);
    try {
      const account = await currentAccount(req);
      if (!account) return res.status(401).json({ error: "not_authenticated" });
      const result = await db.query(
        `SELECT a.id, a.username, p.display_name, p.avatar_key, p.country_code,
                pr.experience, pr.level, pr.games_played, pr.games_won, pr.stats
         FROM flockoswars_accounts a
         JOIN flockoswars_profiles p ON p.account_id = a.id
         JOIN flockoswars_progression pr ON pr.account_id = a.id
         WHERE a.id = $1`,
        [account.id],
      );
      return res.json({ profile: result.rows[0] });
    } catch {
      return unavailable(res);
    }
  });
}
