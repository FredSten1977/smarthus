// Lagring av innstillinger i Cloudflare Workers KV (navnerommet bundet som SMARTHUS_KV).
// Bare denne tjenesten kan lese det. Passord og nøkler krypteres i tillegg med AES-GCM,
// med en nøkkel fra Worker-hemmeligheten SMARTHUS_SECRET, eller en nøkkel som lages automatisk.

export interface Env {
  SMARTHUS_KV: KVNamespace;
  SMARTHUS_SECRET?: string;
  ASSETS: Fetcher;
}

let kv: KVNamespace;
let secret: string | undefined;

/** Kalles først i hver forespørsel. */
export function init(env: Env) {
  kv = env.SMARTHUS_KV;
  if (env.SMARTHUS_SECRET && secret !== env.SMARTHUS_SECRET) cachedKey = null;
  if (env.SMARTHUS_SECRET) secret = env.SMARTHUS_SECRET;
}

export async function getKv<T>(key: string): Promise<T | null> {
  return (await kv.get<T>(key, "json")) ?? null;
}

export async function setKv(key: string, value: unknown): Promise<void> {
  await kv.put(key, JSON.stringify(value));
}

export async function deleteKv(key: string): Promise<void> {
  await kv.delete(key);
}

// ---------- Kryptering ----------

let cachedKey: CryptoKey | null = null;
async function key(): Promise<CryptoKey> {
  if (cachedKey) return cachedKey;
  if (!secret) {
    // Uten Worker-hemmeligheten lages en tilfeldig nøkkel første gang og lagres i KV.
    // KV-lageret er uansett bare tilgjengelig for denne Workeren.
    // Ikke legg til SMARTHUS_SECRET senere: da kan lagrede passord ikke leses lenger.
    secret = (await getKv<string>("encryption_key")) ?? undefined;
    if (!secret) {
      secret = toB64(crypto.getRandomValues(new Uint8Array(32)));
      await setKv("encryption_key", secret);
    }
  }
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("smarthus:" + secret));
  cachedKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return cachedKey;
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encrypt(value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), new TextEncoder().encode(JSON.stringify(value))),
  );
  return toB64(iv) + "." + toB64(ct);
}

export async function decrypt<T>(blob: string): Promise<T> {
  const [iv, ct] = blob.split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await key(), fromB64(ct));
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}

export async function getSecret<T>(k: string): Promise<T | null> {
  const blob = await getKv<string>(k);
  return blob ? await decrypt<T>(blob) : null;
}

export async function setSecret(k: string, value: unknown): Promise<void> {
  await setKv(k, await encrypt(value));
}

// ---------- Appkode ----------

// Gratisplanen i Cloudflare gir 10 ms CPU per forespørsel, så vi bruker færre runder enn før.
// Sperren etter 10 feil forsøk er det som beskytter mot gjetting.
const ITERATIONS = 10_000;

async function pbkdf2(code: string, salt: Uint8Array<ArrayBuffer>, iterations = ITERATIONS): Promise<string> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, 256);
  return toB64(new Uint8Array(bits));
}

// Hovedbrukeren (den første koden) ligger i «app_code». Andre brukere ligger i «app_users».
// Hver bruker har sin egen kode og sine egne scener. Lys og tilkoblinger deles.

export interface User { id: string; name: string; main: boolean }
interface StoredCode { salt: string; hash: string; iterations?: number; name?: string }
interface StoredUser extends StoredCode { id: string; name: string }

async function makeCode(code: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toB64(salt), hash: await pbkdf2(code, salt), iterations: ITERATIONS };
}

export async function setAppCode(code: string): Promise<void> {
  await setKv("app_code", await makeCode(code));
}

export async function hasAppCode(): Promise<boolean> {
  return (await getKv("app_code")) !== null;
}

export async function listUsers(): Promise<User[]> {
  const main = await getKv<StoredCode>("app_code");
  const others = (await getKv<StoredUser[]>("app_users")) ?? [];
  return [
    ...(main ? [{ id: "main", name: main.name ?? "Hovedbruker", main: true }] : []),
    ...others.map((u) => ({ id: u.id, name: u.name, main: false })),
  ];
}

