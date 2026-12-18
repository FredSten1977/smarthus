// Smarthus-appen. Én side som viser alle rom med lys fra Hue og Plejd.

const API = window.SMARTHUS_API;
const app = document.getElementById("app");
const toastEl = document.getElementById("toast");

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* privat modus */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* privat modus */ } },
};

// Innloggingen huskes på enheten med en nøkkel fra tjenesten (og en informasjonskapsel som reserve),
// så appkoden bare trengs én gang per telefon.
let token = store.get("smarthus_token");
let me = null; // { id, name, main }
let data = null;
let busy = false;
let view = "home";
let pollTimer = null;
let activeSceneId = store.get("smarthus_active_scene"); // sist valgte egne scene
let editMode = false; // «Endre» trykket: scene-knappene åpner redigering
let draft = null; // scenen som redigeres: { id?, name, lights: Map<id, {on, brightness}> }
let lampDraft = null; // lampen som redigeres: { id?, name, lights: Set<id>, room }
const openLamps = new Set(); // lamper som er åpnet, så pærene vises
const masters = new Map(); // mastersliderne på siden som vises nå

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (toastEl.hidden = true), 3500);
}

function forget() {
  token = null;
  me = null;
  store.del("smarthus_token");
  store.del("smarthus_code");
}

/** Logger inn med en appkode og husker innloggingen på enheten. */
async function login(code) {
  const r = await api("/login", { method: "POST", loginCode: code });
  token = r.token;
  me = r.user;
  store.set("smarthus_token", token);
  store.del("smarthus_code");
  navigator.storage?.persist?.().catch(() => {});
}

async function api(path, { method = "GET", body, loginCode } = {}) {
  const resp = await fetch(API + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { "x-app-token": token } : {}), ...(loginCode ? { "x-app-code": loginCode } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const json = await resp.json().catch(() => ({}));
  if (resp.status === 401 && path !== "/login" && path !== "/me") {
    forget();
    renderLogin();
    throw new Error("Logg inn på nytt");
  }
  if (!resp.ok) throw new Error(json.error || (json.errors || []).join(", ") || `Feil ${resp.status}`);
  return json;
}

const icons = {
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  lamp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4"/><path d="M5 14a7 7 0 0 1 14 0z"/><path d="M10 17.5a2 2 0 0 0 4 0"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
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
  if (!me) {
    // Eldre versjoner lagret selve koden. Bytt den ut med en husket innlogging.
    const oldCode = store.get("smarthus_code");
    if (oldCode && !token) await login(oldCode).catch(() => store.del("smarthus_code"));
    try { me = (await api("/me")).user; } catch { /* ikke innlogget */ }
  }
  if (!me) return renderLogin();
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
      await login(c1);
      start();
    } catch (err) { toast(err.message); }
  };
}

function renderLogin() {
  app.innerHTML = `
    <div class="center"><form class="card" id="f">
      <h2>Smarthus</h2>
      <p>Skriv inn appkoden din. Du trenger bare å gjøre det én gang på denne enheten.</p>
      <label for="c">Appkode</label><input id="c" type="password" autocomplete="current-password" required>
      <button class="primary" type="submit">Logg inn</button>
    </form></div>`;
  document.getElementById("f").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await login(document.getElementById("c").value);
      start();
    } catch (err) { toast(err.message); }
  };
}

// ---------- Hovedvisning ----------

function render() {
  masters.clear();
  renderView();
  syncRanges();
}

