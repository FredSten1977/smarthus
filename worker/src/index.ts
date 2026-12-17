// Smarthus: én liten tjeneste som styrer Plejd og Philips Hue via skyen.
// Kjører som en Cloudflare Worker. Den samme Workeren serverer også appen (nettsiden i /web),
// og tjenesten ligger under /api på samme adresse.

import * as plejd from "./plejd.ts";
import * as hue from "./hue.ts";
import * as store from "./store.ts";
import * as voice from "./voice.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-app-code, x-app-user, x-app-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SITE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

// ---------- Plejd-hjelpere ----------

type PlejdCreds = { email: string; password: string };

async function plejdToken(forceLogin = false): Promise<string> {
  if (!forceLogin) {
    const s = await store.getSecret<{ token: string }>("plejd_session");
    if (s?.token) return s.token;
  }
  const creds = await store.getSecret<PlejdCreds>("plejd_creds");
  if (!creds) throw new plejd.PlejdError("Plejd er ikke koblet til ennå");
  const token = await plejd.login(creds.email, creds.password);
  await store.setSecret("plejd_session", { token });
  return token;
}

/** Kjører fn med et gyldig Plejd-token, og logger inn på nytt én gang hvis det er utløpt. */
async function withPlejdToken<T>(fn: (token: string) => Promise<T>): Promise<T> {
  try {
    return await fn(await plejdToken());
  } catch (e) {
    if (e instanceof plejd.PlejdAuthError || e instanceof plejd.PlejdError) {
      return await fn(await plejdToken(true));
    }
    throw e;
  }
}

async function plejdSite(force = false): Promise<plejd.PlejdSite> {
  const cached = await store.getKv<{ fetchedAt: number; site: plejd.PlejdSite }>("plejd_site");
  if (!force && cached && Date.now() - cached.fetchedAt < SITE_MAX_AGE_MS) return cached.site;
  const site = await withPlejdToken((t) => plejd.fetchSite(t));
  await store.setKv("plejd_site", { fetchedAt: Date.now(), site });
  return site;
}

async function installationId(): Promise<string> {
  let id = await store.getKv<string>("plejd_installation_id");
  if (!id) {
    id = crypto.randomUUID();
    await store.setKv("plejd_installation_id", id);
  }
  return id;
}

async function withGateway<T>(fn: (gw: plejd.GatewaySession, site: plejd.PlejdSite) => Promise<T>): Promise<T> {
  let site = await plejdSite();
  // Eldre lagrede anlegg mangler listen over Resource-Set-ID-er: hent på nytt.
  if (!site.resourceSetIds) site = await plejdSite(true);
  const candidates = site.resourceSetIds?.length ? site.resourceSetIds : site.resourceSetId ? [site.resourceSetId] : [];
  if (!site.hasGateway || candidates.length === 0) {
    throw new plejd.PlejdError("Fant ingen Plejd-gateway med fjernstyring på anlegget");
  }
  const instId = await installationId();
  return await withPlejdToken(async (token) => {
    let gw: plejd.GatewaySession | null = null;
    for (const resourceSetId of candidates) {
      try {
        gw = await plejd.GatewaySession.open({ token, siteId: site.siteId, resourceSetId, installationId: instId });
        break;
      } catch (e) {
        if (!(e instanceof plejd.PlejdForbiddenError)) throw e;
      }
    }
    if (!gw) {
      console.error("Plejd 403 for alle Resource-Set-ID-er", {
        candidates: candidates.length,
        remoteAccess: site.remoteAccess,
        debug: site.debug,
      });
      throw new plejd.PlejdForbiddenError(
        site.remoteAccess === false
          ? "Plejd-kontoen din har ikke tilgang til fjernstyring. Slå på fjernstyring for kontoen i Plejd-appen."
          : "Plejd-gatewayen avviste tilkoblingen (403). Sjekk at fjernstyring er slått på for kontoen i Plejd-appen.",
      );
    }
    try {
      return await fn(gw, site);
    } finally {
      gw.close();
    }
  });
}

// ---------- Hue-hjelpere ----------

