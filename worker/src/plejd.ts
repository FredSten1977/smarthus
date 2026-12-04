// Plejd: styring via Plejd-skyen og gatewayen (GWY-01).
//
// Plejd har ikke et offentlig API. Dette følger samme vei som Plejd-appen bruker
// når telefonen er utenfor huset, slik den er beskrevet i det åpne prosjektet
// https://github.com/Voldsrud/ha-plejd-cloud (docs/gateway_protocol.md og docs/protocol.md).
//
// 1. Innlogging mot Parse-skyen (cloud.plejd.com) med e-post og passord fra Plejd-appen.
// 2. Henter anlegget (site): lys, rom, scener og hvilken gateway som gir fjerntilgang.
// 3. Åpner en WebSocket mot wss://ws-ie.api.plejd.cloud, der gatewayen videresender
//    kommandoene til lysene. Ingen kryptering trengs på denne veien; gatewayen gjør det.

export const PARSE_URL = "https://cloud.plejd.com/parse/";
export const PARSE_APP_ID = "zHtVqXt8k4yFyk2QGmgp48D9xZr2G94xWYnF4dak";
export const GATEWAY_WS_URL = "wss://ws-ie.api.plejd.cloud";
// Cloudflare Workers sender ingen User-Agent av seg selv, og Plejd-gatewayen svarer
// «403 Forbidden» på forespørsler uten. Vi sender derfor en vanlig User-Agent.
const USER_AGENT = "Smarthus/1.0 (Cloudflare Worker)";

const TYPE_DONT_RESPOND = 0x10;
const CMD_GROUP_STATE_AND_LEVEL = 0x0098; // av/på + nivå til en utgang
const CMD_OUTPUT_STATE_AND_LEVEL = 0x00c8;
const CMD_SCENE = 0x0021;
const TRAIT_DIMMABLE = 0x02;
const PARSE_INVALID_LOGIN = 101;
const PARSE_INVALID_SESSION = 209;

export class PlejdAuthError extends Error {}
export class PlejdError extends Error {}
/** Gatewayen svarte 403 for denne Resource-Set-ID-en. */
export class PlejdForbiddenError extends PlejdError {}

export interface PlejdLight {
  address: number;
  name: string;
  roomId: string | null;
  dimmable: boolean;
  kind: "light" | "switch";
}

export interface PlejdSite {
  siteId: string;
  title: string;
  resourceSetId: string | null;
  /** Alle Resource-Set-ID-er som kan gi fjernstyring, den beste først. */
  resourceSetIds?: string[];
  /** hasRemoteControlAccess fra getSiteList (null hvis ukjent). */
  remoteAccess?: boolean | null;
  /** Kort oppsummering av site-data uten personopplysninger, for feilsøking. */
  debug?: string;
  hasGateway: boolean;
  rooms: { roomId: string; title: string }[];
  lights: PlejdLight[];
  scenes: { sceneId: string; title: string; index: number }[];
}

export interface OutputState {
  on: boolean;
  level: number; // 0-255
}

// ---------- Sky (Parse) ----------

function parseHeaders(token?: string): HeadersInit {
  const h: Record<string, string> = {
    "X-Parse-Application-Id": PARSE_APP_ID,
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
  };
  if (token) h["X-Parse-Session-Token"] = token;
  return h;
}

export async function login(email: string, password: string): Promise<string> {
  const resp = await fetch(PARSE_URL + "login", {
    method: "POST",
    headers: parseHeaders(),
    body: JSON.stringify({ username: email.trim().toLowerCase(), password }),
  });
  const data = (await resp.json().catch(() => ({}))) as any;
  if (resp.ok && typeof data?.sessionToken === "string") return data.sessionToken;
  if (data?.code === PARSE_INVALID_LOGIN) throw new PlejdAuthError("Feil e-post eller passord for Plejd");
  throw new PlejdError(`Plejd-innlogging feilet (${resp.status})`);
}

async function callFunction(token: string, name: string, body: unknown): Promise<unknown> {
  const resp = await fetch(PARSE_URL + "functions/" + name, {
    method: "POST",
    headers: parseHeaders(token),
    body: JSON.stringify(body ?? {}),
  });
  const data = (await resp.json().catch(() => ({}))) as any;
  if (data?.code === PARSE_INVALID_SESSION) throw new PlejdAuthError("Plejd-økten er utløpt");
  if (!resp.ok) throw new PlejdError(`Plejd ${name} feilet (${resp.status})`);
  return data?.result;
}

