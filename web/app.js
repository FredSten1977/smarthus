// Smarthus-appen. Én side som viser alle rom med lys fra Hue og Plejd.

const API = window.SMARTHUS_API;
const app = document.getElementById("app");
const toastEl = document.getElementById("toast");

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* privat modus */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* privat modus */ } },
};

let code = store.get("smarthus_code");
let data = null;
let busy = false;
let view = "home";
let pollTimer = null;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (toastEl.hidden = true), 3500);
}

async function api(path, { method = "GET", body } = {}) {
  const resp = await fetch(API + path, {
    method,
    headers: { "Content-Type": "application/json", ...(code ? { "x-app-code": code } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await resp.json().catch(() => ({}));
  if (resp.status === 401 && path !== "/login") {
    store.del("smarthus_code");
    code = null;
    start();
    throw new Error("Logg inn på nytt");
  }
  if (!resp.ok) throw new Error(json.error || (json.errors || []).join(", ") || `Feil ${resp.status}`);
  return json;
}

const icons = {
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 18l-6-6 6-6"/></svg>',
};

// ---------- Oppstart og innlogging ----------

async function start() {
  if (!API || API.includes("DITT-PROSJEKT")) {
    app.innerHTML = `<div class="center"><div class="card"><h2>Ikke satt opp ennå</h2><p>Adressen til tjenesten mangler i config.js.</p></div></div>`;
    return;
  }
  handleHueReturn();
  let status;
  try {
    status = await api("/status");
  } catch (e) {
    app.innerHTML = `<div class="center"><div class="card"><h2>Får ikke kontakt</h2><p>${esc(e.message)}</p><button class="primary" id="retry">Prøv igjen</button></div></div>`;
    document.getElementById("retry").onclick = start;
    return;
  }
  if (!status.appCodeSet) return renderSetup();
  if (!code) return renderLogin();
  view = status.plejd || status.hue ? "home" : "settings";
  render();
  if (view === "home") refresh();
}

function renderSetup() {
  app.innerHTML = `
    <div class="center"><form class="card" id="f">
      <h2>Velkommen til Smarthus</h2>
      <p>Velg en appkode. Den beskytter lysene dine, så bare du kan styre dem. Bruk minst 6 tegn.</p>
      <label for="c1">Appkode</label><input id="c1" type="password" autocomplete="new-password" required minlength="6">
      <label for="c2">Gjenta appkode</label><input id="c2" type="password" autocomplete="new-password" required minlength="6">
      <button class="primary" type="submit">Lagre</button>
    </form></div>`;
  document.getElementById("f").onsubmit = async (e) => {
    e.preventDefault();
    const c1 = document.getElementById("c1").value, c2 = document.getElementById("c2").value;
    if (c1 !== c2) return toast("Kodene er ikke like");
    try {
      await api("/setup", { method: "POST", body: { code: c1 } });
      code = c1;
      store.set("smarthus_code", c1);
      start();
    } catch (err) { toast(err.message); }
  };
}

function renderLogin() {
  app.innerHTML = `
    <div class="center"><form class="card" id="f">
      <h2>Smarthus</h2>
      <p>Skriv inn appkoden din.</p>
      <label for="c">Appkode</label><input id="c" type="password" autocomplete="current-password" required>
      <button class="primary" type="submit">Logg inn</button>
    </form></div>`;
  document.getElementById("f").onsubmit = async (e) => {
    e.preventDefault();
    code = document.getElementById("c").value;
    try {
      await api("/login", { method: "POST" });
      store.set("smarthus_code", code);
      start();
    } catch (err) { code = null; toast(err.message); }
  };
}

// ---------- Hovedvisning ----------

function render() {
  if (view === "settings") return renderSettings();
  const errors = [];
  if (data?.status?.plejd?.error) errors.push("Plejd: " + data.status.plejd.error);
  if (data?.status?.hue?.error) errors.push("Hue: " + data.status.hue.error);
  const rooms = data?.rooms ?? [];
  const lightsOn = rooms.flatMap((r) => r.lights).filter((l) => l.on).length;

  app.innerHTML = `
    <header class="top">
      <div><h1>Hjemme</h1><div class="sub">${data ? (lightsOn ? `${lightsOn} lys er på` : "Alle lys er av") : "Henter lys …"}</div></div>
      <div style="display:flex;gap:8px">
        <button class="icon-btn ${busy ? "spin" : ""}" id="refresh" aria-label="Oppdater">${icons.refresh}</button>
        <button class="icon-btn" id="settings" aria-label="Innstillinger">${icons.gear}</button>
      </div>
    </header>
    ${errors.map((e) => `<div class="banner err">${esc(e)}</div>`).join("")}
    ${data && data.scenes.length ? `<h3 class="section">Scener</h3><div class="chips">${data.scenes.map(sceneChip).join("")}</div>` : ""}
    ${rooms.length ? `<h3 class="section">Rom</h3>` : ""}
    ${rooms.map(roomCard).join("")}
    ${data && !rooms.length ? `<div class="empty">Ingen lys funnet ennå. Koble til Plejd og Hue under innstillinger.</div>` : ""}
  `;
  document.getElementById("refresh").onclick = () => refresh(true);
  document.getElementById("settings").onclick = () => { view = "settings"; render(); };
  bindHome();
}

function sceneChip(s) {
  return `<button class="chip" data-scene="${esc(s.id)}">${esc(s.name)}</button>`;
}

function roomCard(r, i) {
  const anyOn = r.lights.some((l) => l.on);
  return `
    <section class="room">
      <div class="room-head">
        <h2>${esc(r.name)}<span class="count">${r.lights.length} lys</span></h2>
        ${r.lights.length ? `<label class="switch" aria-label="Alle lys i ${esc(r.name)}"><input type="checkbox" data-room="${i}" ${anyOn ? "checked" : ""}><span class="track"></span></label>` : ""}
      </div>
      ${r.scenes.length ? `<div class="chips">${r.scenes.map(sceneChip).join("")}</div>` : ""}
      ${r.lights.map(lightRow).join("")}
    </section>`;
}

function lightRow(l) {
  const unknown = l.on === null;
  return `
    <div class="light ${l.on ? "on" : ""} ${unknown ? "unknown" : ""}">
      <div class="name"><span class="t">${esc(l.name)}</span><span class="badge">${l.source === "hue" ? "Hue" : "Plejd"}</span></div>
      <label class="switch" aria-label="${esc(l.name)}"><input type="checkbox" data-light="${esc(l.id)}" ${l.on ? "checked" : ""}><span class="track"></span></label>
      ${l.dimmable ? `<input type="range" min="1" max="100" value="${l.brightness ?? 100}" data-dim="${esc(l.id)}" aria-label="Lysstyrke ${esc(l.name)}">` : ""}
    </div>`;
}

function findLight(id) {
  for (const r of data?.rooms ?? []) for (const l of r.lights) if (l.id === id) return l;
  return null;
}

function bindHome() {
  app.querySelectorAll("[data-light]").forEach((el) => {
    el.onchange = () => {
      const l = findLight(el.dataset.light);
      setLights([{ id: l.id, on: el.checked, brightness: l.dimmable ? l.brightness ?? 100 : undefined }]);
    };
  });
  app.querySelectorAll("[data-dim]").forEach((el) => {
    el.onchange = () => setLights([{ id: el.dataset.dim, on: true, brightness: Number(el.value) }]);
  });
  app.querySelectorAll("[data-room]").forEach((el) => {
    el.onchange = () => {
      const r = data.rooms[Number(el.dataset.room)];
      setLights(r.lights.map((l) => ({ id: l.id, on: el.checked, brightness: l.dimmable ? l.brightness ?? 100 : undefined })));
    };
  });
  app.querySelectorAll("[data-scene]").forEach((el) => {
    el.onclick = async () => {
      try {
        await api("/scene", { method: "POST", body: { id: el.dataset.scene } });
        toast(`«${el.textContent}» er aktivert`);
        setTimeout(() => refresh(), 1500);
      } catch (e) { toast(e.message); }
    };
  });
}

async function setLights(cmds) {
  // Vis endringen med en gang, rett opp hvis det feiler.
  const before = cmds.map((c) => ({ ...findLight(c.id) }));
  for (const c of cmds) {
    const l = findLight(c.id);
    if (!l) continue;
    l.on = c.on;
    if (c.brightness !== undefined) l.brightness = c.brightness;
  }
  render();
  try {
    await api("/lights", { method: "POST", body: { lights: cmds } });
  } catch (e) {
    for (const b of before) Object.assign(findLight(b.id) ?? {}, b);
    render();
    toast(e.message);
  }
}

async function refresh(force = false) {
  if (busy) return;
  busy = true;
  if (view === "home") render();
  try {
    data = await api("/state" + (force ? "?refresh=1" : ""));
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
    if (view === "home") render();
  }
}

// ---------- Innstillinger ----------

async function renderSettings() {
  let st = null;
  try { st = await api("/status"); } catch (e) { toast(e.message); }
  const s = data?.status ?? {};
  const line = (name, connected, err) =>
    `<div class="status-line"><span class="dot ${err ? "err" : connected ? "ok" : ""}"></span>${name}: ${err ? esc(err) : connected ? "tilkoblet" : "ikke tilkoblet"}</div>`;

  app.innerHTML = `
    <header class="top">
      <div style="display:flex;align-items:center;gap:10px">
        <button class="icon-btn" id="back" aria-label="Tilbake">${icons.back}</button>
        <h1>Innstillinger</h1>
      </div>
    </header>

    <form class="card" id="plejd">
      <h2>Plejd</h2>
      ${line("Status", st?.plejd, s.plejd?.error)}
      <p>Logg inn med samme e-post og passord som i Plejd-appen. Appen styrer lysene gjennom Plejd-gatewayen din.</p>
      <label for="pe">E-post</label><input id="pe" type="email" autocomplete="username" required>
      <label for="pp">Passord</label><input id="pp" type="password" autocomplete="current-password" required>
      <button class="primary" type="submit">${st?.plejd ? "Logg inn på nytt" : "Koble til Plejd"}</button>
      ${st?.plejd ? `<button class="secondary" type="button" id="plejd-off">Koble fra</button>` : ""}
    </form>

    <div class="card">
      <h2>Philips Hue</h2>
      ${line("Status", st?.hue, s.hue?.error)}
      ${st?.hue ? `
        <p>Hue er koblet til via Hue-skyen.</p>
        <button class="secondary" type="button" id="hue-off">Koble fra</button>
      ` : `
        <ol>
          <li>Logg inn på <a href="https://developers.meethue.com/my-apps/" target="_blank" rel="noopener">developers.meethue.com</a> og velg <b>Add new Hue Remote API app</b>.</li>
          <li>Kall appen «Smarthus» og lim inn denne adressen som <b>Callback URL</b>:<code class="copy">${esc(st?.hueCallbackUrl ?? "")}</code></li>
          <li>Kopier <b>ClientId</b> og <b>ClientSecret</b> inn her.</li>
        </ol>
        <form id="hueapp">
          <label for="hc">Client ID</label><input id="hc" type="text" autocomplete="off" required>
          <label for="hs">Client Secret</label><input id="hs" type="password" autocomplete="off" required>
          <button class="${st?.hueApp ? "secondary" : "primary"}" type="submit">${st?.hueApp ? "Oppdater nøkler" : "Lagre"}</button>
        </form>
        ${st?.hueApp ? `<p style="margin-top:14px">Nøklene er lagret. Trykk under og logg inn med Hue-kontoen din.</p><button class="primary" id="hue-go">Koble til Hue</button>` : ""}
      `}
    </div>

    <div class="card">
      <h2>Denne enheten</h2>
      <p>Legg appen på hjemskjermen: i Safari trykker du Del og så «Legg til på Hjem-skjerm». I Chrome velger du menyen og «Legg til på startskjermen».</p>
      <button class="secondary" id="logout">Logg ut av appen</button>
    </div>
  `;

  document.getElementById("back").onclick = () => { view = "home"; render(); refresh(); };
  document.getElementById("logout").onclick = () => { store.del("smarthus_code"); code = null; start(); };

  document.getElementById("plejd").onsubmit = async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const r = await api("/plejd/connect", { method: "POST", body: { email: document.getElementById("pe").value, password: document.getElementById("pp").value } });
      toast(`Plejd er koblet til: ${r.lights} lys i «${r.site}»` + (r.hasGateway ? "" : ". Fant ingen gateway med fjernstyring."));
      data = null;
      renderSettings();
    } catch (err) { toast(err.message); btn.disabled = false; }
  };
  document.getElementById("plejd-off")?.addEventListener("click", async () => {
    await api("/plejd/disconnect", { method: "POST" }).catch((e) => toast(e.message));
    data = null; renderSettings();
  });
  document.getElementById("hueapp")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/hue/app", { method: "POST", body: { clientId: document.getElementById("hc").value, clientSecret: document.getElementById("hs").value } });
      toast("Hue-nøklene er lagret");
      renderSettings();
    } catch (err) { toast(err.message); }
  });
  document.getElementById("hue-go")?.addEventListener("click", async () => {
    try {
      const r = await api("/hue/start", { method: "POST", body: { returnTo: location.origin + location.pathname } });
      location.href = r.url;
    } catch (err) { toast(err.message); }
  });
  document.getElementById("hue-off")?.addEventListener("click", async () => {
    await api("/hue/disconnect", { method: "POST" }).catch((e) => toast(e.message));
    data = null; renderSettings();
  });
}

function handleHueReturn() {
  const m = location.hash.match(/hue=([^&]*)/);
  if (!m) return;
  history.replaceState(null, "", location.pathname);
  const msg = decodeURIComponent(m[1]);
  toast(msg === "ok" ? "Hue er koblet til" : "Hue: " + msg);
}

// Oppdater automatisk mens appen er åpen.
function schedulePoll() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible" && view === "home" && code) refresh();
  }, 30_000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && view === "home" && code && data) refresh();
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
schedulePoll();
start();