async function hueClient(): Promise<hue.HueClient> {
  const app = await store.getSecret<hue.HueApp>("hue_app");
  let tokens = await store.getSecret<hue.HueTokens>("hue_tokens");
  if (!app || !tokens?.username) throw new hue.HueError("Hue er ikke koblet til ennå");
  if (tokens.expiresAt - 5 * 60_000 < Date.now()) {
    const fresh = await hue.refresh(app, tokens.refreshToken);
    tokens = { ...fresh, username: tokens.username };
    await store.setSecret("hue_tokens", tokens);
  }
  return new hue.HueClient(tokens);
}

// ---------- Egne scener ----------
// Lagres i KV per bruker: «custom_scenes» for hovedbrukeren og «custom_scenes:<id>» for andre.
// En scene er en liste med lys og hvordan de skal stå.

interface CustomScene {
  id: string; // «egen:<uuid>»
  name: string;
  lights: LightCommand[];
}

const scenesKey = (userId: string) => (userId === "main" ? "custom_scenes" : `custom_scenes:${userId}`);
const getCustomScenes = async (userId: string) => (await store.getKv<CustomScene[]>(scenesKey(userId))) ?? [];

async function saveCustomScene(userId: string, input: { id?: string; name: string; lights: LightCommand[] }): Promise<CustomScene> {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new InputError("Gi scenen et navn");
  const lights = input.lights
    .filter((l) => typeof l?.id === "string" && /^(plejd|hue):/.test(l.id))
    .map((l) => ({
      id: l.id,
      on: l.on !== false,
      ...(l.on !== false && typeof l.brightness === "number" ? { brightness: Math.max(1, Math.min(100, Math.round(l.brightness))) } : {}),
    }));
  if (!lights.length) throw new InputError("Velg minst ett lys i scenen");
  const scenes = await getCustomScenes(userId);
  const key = name.toLocaleLowerCase("nb");
  const existing = scenes.find((s) => (input.id ? s.id === input.id : s.name.toLocaleLowerCase("nb") === key));
  if (scenes.some((s) => s !== existing && s.name.toLocaleLowerCase("nb") === key)) {
    throw new InputError(`Det finnes allerede en scene som heter «${name}»`);
  }
  const scene = { id: existing?.id ?? `egen:${crypto.randomUUID()}`, name, lights };
  const next = existing ? scenes.map((s) => (s === existing ? scene : s)) : [...scenes, scene];
  next.sort((a, b) => a.name.localeCompare(b.name, "nb"));
  await store.setKv(scenesKey(userId), next);
  return scene;
}

class InputError extends Error {}

// ---------- Lamper ----------
// En lampe er flere lys (pærer) som hører sammen, f.eks. en taklampe med tre pærer.
// Lamper er felles for alle brukere, akkurat som lysene. Et lys kan bare være i én lampe.

interface Lamp {
  id: string; // «lampe:<uuid>»
  name: string;
  lights: string[];
}

const getLamps = async () => (await store.getKv<Lamp[]>("lamps")) ?? [];

async function saveLamp(input: { id?: string; name: string; lights: unknown[] }): Promise<Lamp> {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new InputError("Gi lampen et navn");
  const lights = [...new Set(input.lights.filter((id): id is string => typeof id === "string" && /^(plejd|hue):/.test(id)))];
  if (!lights.length) throw new InputError("Velg minst ett lys i lampen");
  const lamps = await getLamps();
  const key = name.toLocaleLowerCase("nb");
  const existing = input.id ? lamps.find((l) => l.id === input.id) : undefined;
  if (lamps.some((l) => l !== existing && l.name.toLocaleLowerCase("nb") === key)) {
    throw new InputError(`Det finnes allerede en lampe som heter «${name}»`);
  }
  const lamp = { id: existing?.id ?? `lampe:${crypto.randomUUID()}`, name, lights };
  // Lys som flyttes hit tas ut av lampen de var i. Lamper som blir tomme forsvinner.
  const next = lamps
    .filter((l) => l !== existing)
    .map((l) => ({ ...l, lights: l.lights.filter((id) => !lights.includes(id)) }))
    .filter((l) => l.lights.length);
  next.push(lamp);
  next.sort((a, b) => a.name.localeCompare(b.name, "nb"));
  await store.setKv("lamps", next);
  return lamp;
}

// ---------- Samlet oversikt ----------