function renderView() {
  if (view === "settings") return renderSettings();
  if (view === "scene") return renderSceneEditor();
  if (view === "lamp") return renderLampEditor();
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
    <form class="say" id="say">
      <input id="say-text" type="text" enterkeyhint="go" autocomplete="off" placeholder="F.eks. «stue 30 prosent» eller «kino»" aria-label="Kommando">
      <button class="primary" type="submit">Utfør</button>
    </form>
    ${data ? `
      <div class="section-row">
        <h3 class="section">Mine scener</h3>
        <div class="row-btns">
          ${data.customScenes?.length ? `<button class="link-btn" id="edit-scenes">${editMode ? "Ferdig" : "Endre"}</button>` : ""}
          <button class="link-btn" id="new-scene">${icons.plus}Ny scene</button>
        </div>
      </div>
      ${data.customScenes?.length
        ? `<div class="chips">${data.customScenes.map((s) => `<button class="chip mine ${editMode ? "editing" : ""} ${s.id === activeSceneId ? "active" : ""}" style="--sc:${sceneColor(s.id)}" data-mine="${esc(s.id)}">${esc(s.name)}</button>`).join("")}</div>
           ${editMode ? `<p class="hint">Trykk på en scene for å endre den.</p>` : ""}`
        : `<p class="hint">Trykk «Ny scene», velg lysene og still nivået for hvert av dem.</p>`}
      ${activeSceneCard()}
    ` : ""}
    ${data && data.scenes.length ? `<h3 class="section">Scener fra Hue og Plejd</h3><div class="chips">${data.scenes.map(sceneChip).join("")}</div>` : ""}
    ${rooms.length ? `<h3 class="section">Rom</h3>` : ""}
    ${rooms.map(roomCard).join("")}
    ${data && !rooms.length ? `<div class="empty">Ingen lys funnet ennå. Koble til Plejd og Hue under innstillinger.</div>` : ""}
  `;
  document.getElementById("refresh").onclick = () => refresh(true);
  document.getElementById("settings").onclick = () => { view = "settings"; render(); };
  document.getElementById("say").onsubmit = (e) => {
    e.preventDefault();
    const input = document.getElementById("say-text");
    if (input.value.trim()) sayCommand(input.value.trim());
  };
  document.getElementById("new-scene")?.addEventListener("click", () => openSceneEditor(null));
  document.getElementById("edit-scenes")?.addEventListener("click", () => { editMode = !editMode; render(); });
  app.querySelectorAll("[data-mine]").forEach((el) => {
    el.onclick = () => {
      const s = data.customScenes.find((x) => x.id === el.dataset.mine);
      if (editMode) return openSceneEditor(s);
      setActiveScene(s.id);
      render();
      activateScene(s.id, s.name);
    };
  });
  document.getElementById("close-active")?.addEventListener("click", () => { setActiveScene(null); render(); });
  document.getElementById("save-active")?.addEventListener("click", saveActiveScene);
  bindHome();
}

function sceneChip(s) {
  return `<button class="chip scene" style="--sc:${sceneColor(s.id)}" data-scene="${esc(s.id)}">${esc(s.name)}</button>`;
}

// Hver scene får sin egen farge. Fargen følger plassen i listen, så scener ved siden av hverandre
// alltid er ulike, og samme scene har samme farge overalt i appen.
const SCENE_COLORS = ["#e4572e", "#2f80ed", "#17a398", "#d6457a", "#c98a10", "#43a047", "#0097a7", "#a24bd1", "#8d6e63", "#6d8f1f"];
function sceneColor(id) {
  const mine = data?.customScenes?.findIndex((s) => s.id === id) ?? -1;
  if (mine >= 0) return SCENE_COLORS[mine % SCENE_COLORS.length];
  const other = data?.scenes?.findIndex((s) => s.id === id) ?? -1;
  // Scenene fra Hue og Plejd begynner et annet sted i paletten enn dine egne.
  return SCENE_COLORS[(Math.max(0, other) + 5) % SCENE_COLORS.length];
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
      ${roomItems(r).map((it) => (it.lamp ? lampRow(it.lamp, it.lights, "r:") : lightRow(it.light))).join("")}
      ${r.lights.length > 1 ? `<button class="link-btn add-lamp" data-new-lamp="${i}">${icons.plus}Lag lampe av flere lys</button>` : ""}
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

// ---------- Lamper og mastersliders ----------
// En lampe er flere lys (pærer) samlet under ett navn, med én slider for alle.

const lampList = () => data?.lamps ?? [];
const lampOf = (id) => lampList().find((x) => x.lights.includes(id)) ?? null;
const lampRoom = (lamp) => data?.rooms?.find((r) => r.lights.some((l) => lamp.lights.includes(l.id))) ?? null;
const pct = (v) => (v ? v + " %" : "Av");
const liveLevel = (l) => (l.on ? (l.dimmable ? l.brightness ?? 100 : 100) : 0);
const maxDim = (items) => items.reduce((m, x) => (x.dimmable ? Math.max(m, x.level) : m), 0);

/** Deler lysene i lamper og enkeltlys, i samme rekkefølge som listen. */
function groupByLamp(lights) {
  const out = [], byLamp = new Map();
  for (const l of lights) {
    const lamp = lampOf(l.id);
    if (!lamp) { out.push({ light: l }); continue; }
    if (byLamp.has(lamp.id)) { byLamp.get(lamp.id).lights.push(l); continue; }
    const g = { lamp, lights: [l] };
    byLamp.set(lamp.id, g);
    out.push(g);
  }
  return out;
}

/** Lysene i et rom. En lampe med pærer i flere rom vises bare i det første, med alle pærene. */
function roomItems(r) {
  return groupByLamp(r.lights)
    .filter((it) => !it.lamp || lampRoom(it.lamp) === r)
    .map((it) => (it.lamp ? { lamp: it.lamp, lights: it.lamp.lights.map(findLight).filter(Boolean) } : it));
}

/**
 * Nye nivåer når en masterslider flyttes. Alle lys skaleres likt, så forholdet mellom dem beholdes,
 * og det sterkeste lyset får verdien på slideren. Står alt av, får alle samme nivå.
 * base: [{ id, dimmable, level }] slik lysene sto da du begynte å dra.
 */
function scaleLevels(base, v) {
  const max = maxDim(base);
  return base.map((b) => {
    if (v === 0) return { ...b, level: 0 };
    if (!b.dimmable) return { ...b, level: max === 0 || b.level > 0 ? 100 : 0 };
    if (max === 0) return { ...b, level: v };
    return { ...b, level: b.level ? Math.max(1, Math.round((b.level * v) / max)) : 0 };
  });
}

/** kind: "global" for hele scenen, "lamp" for en lampe. */
function masterSlider(key, label, value, kind = "lamp") {
  return `<input type="range" class="master ${kind}" min="0" max="100" step="1" value="${value}" data-master="${esc(key)}" aria-label="${esc(label)}">`;
}

function bindMasters() {
  app.querySelectorAll("[data-master]").forEach((el) => {
    const key = el.dataset.master;
    const m = masters.get(key);
    if (!m) return;
    let base = null;
    const calc = () => scaleLevels((base ??= m.base()), Number(el.value));
    el.oninput = () => {
      app.querySelectorAll(`[data-mlvl="${CSS.escape(key)}"]`).forEach((t) => (t.textContent = pct(Number(el.value))));
      m.preview(calc());
    };
    el.onchange = () => {
      const levels = calc();
      base = null;
      m.commit(levels);
    };
  });
  app.querySelectorAll("[data-lamp-open]").forEach((el) => {
    el.onclick = () => {
      const k = el.dataset.lampOpen;
      if (openLamps.has(k)) openLamps.delete(k); else openLamps.add(k);
      render();
    };
  });
}

/** Masterslider som styrer lysene med en gang (forsiden). */
function liveMaster(key, lights) {
  masters.set(key, {
    lights,
    // Lys med ukjent status røres ikke av slideren.
    base: () => lights.filter((l) => l.on !== null).map((l) => ({ id: l.id, dimmable: l.dimmable, level: liveLevel(l) })),
    preview: (levels) => {
      for (const x of levels) {
        if (x.level) app.querySelectorAll(`[data-dim="${CSS.escape(x.id)}"]`).forEach((s) => setRange(s, x.level));
      }
    },
    commit: (levels) => setLights(levels.map((x) => ({ id: x.id, on: x.level > 0, brightness: x.dimmable && x.level > 0 ? x.level : undefined }))),
  });
}

function lampRow(lamp, lights, prefix) {
  const key = prefix + lamp.id;
  liveMaster(key, lights);
  const known = lights.filter((l) => l.on !== null);
  const value = maxDim(known.map((l) => ({ dimmable: l.dimmable, level: liveLevel(l) })));
  const anyOn = lights.some((l) => l.on);
  const open = openLamps.has(key);
  return `
    <div class="light lamp ${anyOn ? "on" : ""} ${known.length ? "" : "unknown"}">
      <div class="name">
        <button class="lamp-open ${open ? "open" : ""}" data-lamp-open="${esc(key)}" aria-expanded="${open}" aria-label="Vis pærene i ${esc(lamp.name)}">${icons.chevron}</button>
        <span class="lamp-icon" aria-hidden="true">${icons.lamp}</span>
        <span class="t">${esc(lamp.name)}<small>Lampe · ${lights.length} pærer</small></span>
      </div>
      <label class="switch" aria-label="${esc(lamp.name)}"><input type="checkbox" data-lamp-switch="${esc(key)}" ${anyOn ? "checked" : ""}><span class="track"></span></label>
      ${known.some((l) => l.dimmable) ? `<div class="master-row">${masterSlider(key, "Lysstyrke " + lamp.name, value)}<span class="lvl" data-mlvl="${esc(key)}">${pct(value)}</span></div>` : ""}
    </div>
    ${open ? `<div class="bulbs lamp-bulbs">${lights.map(lightRow).join("")}<button class="link-btn" data-lamp-edit="${esc(lamp.id)}">Endre lampen</button></div>` : ""}`;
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
    el.onclick = () => activateScene(el.dataset.scene, el.textContent);
  });
  app.querySelectorAll("[data-lamp-switch]").forEach((el) => {
    el.onchange = () => {
      const { lights } = masters.get(el.dataset.lampSwitch);
      setLights(lights.map((l) => ({ id: l.id, on: el.checked, brightness: l.dimmable ? l.brightness ?? 100 : undefined })));
    };
  });
  app.querySelectorAll("[data-lamp-edit]").forEach((el) => {
    el.onclick = () => openLampEditor(lampList().find((x) => x.id === el.dataset.lampEdit));
  });
  app.querySelectorAll("[data-new-lamp]").forEach((el) => {
    el.onclick = () => openLampEditor(null, Number(el.dataset.newLamp));
  });
  bindMasters();
}

function setActiveScene(id) {
  activeSceneId = id;
  if (id) store.set("smarthus_active_scene", id);
  else store.del("smarthus_active_scene");
}

const activeScene = () => data?.customScenes?.find((s) => s.id === activeSceneId) ?? null;

// Hvordan et lys står nå, i samme form som i en scene.
function currentAsScene(l) {
  return { id: l.id, on: !!l.on, brightness: l.on && l.dimmable ? l.brightness ?? 100 : undefined };
}

// Lysene i valgt scene, som en egen gruppe. Endringer styrer lysene med en gang,
// men lagres i scenen først når du trykker «Lagre endringer i valgt scene».
function activeSceneCard() {
  const scene = activeScene();
  if (!scene || editMode) return "";
  const lights = scene.lights.map((x) => findLight(x.id)).filter(Boolean);
  const changed = scene.lights.some((x) => {
    const l = findLight(x.id);
    if (!l || l.on === null) return false;
    const now = currentAsScene(l);
    return now.on !== x.on || (now.on && l.dimmable && Math.abs((now.brightness ?? 100) - (x.brightness ?? 100)) > 1);
  });
  liveMaster("s:scene", lights);
  const value = maxDim(lights.filter((l) => l.on !== null).map((l) => ({ dimmable: l.dimmable, level: liveLevel(l) })));
  return `
    <section class="room active-scene" style="--sc:${sceneColor(scene.id)}">
      <div class="room-head">
        <h2><span class="scene-dot"></span>Valgt scene: ${esc(scene.name)}<span class="count">${lights.length} lys</span></h2>
        <button class="link-btn" id="close-active" style="margin-top:0">Lukk</button>
      </div>
      ${lights.some((l) => l.dimmable) ? `
        <div class="master-block">
          <div class="master-head"><span class="global-title">${icons.sun}Hele scenen</span><span class="lvl" data-mlvl="s:scene">${pct(value)}</span></div>
          ${masterSlider("s:scene", "Lysstyrke for hele scenen", value, "global")}
        </div>` : ""}
      ${groupByLamp(lights).map((it) => (it.lamp ? lampRow(it.lamp, it.lights, "s:") : lightRow(it.light))).join("")}
      <button class="primary wide" id="save-active" ${changed ? "" : "disabled"}>Lagre endringer i valgt scene</button>
      <p class="hint" style="margin:8px 0 10px">${changed ? "Du har endringer som ikke er lagret i scenen." : "Endre lysene over. Scenen endres først når du lagrer."}</p>
    </section>`;
}

async function saveActiveScene(e) {
  const scene = activeScene();
  if (!scene) return;
  e.target.disabled = true;
  const lights = scene.lights.map((x) => {
    const l = findLight(x.id);
    return l && l.on !== null ? currentAsScene(l) : x;
  });
  try {
    await api("/scenes/save", { method: "POST", body: { id: scene.id, name: scene.name, lights } });
    scene.lights = lights;
    toast(`Endringene i «${scene.name}» er lagret`);
    render();
  } catch (err) { toast(err.message); e.target.disabled = false; }
}

async function activateScene(id, name) {
  try {
    await api("/scene", { method: "POST", body: { id } });
    toast(`«${name}» er aktivert`);
    setTimeout(() => refresh(), 1500);
  } catch (e) { toast(e.message); }
}

// Samme kommandoer som Siri-snarveien bruker. Mikrofonen på tastaturet fungerer også her.
async function sayCommand(text) {
  try {
    const resp = await fetch(API + "/say", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { "x-app-token": token } : {}) },
      body: JSON.stringify({ text }),
    });
    const reply = await resp.text();
    if (!resp.ok) throw new Error((() => { try { return JSON.parse(reply).error; } catch { return reply; } })());
    toast(reply);
    const input = document.getElementById("say-text");
    if (input) input.value = "";
    setTimeout(() => refresh(), 1200);
  } catch (e) { toast(e.message); }
}

// ---------- Egne scener ----------

function openSceneEditor(scene) {
  // Redigering endrer ingenting på lysene. Bare «Prøv nå» og selve scenen gjør det.
  const lights = new Map();
  if (scene) for (const l of scene.lights) lights.set(l.id, { on: l.on, brightness: l.brightness });
  draft = { id: scene?.id, name: scene?.name ?? "", lights };
  view = "scene";
  render();
  window.scrollTo(0, 0);
}

// Nivået et lys har i scenen: 0 betyr av.
const levelOf = (d) => (d.on ? d.brightness ?? 100 : 0);
function setLevel(id, level) {
  const l = findLight(id);
  const d = draft.lights.get(id);
  if (!d) return;
  d.on = level > 0;
  d.brightness = d.on && l?.dimmable ? level : undefined;
}
/** Masterslider i sceneredigeringen. Hva den gjør, settes når siden bindes. */
function draftMaster(key, lights) {
  masters.set(key, {
    lights,
    base: () => lights.filter((l) => draft.lights.has(l.id)).map((l) => ({ id: l.id, dimmable: l.dimmable, level: levelOf(draft.lights.get(l.id)) })),
  });
}

// Når et lys krysses av, foreslås nivået det har nå (eller 100 % hvis det er av).
const suggested = (l) => ({ on: true, brightness: l.dimmable ? (l.on && l.brightness) || 100 : undefined });

function renderSceneEditor() {
  const rooms = data?.rooms ?? [];
  const included = rooms.flatMap((r) => r.lights).filter((l) => draft.lights.has(l.id));
  const dimmables = included.filter((l) => l.dimmable);
  const draftItems = (lights) => lights.filter((l) => draft.lights.has(l.id)).map((l) => ({ dimmable: l.dimmable, level: levelOf(draft.lights.get(l.id)) }));
  const sceneValue = maxDim(draftItems(included));
  draftMaster("scene", included);
  const row = (l) => {
    const d = draft.lights.get(l.id);
    const lvl = d ? levelOf(d) : 0;
    return `
      <div class="light scene-light ${d ? "" : "excluded"}">
        <label class="name inc"><input type="checkbox" data-inc="${esc(l.id)}" ${d ? "checked" : ""}><span class="t">${esc(l.name)}</span><span class="badge">${l.source === "hue" ? "Hue" : "Plejd"}</span></label>
        ${!d ? `<span class="muted-small">ikke med</span>`
          : l.dimmable ? `<span class="lvl" data-lvl="${esc(l.id)}">${lvl ? lvl + " %" : "Av"}</span>`
          : `<button class="toggle ${d.on ? "is-on" : ""}" data-tog="${esc(l.id)}">${d.on ? "På" : "Av"}</button>`}
        ${d && l.dimmable ? `<input type="range" min="0" max="100" step="1" value="${lvl}" data-sdim="${esc(l.id)}" aria-label="Nivå ${esc(l.name)}">` : ""}
      </div>`;
  };
  // En lampe vises som én rad med egen masterslider. Pilen viser pærene hver for seg.
  const lampBlock = (lamp, lights) => {
    const key = "lamp:" + lamp.id;
    const inc = lights.filter((l) => draft.lights.has(l.id));
    const all = inc.length === lights.length;
    draftMaster(key, inc);
    const value = maxDim(draftItems(inc));
    const anyOn = inc.some((l) => draft.lights.get(l.id).on);
    const open = openLamps.has(key);
    return `
      <div class="light scene-light lamp ${inc.length ? "" : "excluded"}">
        <div class="name">
          <button class="lamp-open ${open ? "open" : ""}" data-lamp-open="${esc(key)}" aria-expanded="${open}" aria-label="Vis pærene i ${esc(lamp.name)}">${icons.chevron}</button>
          <label class="inc"><input type="checkbox" data-lamp-inc="${esc(lamp.id)}" ${all ? "checked" : ""} ${inc.length && !all ? "data-partial" : ""}><span class="lamp-icon" aria-hidden="true">${icons.lamp}</span><span class="t">${esc(lamp.name)}<small>Lampe · ${lights.length} pærer</small></span></label>
        </div>
        ${!inc.length ? `<span class="muted-small">ikke med</span>`
          : inc.some((l) => l.dimmable) ? `<span class="lvl" data-mlvl="${esc(key)}">${pct(value)}</span>`
          : `<button class="toggle ${anyOn ? "is-on" : ""}" data-lamp-tog="${esc(key)}">${anyOn ? "På" : "Av"}</button>`}
        ${inc.some((l) => l.dimmable) ? masterSlider(key, "Nivå " + lamp.name, value) : ""}
      </div>
      ${open ? `<div class="bulbs lamp-bulbs">${lights.map(row).join("")}</div>` : ""}`;
  };
  app.innerHTML = `
    <header class="top">
      <div style="display:flex;align-items:center;gap:10px">
        <button class="icon-btn" id="back" aria-label="Tilbake">${icons.back}</button>
        <h1>${draft.id ? "Endre scene" : "Ny scene"}</h1>
      </div>
    </header>
    <div class="card">
      <label for="sn">Navn på scenen</label>
      <input id="sn" type="text" maxlength="60" value="${esc(draft.name)}" placeholder="F.eks. Kino eller Middag" autocomplete="off">
      <p class="hint" style="margin-top:10px">Kryss av lysene som skal være med, og still nivået. Lysene endres ikke mens du redigerer. Trykk «Prøv nå» for å se scenen. Navnet er det du sier til Siri.</p>
    </div>
    <div class="card global ${dimmables.length ? "" : "disabled"}" ${draft.id ? `style="--sc:${sceneColor(draft.id)}"` : ""}>
      <div class="room-head"><h2 class="global-title">${icons.sun}Hele scenen</h2><span class="lvl" data-mlvl="scene">${dimmables.length ? pct(sceneValue) : ""}</span></div>
      ${dimmables.length
        ? `${masterSlider("scene", "Nivå for hele scenen", sceneValue, "global")}
           <p class="hint">${included.length} lys valgt. Demp eller skru opp hele scenen. Forholdet mellom lysene beholdes.</p>`
        : `<p class="hint">${included.length ? "Ingen av de valgte lysene kan dimmes." : "Velg lys under først."}</p>`}
    </div>
    ${rooms.map((r, i) => r.lights.length ? `
      <section class="room">
        <div class="room-head">
          <h2>${esc(r.name)}</h2>
          <label class="all"><input type="checkbox" data-room-inc="${i}" ${r.lights.every((l) => draft.lights.has(l.id)) ? "checked" : ""}>Alle</label>
        </div>
        ${roomItems(r).map((it) => (it.lamp ? lampBlock(it.lamp, it.lights) : row(it.light))).join("")}
      </section>` : "").join("")}
    <div class="row-btns sticky">
      <button class="secondary" id="test">Prøv nå</button>
      <button class="primary grow" id="save">Lagre scene</button>
    </div>
    ${draft.id ? `<button class="secondary wide danger" id="delete">Slett scenen</button>` : ""}
  `;
  const close = () => { view = "home"; draft = null; render(); };
  document.getElementById("back").onclick = close;
  document.getElementById("sn").oninput = (e) => { draft.name = e.target.value; };
  app.querySelectorAll("[data-inc]").forEach((el) => {
    el.onchange = () => {
      const l = findLight(el.dataset.inc);
      if (el.checked) draft.lights.set(l.id, suggested(l));
      else draft.lights.delete(l.id);
      render();
    };
  });
  app.querySelectorAll("[data-room-inc]").forEach((el) => {
    el.onchange = () => {
      for (const l of rooms[Number(el.dataset.roomInc)].lights) {
        if (el.checked && !draft.lights.has(l.id)) draft.lights.set(l.id, suggested(l));
        if (!el.checked) draft.lights.delete(l.id);
      }
      render();
    };
  });
  const showLevel = (id) => {
    const lv = levelOf(draft.lights.get(id));
    const t = app.querySelector(`[data-lvl="${CSS.escape(id)}"]`);
    if (t) t.textContent = lv ? lv + " %" : "Av";
  };
  app.querySelectorAll("[data-sdim]").forEach((el) => {
    el.oninput = () => { setLevel(el.dataset.sdim, Number(el.value)); showLevel(el.dataset.sdim); };
    el.onchange = () => render(); // oppdaterer mastersliderne
  });
  app.querySelectorAll("[data-tog]").forEach((el) => {
    el.onclick = () => { const d = draft.lights.get(el.dataset.tog); d.on = !d.on; render(); };
  });
  app.querySelectorAll("[data-partial]").forEach((el) => (el.indeterminate = true));
  app.querySelectorAll("[data-lamp-inc]").forEach((el) => {
    el.onchange = () => {
      const lamp = lampList().find((x) => x.id === el.dataset.lampInc);
      for (const l of lamp.lights.map(findLight).filter(Boolean)) {
        if (el.checked && !draft.lights.has(l.id)) draft.lights.set(l.id, suggested(l));
        if (!el.checked) draft.lights.delete(l.id);
      }
      render();
    };
  });
  app.querySelectorAll("[data-lamp-tog]").forEach((el) => {
    el.onclick = () => {
      const { lights } = masters.get(el.dataset.lampTog);
      const on = !lights.some((l) => draft.lights.get(l.id).on);
      for (const l of lights) draft.lights.get(l.id).on = on;
      render();
    };
  });
  // Mastersliderne endrer bare scenen her, ikke lysene.
  for (const m of masters.values()) {
    m.preview = (levels) => {
      for (const x of levels) {
        setLevel(x.id, x.level);
        app.querySelectorAll(`[data-sdim="${CSS.escape(x.id)}"]`).forEach((s) => setRange(s, x.level));
        showLevel(x.id);
      }
    };
    m.commit = (levels) => { m.preview(levels); render(); };
  }
  bindMasters();
  const lightsList = () => [...draft.lights].map(([id, d]) => ({ id, on: d.on, brightness: d.on ? d.brightness : undefined }));
  document.getElementById("test").onclick = async () => {
    if (!draft.lights.size) return toast("Velg minst ett lys først");
    try {
      await api("/lights", { method: "POST", body: { lights: lightsList() } });
      toast("Lysene viser scenen nå");
    } catch (e) { toast(e.message); }
  };
  document.getElementById("save").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api("/scenes/save", { method: "POST", body: { id: draft.id, name: draft.name, lights: lightsList() } });
      toast(`Scenen «${r.scene.name}» er lagret`);
      close();
      refresh();
    } catch (err) { toast(err.message); e.target.disabled = false; }
  };
  document.getElementById("delete")?.addEventListener("click", async () => {
    if (!confirm(`Slette scenen «${draft.name}»?`)) return;
    try {
      await api("/scenes/delete", { method: "POST", body: { id: draft.id } });
      toast("Scenen er slettet");
      editMode = false;
      close();
      refresh();
    } catch (err) { toast(err.message); }
  });
}

// ---------- Lamper ----------

function openLampEditor(lamp, roomIndex) {
  const rooms = data?.rooms ?? [];
  const room = roomIndex ?? (lamp ? rooms.indexOf(lampRoom(lamp)) : 0);
  lampDraft = { id: lamp?.id, name: lamp?.name ?? "", lights: new Set(lamp?.lights ?? []), room: Math.max(0, room) };
  view = "lamp";
  render();
  window.scrollTo(0, 0);
}

function renderLampEditor() {
  const rooms = data?.rooms ?? [];
  // Rommet lampen står i vises først.
  const order = [rooms[lampDraft.room], ...rooms.filter((_, i) => i !== lampDraft.room)].filter((r) => r?.lights.length);
  const row = (l) => {
    const other = lampOf(l.id);
    const elsewhere = other && other.id !== lampDraft.id ? other : null;
    const picked = lampDraft.lights.has(l.id);
    return `
      <div class="light scene-light ${picked ? "" : "excluded"}">
        <label class="name inc"><input type="checkbox" data-pick="${esc(l.id)}" ${picked ? "checked" : ""}><span class="t">${esc(l.name)}</span><span class="badge">${l.source === "hue" ? "Hue" : "Plejd"}</span></label>
        ${elsewhere ? `<span class="muted-small">i ${esc(elsewhere.name)}</span>` : ""}
      </div>`;
  };
  app.innerHTML = `
    <header class="top">
      <div style="display:flex;align-items:center;gap:10px">
        <button class="icon-btn" id="back" aria-label="Tilbake">${icons.back}</button>
        <h1>${lampDraft.id ? "Endre lampe" : "Ny lampe"}</h1>
      </div>
    </header>
    <div class="card">
      <label for="ln">Navn på lampen</label>
      <input id="ln" type="text" maxlength="60" value="${esc(lampDraft.name)}" placeholder="F.eks. Taklampe stue" autocomplete="off">
      <p class="hint" style="margin-top:10px">Kryss av pærene som sitter i lampen. Lampen får én slider som demper alle pærene samtidig, og pærene vises samlet under lampen. Et lys kan bare være i én lampe. Du kan også si navnet til Siri, f.eks. «${esc(lampDraft.name || "taklampe")} 40 prosent».</p>
    </div>
    ${order.map((r) => `
      <section class="room">
        <div class="room-head"><h2>${esc(r.name)}</h2></div>
        ${r.lights.map(row).join("")}
      </section>`).join("")}
    <div class="row-btns sticky">
      <button class="primary grow" id="save">Lagre lampe</button>
    </div>
    ${lampDraft.id ? `<button class="secondary wide danger" id="delete">Slett lampen</button>` : ""}
  `;
  const close = () => { view = "home"; lampDraft = null; render(); };
  document.getElementById("back").onclick = close;
  document.getElementById("ln").oninput = (e) => { lampDraft.name = e.target.value; };
  app.querySelectorAll("[data-pick]").forEach((el) => {
    el.onchange = () => {
      if (el.checked) lampDraft.lights.add(el.dataset.pick); else lampDraft.lights.delete(el.dataset.pick);
      el.closest(".light").classList.toggle("excluded", !el.checked);
    };
  });
  document.getElementById("save").onclick = async (e) => {
    if (!lampDraft.lights.size) return toast("Velg minst ett lys først");
    e.target.disabled = true;
    try {
      const r = await api("/lamps/save", { method: "POST", body: { id: lampDraft.id, name: lampDraft.name, lights: [...lampDraft.lights] } });
      data.lamps = r.lamps;
      toast(`Lampen «${r.lamp.name}» er lagret`);
      close();
    } catch (err) { toast(err.message); e.target.disabled = false; }
  };
  document.getElementById("delete")?.addEventListener("click", async () => {
    if (!confirm(`Slette lampen «${lampDraft.name}»? Pærene blir vanlige lys igjen.`)) return;
    try {
      const r = await api("/lamps/delete", { method: "POST", body: { id: lampDraft.id } });
      data.lamps = r.lamps;
      toast("Lampen er slettet");
      close();
    } catch (err) { toast(err.message); }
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
  if (busy || drag) return; // ikke tegn siden på nytt midt i et drag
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
  let st = null, meInfo = null;
  try { [st, meInfo] = await Promise.all([api("/status"), api("/me")]); } catch (e) { toast(e.message); }
  const isMain = !!meInfo?.user?.main;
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

    <div class="card" id="huecard">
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
      <h2>Styr med Siri</h2>
      <p>Lag en snarvei på iPhone, så kan du si «Hei Siri, Smarthus» og så for eksempel «kino», «stue 30 prosent», «soverom mørkere», «slå av alt» eller «lagre scene middag».</p>
      <ol>
        <li>Åpne appen <b>Snarveier</b>, trykk <b>+</b> og gi snarveien navnet <b>Smarthus</b>.</li>
        <li>Legg til handlingen <b>Diktér tekst</b> (språk: norsk bokmål).</li>
        <li>Legg til <b>Hent innholdet i URL</b>. Lim inn adressen under. Trykk pilen og velg metode <b>POST</b>.
          <code class="copy">${esc(API + "/say")}</code></li>
        <li>Under <b>Overskrifter</b>: legg til nøkkelen <code>x-app-code</code> med appkoden din som verdi.</li>
        <li>Under <b>Forespørselsinnhold</b>: velg <b>JSON</b>, legg til tekstfeltet <code>text</code> og velg <b>Diktert tekst</b> som verdi.</li>
        <li>Legg til <b>Les opp tekst</b> til slutt, med <b>Innhold i URL</b>. Da svarer Siri deg.</li>
      </ol>
      <p>Vil du ha en egen snarvei for én scene, f.eks. «Hei Siri, kinokveld», lag en kopi og bytt ut «Diktér tekst» med en fast <b>Tekst</b>-handling der det står «kino».</p>
      <p>Hjemme i appen kan du også bruke mikrofonen på tastaturet i kommandofeltet øverst.</p>
    </div>

    ${isMain ? `
    <div class="card" id="users">
      <h2>Brukere</h2>
      <p>Hver bruker har sin egen appkode og sine egne scener. Lysene og tilkoblingene til Plejd og Hue er felles.</p>
      ${(meInfo.users ?? []).map((u) => `
        <div class="user-row">
          <span>${esc(u.name)}${u.main ? ` <span class="badge">deg</span>` : ""}</span>
          ${u.main ? `<button class="link-btn" data-rename-main style="margin-top:0">Endre navn</button>` : `<button class="link-btn danger" data-remove-user="${esc(u.id)}" data-name="${esc(u.name)}" style="margin-top:0">Fjern</button>`}
        </div>`).join("")}
      <form id="adduser">
        <h3 class="section" style="margin:16px 0 0">Legg til bruker</h3>
        <label for="un">Navn</label><input id="un" type="text" autocomplete="off" required maxlength="40">
        <label for="uc1">Appkode for brukeren</label><input id="uc1" type="password" autocomplete="new-password" inputmode="numeric" required minlength="6">
        <label for="uc2">Gjenta appkoden</label><input id="uc2" type="password" autocomplete="new-password" inputmode="numeric" required minlength="6">
        <button class="primary" type="submit">Legg til</button>
      </form>
    </div>` : ""}

    <div class="card">
      <h2>Denne enheten</h2>
      ${meInfo?.user ? `<p>Logget inn som <b>${esc(meInfo.user.name)}</b>. Innloggingen huskes, så du slipper å skrive koden igjen.</p>` : ""}
      <p>Legg appen på hjemskjermen: i Safari trykker du Del og så «Legg til på Hjem-skjerm». I Chrome velger du menyen og «Legg til på startskjermen».</p>
      <button class="secondary" id="logout">Logg ut av appen</button>
    </div>
  `;

  document.getElementById("back").onclick = () => { view = "home"; render(); refresh(); };
  document.getElementById("logout").onclick = async () => {
    await api("/logout", { method: "POST" }).catch(() => {});
    forget();
    data = null;
    start();
  };
  if (!isMain) {
    // Andre brukere ser bare status for tilkoblingene.
    document.getElementById("plejd").outerHTML = `<div class="card"><h2>Plejd og Hue</h2>${line("Plejd", st?.plejd, s.plejd?.error)}${line("Hue", st?.hue, s.hue?.error)}<p>Tilkoblingene styres av hovedbrukeren.</p></div>`;
    document.getElementById("huecard").remove();
  }
  document.getElementById("adduser")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const c1 = document.getElementById("uc1").value, c2 = document.getElementById("uc2").value;
    if (c1 !== c2) return toast("Kodene er ikke like");
    try {
      const r = await api("/users/add", { method: "POST", body: { name: document.getElementById("un").value, code: c1 } });
      toast(`${r.user.name} er lagt til. Logg inn med den nye koden på telefonen deres.`);
      renderSettings();
    } catch (err) { toast(err.message); }
  });
  app.querySelectorAll("[data-remove-user]").forEach((el) => {
    el.onclick = async () => {
      if (!confirm(`Fjerne ${el.dataset.name}? Scenene til ${el.dataset.name} slettes også.`)) return;
      try {
        await api("/users/remove", { method: "POST", body: { id: el.dataset.removeUser } });
        toast(`${el.dataset.name} er fjernet`);
        renderSettings();
      } catch (err) { toast(err.message); }
    };
  });
  app.querySelector("[data-rename-main]")?.addEventListener("click", async () => {
    const name = prompt("Hva heter du?", meInfo.user.name);
    if (!name) return;
    try { await api("/users/rename-main", { method: "POST", body: { name } }); renderSettings(); } catch (err) { toast(err.message); }
  });

  if (isMain) document.getElementById("plejd").onsubmit = async (e) => {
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
    if (document.visibilityState === "visible" && view === "home" && me) refresh();
  }, 30_000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && view === "home" && me && data) refresh();
});