export async function fetchSite(token: string): Promise<PlejdSite> {
  const list = await callFunction(token, "getSiteList", {});
  if (!Array.isArray(list) || list.length === 0) throw new PlejdError("Fant ikke noe Plejd-anlegg på kontoen");
  const first = list[0] as Record<string, any>;
  const siteId = first?.site?.siteId ?? first?.siteId;
  if (typeof siteId !== "string") throw new PlejdError("Uventet svar fra Plejd (siteId mangler)");
  const result = await callFunction(token, "getSiteById", { siteId });
  const site = Array.isArray(result) ? result[0] : result;
  if (!site || typeof site !== "object") throw new PlejdError("Uventet svar fra Plejd (site mangler)");
  const parsed = parseSite(site as Record<string, any>);
  const access = first?.hasRemoteControlAccess ?? first?.site?.hasRemoteControlAccess;
  parsed.remoteAccess = typeof access === "boolean" ? access : null;
  parsed.debug = JSON.stringify({ siteList: Object.keys(first ?? {}).sort(), siteListSite: Object.keys(first?.site ?? {}).sort(), ...JSON.parse(parsed.debug ?? "{}") });
  return parsed;
}

export function parseSite(site: Record<string, any>): PlejdSite {
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
  const arr = (v: unknown) => (Array.isArray(v) ? (v as any[]) : []);

  const outputAddress = obj(site.outputAddress);
  const deviceAddress = obj(site.deviceAddress);
  const sceneIndex = obj(site.sceneIndex);

  const lights: PlejdLight[] = [];
  const nextOutput: Record<string, number> = {};
  for (const info of arr(site.devices)) {
    if (!info || typeof info.deviceId !== "string") continue;
    const deviceId: string = info.deviceId;
    const outputIndex = nextOutput[deviceId] ?? 0;
    nextOutput[deviceId] = outputIndex + 1;
    const outputType = String(info.outputType ?? "").toUpperCase();
    if (outputType !== "LIGHT" && outputType !== "RELAY") continue;
    const addr = obj(outputAddress[deviceId])[String(outputIndex)] ?? deviceAddress[deviceId];
    if (addr === undefined || addr === null || Number.isNaN(Number(addr))) continue;
    const traits = Number(info.traits ?? 0);
    const dimmable = "traits" in info ? (traits & TRAIT_DIMMABLE) !== 0 : outputType === "LIGHT";
    lights.push({
      address: Number(addr),
      name: typeof info.title === "string" && info.title ? info.title : "Plejd-lys",
      roomId: typeof info.roomId === "string" ? info.roomId : null,
      dimmable: outputType === "LIGHT" && dimmable,
      kind: outputType === "LIGHT" ? "light" : "switch",
    });
  }

  const rooms = arr(site.rooms)
    .filter((r) => r && typeof r.roomId === "string")
    .map((r) => ({ roomId: r.roomId as string, title: String(r.title ?? "").trim() || "Rom" }));

  const scenes = arr(site.scenes)
    .filter((s) => s && typeof s.sceneId === "string" && sceneIndex[s.sceneId] !== undefined && !s.hiddenFromSceneList)
    .map((s) => ({ sceneId: s.sceneId as string, title: String(s.title ?? "Scene"), index: Number(sceneIndex[s.sceneId]) }));

  const gateways = arr(site.gateways);
  let resourceSetId: string | null =
    gateways.map((g) => g?.resourceSetId).find((v) => typeof v === "string" && v) ?? null;
  const resourceSets = arr(site.resourceSets);
  if (!resourceSetId && resourceSets.length === 1 && typeof resourceSets[0]?.objectId === "string") {
    resourceSetId = resourceSets[0].objectId;
  }

  const ids: string[] = [];
  for (const g of gateways) if (typeof g?.resourceSetId === "string" && g.resourceSetId) ids.push(g.resourceSetId);
  for (const r of resourceSets) if (typeof r?.objectId === "string" && r.objectId) ids.push(r.objectId);
  const resourceSetIds = [...new Set(resourceSetId ? [resourceSetId, ...ids] : ids)];
  const debug = JSON.stringify({
    gateways: gateways.map((g) => Object.keys(obj(g)).sort()),
    gatewayHasResourceSetId: gateways.map((g) => typeof g?.resourceSetId === "string"),
    resourceSets: resourceSets.map((r) => Object.keys(obj(r)).sort()),
  });

  const meta = obj(site.site);
  return {
    siteId: String(meta.siteId ?? site.siteId ?? ""),
    title: String(meta.title ?? site.title ?? "Plejd"),
    resourceSetId,
    resourceSetIds,
    debug,
    hasGateway: gateways.length > 0,
    rooms,
    lights,
    scenes,
  };
}