interface Light {
  id: string;
  source: "plejd" | "hue";
  name: string;
  on: boolean | null;
  brightness: number | null; // 0-100
  dimmable: boolean;
}

interface Room {
  name: string;
  lights: Light[];
  scenes: { id: string; name: string; source: "plejd" | "hue" }[];
}

async function overview(userId: string) {
  const rooms = new Map<string, Room>();
  const room = (name: string | null) => {
    const label = (name ?? "").trim() || "Uten rom";
    const k = label.toLocaleLowerCase("nb");
    if (!rooms.has(k)) rooms.set(k, { name: label, lights: [], scenes: [] });
    return rooms.get(k)!;
  };
  const globalScenes: Room["scenes"] = [];
  const status: Record<string, { connected: boolean; error?: string }> = {};

  const plejdPart = (async () => {
    if (!(await store.getKv("plejd_creds"))) return (status.plejd = { connected: false });
    try {
      const { site, states, live } = await withGateway(async (gw, site) => {
        const live = await gw.requestState();
        return { site, states: gw.state, live };
      });
      const roomName = new Map(site.rooms.map((r) => [r.roomId, r.title]));
      for (const l of site.lights) {
        const st = states.get(l.address);
        room(roomName.get(l.roomId ?? "") ?? null).lights.push({
          id: `plejd:${l.address}`,
          source: "plejd",
          name: l.name,
          on: st ? st.on : null,
          brightness: st && l.dimmable ? Math.round((st.level / 255) * 100) : null,
          dimmable: l.dimmable,
        });
      }
      for (const s of site.scenes) globalScenes.push({ id: `plejd:${s.index}`, name: s.title, source: "plejd" });
      status.plejd = live ? { connected: true } : { connected: true, error: "Fikk ikke status fra gatewayen" };
    } catch (e) {
      status.plejd = { connected: false, error: (e as Error).message };
    }
  })();

  const huePart = (async () => {
    if (!(await store.getKv("hue_tokens"))) return (status.hue = { connected: false });
    try {
      const o = await (await hueClient()).overview();
      for (const l of o.lights) {
        room(l.roomName).lights.push({ id: `hue:${l.id}`, source: "hue", name: l.name, on: l.on, brightness: l.brightness, dimmable: l.dimmable });
      }
      for (const s of o.scenes) {
        const entry = { id: `hue:${s.id}`, name: s.name, source: "hue" as const };
        if (s.roomName) room(s.roomName).scenes.push(entry);
        else globalScenes.push(entry);
      }
      status.hue = { connected: true };
    } catch (e) {
      status.hue = { connected: false, error: (e as Error).message };
    }
  })();

  await Promise.all([plejdPart, huePart]);
  const sorted = [...rooms.values()].sort((a, b) =>
    a.name === "Uten rom" ? 1 : b.name === "Uten rom" ? -1 : a.name.localeCompare(b.name, "nb"),
  );
  for (const r of sorted) {
    r.lights.sort((a, b) => a.name.localeCompare(b.name, "nb"));
    r.scenes.sort((a, b) => a.name.localeCompare(b.name, "nb"));
  }
  const [customScenes, lamps] = await Promise.all([getCustomScenes(userId), getLamps()]);
  return { rooms: sorted, scenes: globalScenes, customScenes, lamps, status };
}

// ---------- Kommandoer ----------

interface LightCommand {
  id: string;
  on?: boolean;
  brightness?: number; // 0-100
}

async function setLights(cmds: LightCommand[]) {
  const plejdCmds = cmds.filter((c) => c.id.startsWith("plejd:"));
  const hueCmds = cmds.filter((c) => c.id.startsWith("hue:"));
  const errors: string[] = [];
  await Promise.all([
    plejdCmds.length &&
      withGateway(async (gw) => {
        for (const c of plejdCmds) {
          const address = Number(c.id.slice(6));
          const on = c.on ?? true;
          const level = c.brightness !== undefined ? (c.brightness / 100) * 255 : 255;
          await gw.write(plejd.setLevelCommand(address, on, on ? Math.max(level, 1) : 0));
        }
      }).catch((e) => errors.push((e as Error).message)),
    hueCmds.length &&
      hueClient()
        .then((h) => Promise.all(hueCmds.map((c) => h.setLight(c.id.slice(4), c.on, c.brightness))))
        .catch((e) => errors.push((e as Error).message)),
  ]);
  return errors;
}

