// Lagring av innstillinger i Supabase-tabellen `smarthus_kv`.
// Tabellen har RLS slått på uten regler, så bare denne tjenesten (service role) kan lese den.
// Passord og nøkler krypteres i tillegg med AES-GCM.

import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

export async function getKv<T>(key: string): Promise<T | null> {
  const { data, error } = await db.from("smarthus_kv").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error("Databasefeil: " + error.message);
  return (data?.value as T) ?? null;
}

export async function setKv(key: string, value: unknown): Promise<void> {
  const { error } = await db
    .from("smarthus_kv")
    .upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw new Error("Databasefeil: " + error.message);
}

export async function deleteKv(key: string): Promise<void> {
  await db.from("smarthus_kv").delete().eq("key", key);
}

// ---------- Kryptering ----------

let cachedKey: CryptoKey | null = null;
async function key(): Promise<CryptoKey> {
  if (cachedKey) return cachedKey;
  const secret = Deno.env.get("SMARTHUS_SECRET");
  if (!secret) throw new Error("SMARTHUS_SECRET mangler");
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

async function pbkdf2(code: string, salt: Uint8Array<ArrayBuffer>): Promise<string> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, base, 256);
  return toB64(new Uint8Array(bits));
}

export async function setAppCode(code: string): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await setKv("app_code", { salt: toB64(salt), hash: await pbkdf2(code, salt) });
}

export async function hasAppCode(): Promise<boolean> {
  return (await getKv("app_code")) !== null;
}

/** Sjekker appkoden. Etter 10 feil på rad sperres det i 15 minutter. */
export async function checkAppCode(code: string | null): Promise<"ok" | "wrong" | "locked"> {
  const stored = await getKv<{ salt: string; hash: string }>("app_code");
  if (!stored || !code) return "wrong";
  const lock = (await getKv<{ fails: number; until: number }>("app_code_lock")) ?? { fails: 0, until: 0 };
  if (lock.until > Date.now()) return "locked";
  if (lock.until) lock.fails = 0; // sperren er over, start telling på nytt
  const hash = await pbkdf2(code, fromB64(stored.salt));
  let diff = hash.length ^ stored.hash.length;
  for (let i = 0; i < Math.min(hash.length, stored.hash.length); i++) diff |= hash.charCodeAt(i) ^ stored.hash.charCodeAt(i);
  if (diff === 0) {
    if (lock.fails) await setKv("app_code_lock", { fails: 0, until: 0 });
    return "ok";
  }
  const fails = lock.fails + 1;
  await setKv("app_code_lock", { fails, until: fails >= 10 ? Date.now() + 15 * 60_000 : 0 });
  return "wrong";
}