export async function addUser(name: string, code: string): Promise<User> {
  const others = (await getKv<StoredUser[]>("app_users")) ?? [];
  const user = { id: crypto.randomUUID().slice(0, 8), name, ...(await makeCode(code)) };
  await setKv("app_users", [...others, user]);
  return { id: user.id, name, main: false };
}

export async function removeUser(id: string): Promise<void> {
  const others = (await getKv<StoredUser[]>("app_users")) ?? [];
  await setKv("app_users", others.filter((u) => u.id !== id));
}

export async function renameMain(name: string): Promise<void> {
  const main = await getKv<StoredCode>("app_code");
  if (main) await setKv("app_code", { ...main, name });
}

async function codeMatches(code: string, stored: StoredCode): Promise<boolean> {
  const hash = await pbkdf2(code, fromB64(stored.salt), stored.iterations ?? ITERATIONS);
  let diff = hash.length ^ stored.hash.length;
  for (let i = 0; i < Math.min(hash.length, stored.hash.length); i++) diff |= hash.charCodeAt(i) ^ stored.hash.charCodeAt(i);
  return diff === 0;
}

const verified = new Map<string, { until: number; userId: string }>();

export type CodeCheck = { result: "ok"; userId: string } | { result: "wrong" | "locked" };

/**
 * Sjekker en appkode og finner hvilken bruker den hører til. Med userId sjekkes bare den brukeren.
 * Etter 10 feil på rad sperres det i 15 minutter.
 */
export async function checkAppCode(code: string | null, userId?: string | null): Promise<CodeCheck> {
  const main = await getKv<StoredCode>("app_code");
  if (!main || !code) return { result: "wrong" };
  const others = (await getKv<StoredUser[]>("app_users")) ?? [];
  let candidates: { id: string; stored: StoredCode }[] = [{ id: "main", stored: main }, ...others.map((u) => ({ id: u.id, stored: u }))];
  if (userId) candidates = candidates.filter((c) => c.id === userId);
  // Riktig kode huskes i minnet en stund, så vi slipper å regne på nytt for hver forespørsel.
  const memoKey = (userId ?? "") + ":" + code;
  const memo = verified.get(memoKey);
  if (memo && memo.until > Date.now() && candidates.some((c) => c.id === memo.userId)) return { result: "ok", userId: memo.userId };
  const lock = (await getKv<{ fails: number; until: number }>("app_code_lock")) ?? { fails: 0, until: 0 };
  if (lock.until > Date.now()) return { result: "locked" };
  if (lock.until) lock.fails = 0; // sperren er over, start telling på nytt
  for (const c of candidates) {
    if (await codeMatches(code, c.stored)) {
      if (lock.fails) await setKv("app_code_lock", { fails: 0, until: 0 });
      if (verified.size > 50) verified.clear();
      verified.set(memoKey, { until: Date.now() + 10 * 60_000, userId: c.id });
      return { result: "ok", userId: c.id };
    }
  }
  const fails = lock.fails + 1;
  await setKv("app_code_lock", { fails, until: fails >= 10 ? Date.now() + 15 * 60_000 : 0 });
  return { result: "wrong" };
}

// ---------- Innlogging som huskes på enheten ----------
// Etter riktig kode får enheten en tilfeldig nøkkel (i en informasjonskapsel og i appens lager),
// så koden bare trengs én gang per telefon. Nøkkelen kan trekkes tilbake ved å logge ut.

const SESSION_DAYS = 400;

export async function createSession(userId: string): Promise<string> {
  const token = toB64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" }[c]!));
  await kv.put("session:" + token, JSON.stringify({ userId, created: Date.now() }), { expirationTtl: SESSION_DAYS * 86400 });
  return token;
}

export async function sessionUser(token: string | null): Promise<string | null> {
  if (!token || token.length < 20) return null;
  const s = await getKv<{ userId: string }>("session:" + token);
  if (!s) return null;
  if (s.userId !== "main") {
    const others = (await getKv<StoredUser[]>("app_users")) ?? [];
    if (!others.some((u) => u.id === s.userId)) return null; // brukeren er fjernet
  }
  return s.userId;
}

export async function deleteSession(token: string | null): Promise<void> {
  if (token) await kv.delete("session:" + token);
}

export const SESSION_MAX_AGE = SESSION_DAYS * 86400;