async function recallScene(userId: string, id: string) {
  if (id.startsWith("egen:")) {
    const scene = (await getCustomScenes(userId)).find((s) => s.id === id);
    if (!scene) throw new InputError("Fant ikke scenen");
    const errors = await setLights(scene.lights);
    if (errors.length) throw new Error(errors.join(", "));
  } else if (id.startsWith("plejd:")) {
    await withGateway((gw) => gw.write(plejd.sceneCommand(Number(id.slice(6)))));
  } else if (id.startsWith("hue:")) {
    await (await hueClient()).recallScene(id.slice(4));
  } else {
    throw new Error("Ukjent scene");
  }
}

/** Tolker en talekommando og utfører den. Returnerer et svar Siri kan lese opp. */
async function say(userId: string, text: string): Promise<string> {
  const o = await overview(userId);
  const scenes = [...o.customScenes, ...o.scenes, ...o.rooms.flatMap((r) => r.scenes)];
  // Lamper kan styres med navn, på samme måte som et rom.
  const lightById = new Map(o.rooms.flatMap((r) => r.lights).map((l) => [l.id, l]));
  const lampGroups = o.lamps.map((l) => ({ name: l.name, lights: l.lights.map((id) => lightById.get(id)).filter((x) => !!x) }));
  const intent = voice.parse(text, o.rooms, scenes, lampGroups.filter((g) => g.lights.length));
  if (intent.kind === "scene") {
    await recallScene(userId, intent.scene.id);
  } else if (intent.kind === "save") {
    // Lagrer alle lys slik de står nå. Lys med ukjent status tas ikke med.
    const lights = o.rooms.flatMap((r) => r.lights).filter((l) => l.on !== null)
      .map((l) => ({ id: l.id, on: !!l.on, brightness: l.on && l.dimmable ? l.brightness ?? 100 : undefined }));
    const scene = await saveCustomScene(userId, { name: intent.name, lights });
    return voice.replyFor(intent, scene.lights.length);
  } else if (intent.kind === "set") {
    const errors = await setLights(voice.commandsFor(intent));
    if (errors.length) return `Noe gikk galt: ${errors.join(", ")}`;
  }
  return voice.replyFor(intent);
}

// ---------- Ruter ----------