// ---------- Kommandoer (binært format) ----------

export function encodeCommand(address: number, command: number, data: number[], type = TYPE_DONT_RESPOND): Uint8Array {
  return new Uint8Array([address & 0xff, 0x01, type & 0xff, (command >> 8) & 0xff, command & 0xff, ...data]);
}

export function setLevelCommand(address: number, on: boolean, level: number): Uint8Array {
  const lvl = Math.max(0, Math.min(255, Math.round(level)));
  return encodeCommand(address, CMD_GROUP_STATE_AND_LEVEL, [on ? 1 : 0, lvl, lvl]);
}

export function sceneCommand(index: number): Uint8Array {
  return encodeCommand(0, CMD_SCENE, [index & 0xff]);
}

/** Kommando-vektor -> 23-byte pakke som gatewayen forventer. */
export function toWsPacket(vector: Uint8Array): Uint8Array {
  if (vector.length < 5) throw new Error("for kort kommando");
  const data = vector.slice(5);
  if (data.length > 19) throw new Error("for lang kommando");
  const out = new Uint8Array(23);
  out[0] = vector[2];
  out[1] = vector[4];
  out[2] = vector[3];
  out[3] = data.length;
  out.set(data, 4);
  return out;
}

export function fromWsPacket(packet: Uint8Array, address: number): Uint8Array {
  if (packet.length !== 23) throw new Error("feil pakkelengde");
  const n = packet[3];
  if (n > 19) throw new Error("feil datalengde");
  return new Uint8Array([address & 0xff, 0x01, packet[0], packet[2], packet[1], ...packet.slice(4, 4 + n)]);
}