// ---------- Sliderne ----------
// Sliderne er tegnet selv (se style.css). Fyllet følger verdien gjennom --f (0 til 1).

function fillRange(el) {
  const min = Number(el.min) || 0, max = Number(el.max) || 100;
  el.style.setProperty("--f", String((Number(el.value) - min) / (max - min || 1)));
}
function setRange(el, v) {
  el.value = v;
  fillRange(el);
}

// Etter hver tegning: fyll riktig, og la samme endring bare sendes én gang
// (både telefonens egen slider og trykk-på-sporet under kan melde den).
function syncRanges() {
  app.querySelectorAll('input[type="range"]').forEach((el) => {
    fillRange(el);
    const fn = el.onchange;
    if (!fn) return;
    let last = null, at = 0;
    el.onchange = (e) => {
      const now = performance.now();
      if (el.value === last && now - at < 1500) return;
      last = el.value;
      at = now;
      fn.call(el, e);
    };
  });
}
document.addEventListener("input", (e) => {
  if (e.target instanceof HTMLInputElement && e.target.type === "range") fillRange(e.target);
}, true);

// Lettere å få tak i sliderne med fingeren: trykk hvor som helst på sporet for å hoppe dit,
// eller dra sidelengs fra hvor som helst. Dra opp eller ned ruller siden som før.
let drag = null;
function rangeValueAt(el, x) {
  const r = el.getBoundingClientRect();
  const thumb = parseFloat(getComputedStyle(el).getPropertyValue("--thumb")) || 28;
  const f = Math.min(1, Math.max(0, (x - r.left - thumb / 2) / (r.width - thumb)));
  const min = Number(el.min) || 0, max = Number(el.max) || 100, step = Number(el.step) || 1;
  return Math.round((min + f * (max - min)) / step) * step;
}
function dragTo(x) {
  const v = String(rangeValueAt(drag.el, x));
  if (drag.el.value === v) return;
  drag.el.value = v;
  drag.el.dispatchEvent(new Event("input", { bubbles: true }));
}
function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  if (!cancelled && !d.moving && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 10) dragTo(e.clientX); // et trykk
  drag = null;
  if (d.el.value !== d.start && (d.moving || !cancelled)) d.el.dispatchEvent(new Event("change", { bubbles: true }));
}
app.addEventListener("pointerdown", (e) => {
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || el.type !== "range" || e.pointerType === "mouse" || el.disabled) return;
  drag = { el, id: e.pointerId, x: e.clientX, y: e.clientY, start: el.value, moving: false };
});
window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.moving) {
    const dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
    if (dx < 6 || dx < dy) return;
    drag.moving = true;
  }
  dragTo(e.clientX);
});
window.addEventListener("pointerup", (e) => endDrag(e, false));
window.addEventListener("pointercancel", (e) => endDrag(e, true));

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
schedulePoll();
start();
