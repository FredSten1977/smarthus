// Philips Hue: offisielt «Remote Hue API» via Hue-skyen (api.meethue.com).
// Krever en gratis utviklerkonto på developers.meethue.com med en registrert app
// (client id + client secret). Innlogging skjer med OAuth2, deretter «trykkes»
// knappen på broen digitalt for å få en applikasjonsnøkkel.

export const HUE_API = "https://api.meethue.com";

export interface HueApp {
  clientId: string;
  clientSecret: string;
}

export interface HueTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // ms
  username?: string; // applikasjonsnøkkel fra broen
}

export class HueError extends Error {}

export function authorizeUrl(app: HueApp, state: string): string {
  const u = new URL(HUE_API + "/v2/oauth2/authorize");
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", state);
  return u.toString();
}

async function tokenRequest(app: HueApp, body: Record<string, string>): Promise<HueTokens> {
  const resp = await fetch(HUE_API + "/v2/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: "Basic " + btoa(`${app.clientId}:${app.clientSecret}`),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(body).toString(),
  });
  const data = (await resp.json().catch(() => ({}))) as any;
  if (!resp.ok || typeof data?.access_token !== "string") {
    throw new HueError(`Hue-innlogging feilet (${resp.status})`);
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + Number(data.expires_in ?? 3600) * 1000,
  };
}

export function exchangeCode(app: HueApp, code: string) {
  return tokenRequest(app, { grant_type: "authorization_code", code });
}

export function refresh(app: HueApp, refreshToken: string) {
  return tokenRequest(app, { grant_type: "refresh_token", refresh_token: refreshToken });
}

/** Trykker «link»-knappen på broen via skyen og henter en applikasjonsnøkkel. */
export async function linkBridge(accessToken: string): Promise<string> {
  const h = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };
  const r1 = await fetch(HUE_API + "/route/api/0/config", { method: "PUT", headers: h, body: JSON.stringify({ linkbutton: true }) });
  await r1.body?.cancel();
  const r2 = await fetch(HUE_API + "/route/api", { method: "POST", headers: h, body: JSON.stringify({ devicetype: "smarthus#app" }) });
  const data = await r2.json().catch(() => null);
  const username = Array.isArray(data) ? data[0]?.success?.username : undefined;
  if (typeof username !== "string") throw new HueError("Fikk ikke koblet til Hue-broen");
  return username;
}

export class HueClient {
  constructor(private tokens: HueTokens) {}

  private async req(method: string, path: string, body?: unknown): Promise<any> {
    const resp = await fetch(HUE_API + "/route/clip/v2" + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.tokens.accessToken}`,
        "hue-application-key": this.tokens.username ?? "",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await resp.json().catch(() => ({}))) as any;
    if (!resp.ok) throw new HueError(`Hue svarte ${resp.status}`);
    return data;
  }

  async overview() {
    const [lights, rooms, scenes] = await Promise.all([
      this.req("GET", "/resource/light"),
      this.req("GET", "/resource/room"),
      this.req("GET", "/resource/scene"),
    ]);
    const roomByDevice = new Map<string, string>();
    const roomNames = new Map<string, string>();
    for (const r of rooms.data ?? []) {
      roomNames.set(r.id, r.metadata?.name ?? "Rom");
      for (const c of r.children ?? []) if (c.rtype === "device") roomByDevice.set(c.rid, r.id);
    }
    return {
      lights: (lights.data ?? []).map((l: any) => ({
        id: l.id as string,
        name: (l.metadata?.name as string) ?? "Hue-lys",
        roomName: roomNames.get(roomByDevice.get(l.owner?.rid) ?? "") ?? null,
        on: !!l.on?.on,
        brightness: l.dimming ? Math.round(l.dimming.brightness) : null,
        dimmable: !!l.dimming,
      })),
      scenes: (scenes.data ?? []).map((s: any) => ({
        id: s.id as string,
        name: (s.metadata?.name as string) ?? "Scene",
        roomName: roomNames.get(s.group?.rid) ?? null,
      })),
    };
  }

  setLight(id: string, on: boolean | undefined, brightness: number | undefined) {
    const body: Record<string, unknown> = {};
    if (on !== undefined) body.on = { on };
    if (brightness !== undefined) {
      body.dimming = { brightness: Math.max(1, Math.min(100, brightness)) };
      if (on === undefined) body.on = { on: true };
    }
    return this.req("PUT", `/resource/light/${encodeURIComponent(id)}`, body);
  }

  recallScene(id: string) {
    return this.req("PUT", `/resource/scene/${encodeURIComponent(id)}`, { recall: { action: "active" } });
  }
}