export function b64(bytes: Uint8Array | string): string {
  const s = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let bin = "";
  for (const b of s) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function unb64(s: string): Uint8Array {
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function buildMeshPublish(vector: Uint8Array): { op: string; ack: boolean; data: string; topic: string[] } {
  const inner = { raw: b64(toWsPacket(vector)), index: vector[0] };
  return { op: "publish", ack: true, data: b64(JSON.stringify(inner)), topic: ["mesh.in"] };
}

export function parseMeshState(report: Record<string, unknown>): Map<number, OutputState> {
  const states = new Map<number, OutputState>();
  for (const [key, value] of Object.entries(report)) {
    if (key === "controlType") continue;
    const address = Number(key);
    if (!Number.isInteger(address)) continue;
    const [s, l] = String(value).split(",");
    if ((s !== "0" && s !== "1") || !/^\d+$/.test(l ?? "")) continue;
    const level = Math.min(Number(l), 0xffff);
    states.set(address, { on: s === "1", level: level >> 8 });
  }
  return states;
}

/** Tolker en push-melding (mesh.out) om endret tilstand. */
export function decodePush(raw: string, index: number): { address: number; state: OutputState } | null {
  let v: Uint8Array;
  try {
    v = fromWsPacket(unb64(raw), index);
  } catch {
    return null;
  }
  const command = (v[3] << 8) | v[4];
  const data = v.slice(5);
  if (command === CMD_GROUP_STATE_AND_LEVEL && data.length >= 3) {
    return { address: v[0], state: { on: data[0] !== 0, level: data[2] } };
  }
  if (command === CMD_OUTPUT_STATE_AND_LEVEL && data.length >= 3) {
    // Svar fra 0x00C8 bruker utgangsnummeret i data[0]; adressen er da enheten.
    return null;
  }
  return null;
}

// ---------- Gateway (WebSocket) ----------

export interface GatewayAuth {
  token: string;
  siteId: string;
  resourceSetId: string;
  installationId: string;
}

export class GatewaySession {
  private ws!: WebSocket;
  readonly state = new Map<number, OutputState>();
  private waiters: { match: (frame: any, inner: any) => boolean; resolve: (v: any) => void }[] = [];

  static async open(auth: GatewayAuth, timeoutMs = 8000): Promise<GatewaySession> {
    const s = new GatewaySession();
    await s.connect(auth, timeoutMs);
    return s;
  }

  private async connect(auth: GatewayAuth, timeoutMs: number): Promise<void> {
    // Cloudflare Workers åpner utgående WebSocket med fetch og «Upgrade»-header.
    let resp: Response;
    try {
      resp = await fetch(GATEWAY_WS_URL.replace(/^wss:/, "https:"), {
        headers: {
          Upgrade: "websocket",
          "User-Agent": USER_AGENT,
          "Client-Type": "app",
          Authorization: `Bearer ${auth.token}`,
          "Site-ID": auth.siteId,
          "Resource-Set-ID": auth.resourceSetId,
          "Client-ID": auth.installationId,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      console.error("Plejd-gateway fetch feilet", e);
      throw new PlejdError(`Fikk ikke kontakt med Plejd-gatewayen (${(e as Error)?.name === "TimeoutError" ? "tidsavbrudd" : (e as Error)?.message})`);
    }
    const ws = (resp as Response & { webSocket?: WebSocket | null }).webSocket;
    if (resp.status !== 101 || !ws) {
      const detail = (await resp.text().catch(() => "")).slice(0, 300);
      console.error("Plejd-gateway svarte", resp.status, resp.headers.get("content-type"), detail);
      const Err = resp.status === 403 ? PlejdForbiddenError : PlejdError;
      throw new Err(`Plejd-gatewayen avviste tilkoblingen (${resp.status}${detail ? ": " + detail.slice(0, 120) : ""})`);
    }
    (ws as WebSocket & { accept(): void }).accept();
    this.ws = ws;
    ws.addEventListener("message", (e) => this.onFrame(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer)));
    this.send({ op: "subscribe", topic: ["control.out"] });
    this.send({ op: "subscribe", topic: ["mesh.out"] });
  }

  private send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }

  private onFrame(text: string) {
    let frame: any;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    let inner: any = null;
    if (typeof frame?.data === "string") {
      try {
        inner = JSON.parse(new TextDecoder().decode(unb64(frame.data)));
      } catch {
        inner = null;
      }
    }
    if (inner?.controlType === "MeshStateReply") {
      for (const [a, st] of parseMeshState(inner)) this.state.set(a, st);
    } else if (inner && typeof inner.raw === "string" && inner.index !== undefined) {
      const p = decodePush(inner.raw, Number(inner.index));
      if (p) this.state.set(p.address, p.state);
    }
    for (const w of [...this.waiters]) {
      if (w.match(frame, inner)) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.resolve(inner);
      }
    }
  }

  private waitFor(match: (frame: any, inner: any) => boolean, timeoutMs: number): Promise<any> {
    return new Promise((resolve) => {
      const entry = { match, resolve };
      this.waiters.push(entry);
      setTimeout(() => {
        const i = this.waiters.indexOf(entry);
        if (i >= 0) {
          this.waiters.splice(i, 1);
          resolve(null);
        }
      }, timeoutMs);
    });
  }

  /** Ber om et øyeblikksbilde av alle lys. Returnerer false ved tidsavbrudd. */
  async requestState(timeoutMs = 6000): Promise<boolean> {
    const wait = this.waitFor((_f, inner) => inner?.controlType === "MeshStateReply", timeoutMs);
    this.send({ op: "publish", data: b64(JSON.stringify({ controlType: "MeshStateRequest" })), topic: ["control.in"] });
    return (await wait) !== null;
  }

  async write(vector: Uint8Array, timeoutMs = 2500): Promise<void> {
    const msg = buildMeshPublish(vector);
    const wait = this.waitFor((f) => f?.op === "published" && f?.data === msg.data, timeoutMs);
    this.send(msg);
    await wait;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignorer
    }
  }
}