const SESSION_COOKIE = "smarthus_session";
const sessionCookie = (value: string, maxAge: number) =>
  `${SESSION_COOKIE}=${value}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
function cookieValue(req: Request, name: string): string | null {
  const m = (req.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "") || "/";
  const body = req.method === "POST" ? (await req.json().catch(() => ({}))) as any : {};

  // Åpne endepunkter
  if (path === "/status" && req.method === "GET") {
    return json({
      appCodeSet: await store.hasAppCode(),
      plejd: (await store.getKv("plejd_creds")) !== null,
      hueApp: (await store.getKv("hue_app")) !== null,
      hue: (await store.getKv("hue_tokens")) !== null,
      hueCallbackUrl: `${url.origin}/api/hue/callback`,
    });
  }
  if (path === "/setup" && req.method === "POST") {
    if (await store.hasAppCode()) return json({ error: "Appkoden er allerede satt" }, 409);
    const code = String(body.code ?? "");
    if (code.length < 6) return json({ error: "Koden må ha minst 6 tegn" }, 400);
    await store.setAppCode(code);
    return json({ ok: true });
  }
  if (path === "/hue/callback" && req.method === "GET") {
    const pending = await store.getKv<{ state: string; returnTo: string; createdAt: number }>("hue_oauth_state");
    const back = (msg: string) => Response.redirect(`${pending?.returnTo ?? "about:blank"}#hue=${encodeURIComponent(msg)}`, 302);
    if (!pending || pending.state !== url.searchParams.get("state") || Date.now() - pending.createdAt > 15 * 60_000) {
      return new Response("Ugyldig eller utløpt forespørsel. Prøv på nytt fra appen.", { status: 400 });
    }
    await store.deleteKv("hue_oauth_state");
    try {
      const app = await store.getSecret<hue.HueApp>("hue_app");
      if (!app) throw new Error("Hue-appen er ikke satt opp");
      const tokens = await hue.exchangeCode(app, url.searchParams.get("code") ?? "");
      tokens.username = await hue.linkBridge(tokens.accessToken);
      await store.setSecret("hue_tokens", tokens);
      return back("ok");
    } catch (e) {
      return back((e as Error).message);
    }
  }

  // Alt under krever innlogging: enten en husket innlogging (fra appen), eller appkoden (fra Siri).
  const token = req.headers.get("x-app-token") || cookieValue(req, SESSION_COOKIE);
  let userId = await store.sessionUser(token);
  if (!userId) {
    const code = req.headers.get("x-app-code");
    if (!code && path !== "/login") return json({ error: "Logg inn på nytt" }, 401);
    const check = await store.checkAppCode(code, req.headers.get("x-app-user"));
    if (check.result === "locked") return json({ error: "For mange feil forsøk. Vent 15 minutter." }, 429);
    if (check.result !== "ok") return json({ error: "Feil appkode" }, 401);
    userId = check.userId;
  }
  const users = await store.listUsers();
  const me = users.find((u) => u.id === userId) ?? { id: userId, name: "Bruker", main: false };
  const mainOnly = () => (me.main ? null : json({ error: "Bare hovedbrukeren kan endre dette" }, 403));

  try {
    if (path === "/login" && req.method === "POST") {
      // Gir enheten en innlogging som huskes, så koden bare trengs én gang.
      const session = await store.createSession(userId);
      return new Response(JSON.stringify({ ok: true, token: session, user: me }), {
        headers: { ...CORS, "Content-Type": "application/json", "Set-Cookie": sessionCookie(session, store.SESSION_MAX_AGE) },
      });
    }

    if (path === "/logout" && req.method === "POST") {
      await store.deleteSession(token);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...CORS, "Content-Type": "application/json", "Set-Cookie": sessionCookie("", 0) },
      });
    }

    if (path === "/me" && req.method === "GET") return json({ user: me, users: me.main ? users : undefined });

    if (path === "/users/add" && req.method === "POST") {
      const deny = mainOnly(); if (deny) return deny;
      const name = String(body.name ?? "").trim().slice(0, 40);
      const code = String(body.code ?? "");
      if (!name) return json({ error: "Skriv inn et navn" }, 400);
      if (code.length < 6) return json({ error: "Koden må ha minst 6 tegn" }, 400);
      if ((await store.checkAppCode(code)).result === "ok") return json({ error: "Velg en annen kode enn de som er i bruk" }, 400);
      return json({ ok: true, user: await store.addUser(name, code) });
    }

    if (path === "/users/remove" && req.method === "POST") {
      const deny = mainOnly(); if (deny) return deny;
      const id = String(body.id ?? "");
      if (id === "main") return json({ error: "Hovedbrukeren kan ikke fjernes" }, 400);
      await store.removeUser(id);
      await store.deleteKv(scenesKey(id));
      return json({ ok: true });
    }

    if (path === "/users/rename-main" && req.method === "POST") {
      const deny = mainOnly(); if (deny) return deny;
      const name = String(body.name ?? "").trim().slice(0, 40);
      if (!name) return json({ error: "Skriv inn et navn" }, 400);
      await store.renameMain(name);
      return json({ ok: true });
    }

    if (path === "/state" && req.method === "GET") {
      if (url.searchParams.get("refresh") === "1" && (await store.getKv("plejd_creds"))) {
        await plejdSite(true).catch(() => {});
      }
      return json(await overview(userId));
    }

    if (path === "/lights" && req.method === "POST") {
      const cmds = Array.isArray(body.lights) ? (body.lights as LightCommand[]) : [];
      const errors = await setLights(cmds.filter((c) => typeof c?.id === "string"));
      return json({ ok: errors.length === 0, errors }, errors.length ? 502 : 200);
    }

    if (path === "/scene" && req.method === "POST") {
      await recallScene(userId, String(body.id ?? ""));
      return json({ ok: true });
    }

    if (path === "/scenes/save" && req.method === "POST") {
      const scene = await saveCustomScene(userId, {
        id: typeof body.id === "string" ? body.id : undefined,
        name: String(body.name ?? ""),
        lights: Array.isArray(body.lights) ? body.lights : [],
      });
      return json({ ok: true, scene });
    }

    if (path === "/scenes/delete" && req.method === "POST") {
      const scenes = await getCustomScenes(userId);
      await store.setKv(scenesKey(userId), scenes.filter((s) => s.id !== body.id));
      return json({ ok: true });
    }

    if (path === "/lamps/save" && req.method === "POST") {
      const lamp = await saveLamp({
        id: typeof body.id === "string" ? body.id : undefined,
        name: String(body.name ?? ""),
        lights: Array.isArray(body.lights) ? body.lights : [],
      });
      return json({ ok: true, lamp, lamps: await getLamps() });
    }

    if (path === "/lamps/delete" && req.method === "POST") {
      const lamps = (await getLamps()).filter((l) => l.id !== body.id);
      await store.setKv("lamps", lamps);
      return json({ ok: true, lamps });
    }

    // Talekommando. Svarer med ren tekst, så Siri-snarveien kan lese svaret rett opp.
    if (path === "/say" && (req.method === "POST" || req.method === "GET")) {
      const text = String(body.text ?? url.searchParams.get("text") ?? "").slice(0, 300);
      const reply = await say(userId, text);
      return new Response(reply, { headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
    }

    if (path === "/plejd/connect" && req.method === "POST") {
      { const deny = mainOnly(); if (deny) return deny; }
      const creds = { email: String(body.email ?? ""), password: String(body.password ?? "") };
      const token = await plejd.login(creds.email, creds.password);
      const site = await plejd.fetchSite(token);
      await store.setSecret("plejd_creds", creds);
      await store.setSecret("plejd_session", { token });
      await store.setKv("plejd_site", { fetchedAt: Date.now(), site });
      return json({
        ok: true,
        site: site.title,
        lights: site.lights.length,
        hasGateway: site.hasGateway && !!site.resourceSetId,
      });
    }

    if (path === "/plejd/disconnect" && req.method === "POST") {
      { const deny = mainOnly(); if (deny) return deny; }
      for (const k of ["plejd_creds", "plejd_session", "plejd_site"]) await store.deleteKv(k);
      return json({ ok: true });
    }

    if (path === "/hue/app" && req.method === "POST") {
      { const deny = mainOnly(); if (deny) return deny; }
      const app = { clientId: String(body.clientId ?? "").trim(), clientSecret: String(body.clientSecret ?? "").trim() };
      if (!app.clientId || !app.clientSecret) return json({ error: "Fyll inn både Client ID og Client Secret" }, 400);
      await store.setSecret("hue_app", app);
      await store.setKv("hue_app_set", true);
      return json({ ok: true });
    }

    if (path === "/hue/start" && req.method === "POST") {
      { const deny = mainOnly(); if (deny) return deny; }
      const app = await store.getSecret<hue.HueApp>("hue_app");
      if (!app) return json({ error: "Legg inn Hue Client ID og Secret først" }, 400);
      const returnTo = String(body.returnTo ?? "");
      if (!/^https:\/\//.test(returnTo)) return json({ error: "Ugyldig retur-adresse" }, 400);
      const state = crypto.randomUUID();
      await store.setKv("hue_oauth_state", { state, returnTo, createdAt: Date.now() });
      return json({ url: hue.authorizeUrl(app, state) });
    }

    if (path === "/hue/disconnect" && req.method === "POST") {
      { const deny = mainOnly(); if (deny) return deny; }
      await store.deleteKv("hue_tokens");
      return json({ ok: true });
    }

    return json({ error: "Ukjent forespørsel" }, 404);
  } catch (e) {
    const err = e as Error;
    if (path === "/say") {
      return new Response(`Noe gikk galt: ${err.message}`, { headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
    }
    const status = err instanceof plejd.PlejdAuthError || err instanceof InputError ? 400 : 502;
    return json({ error: err.message }, status);
  }
}

export default {
  async fetch(req: Request, env: store.Env): Promise<Response> {
    const url = new URL(req.url);
    // Alt utenom /api er selve appen (filene i /web).
    if (url.pathname !== "/api" && !url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    store.init(env);
    try {
      return await handle(req);
    } catch (e) {
      console.error(e);
      return json({ error: "Intern feil" }, 500);
    }
  },
} satisfies ExportedHandler<store.Env>;
