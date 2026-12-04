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

export async function setAppCode(code: string): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await setKv("app_code", { salt: toB64(salt), hash: await pbkdf2(code, salt), iterations: ITERATIONS });
}

export async function hasAppCode(): Promise<boolean> {
  return (await getKv("app_code")) !== null;
}

const verified = new Map<string, number>();

/** Sjekker appkoden. Etter 10 feil på rad sperres det i 15 minutter. */
export async function checkAppCode(code: string | null): Promise<"ok" | "wrong" | "locked"> {
  const stored = await getKv<{ salt: string; hash: string; iterations?: number }>("app_code");
  if (!stored || !code) return "wrong";
  // Riktig kode huskes i minnet en stund, så vi slipper å regne på nytt for hver forespørsel.
  const memoKey = stored.hash + ":" + code;
  if ((verified.get(memoKey) ?? 0) > Date.now()) return "ok";
  const lock = (await getKv<{ fails: number; until: number }>("app_code_lock")) ?? { fails: 0, until: 0 };
  if (lock.until > Date.now()) return "locked";
  if (lock.until) lock.fails = 0; // sperren er over, start telling på nytt
  const hash = await pbkdf2(code, fromB64(stored.salt), stored.iterations ?? ITERATIONS);
  let diff = hash.length ^ stored.hash.length;
  for (let i = 0; i < Math.min(hash.length, stored.hash.length); i++) diff |= hash.charCodeAt(i) ^ stored.hash.charCodeAt(i);
  if (diff === 0) {
    if (lock.fails) await setKv("app_code_lock", { fails: 0, until: 0 });
    verified.clear();
    verified.set(memoKey, Date.now() + 10 * 60_000);
    return "ok";
  }
  const fails = lock.fails + 1;
  await setKv("app_code_lock", { fails, until: fails >= 10 ? Date.now() + 15 * 60_000 : 0 });
  return "wrong";
}
