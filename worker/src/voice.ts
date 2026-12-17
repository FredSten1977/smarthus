// Forstår enkle norske kommandoer, f.eks. fra Siri eller mikrofonen på tastaturet:
//   «kino»  «scene kino»  «stue 30 prosent»  «slå av kjøkkenet»  «soverom lysere»
//   «slå av alt»  «lagre scene kino»
// Denne filen bare tolker teksten. Selve styringen skjer i index.ts.

export interface VoiceLight { id: string; name: string; on: boolean | null; brightness: number | null; dimmable: boolean }
export interface VoiceRoom { name: string; lights: VoiceLight[] }
export interface VoiceScene { id: string; name: string }

export type Intent =
  | { kind: "scene"; scene: VoiceScene }
  | { kind: "save"; name: string }
  | { kind: "set"; label: string; lights: VoiceLight[]; on: boolean; brightness?: number; step?: number }
  | { kind: "unknown" };

const NUMBER_WORDS: Record<string, number> = {
  null: 0, to: 2, tre: 3, fire: 4, fem: 5, seks: 6, sju: 7, syv: 7, åtte: 8, ni: 9, ti: 10,
  femten: 15, tjue: 20, tjuefem: 25, tretti: 30, trettifem: 35, førti: 40, førtifem: 45, femti: 50,
  femtifem: 55, seksti: 60, sekstifem: 65, sytti: 70, syttifem: 75, åtti: 80, åttifem: 85, nitti: 90,
  nittifem: 95, hundre: 100, full: 100, fullt: 100, halv: 50, halvt: 50, maks: 100,
};
const OFF = new Set(["av", "slukk", "slukke", "slokk", "slokke", "skru-av"]);
const UP = new Set(["lysere", "opp", "økt", "øk", "mer"]);
const DOWN = new Set(["mørkere", "ned", "dimm", "dim", "dimme", "mindre", "svakere"]);
const ALL = new Set(["alt", "alle", "overalt", "huset"]);
export function normalize(s: string): string[] {
  return s
    .toLocaleLowerCase("nb")
    .replace(/%/g, " prosent ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function lev(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

/** Like nok ord? Tåler bøyning (stue/stua/stuen) og en liten feilhøring. */
function wordMatch(said: string, name: string): boolean {
  if (said === name) return true;
  if (/^\d+$/.test(said) || /^\d+$/.test(name)) return false;
  const [s, l] = said.length < name.length ? [said, name] : [name, said];
  if (s.length >= 3 && l.startsWith(s.replace(/e$/, "")) && l.length - s.length <= 3) return true;
  // stue/stua: samme stamme, ulik endelse
  if (s.length >= 4 && s.slice(0, -1) === l.slice(0, s.length - 1) && l.length - s.length <= 2) return true;
  return Math.min(said.length, name.length) >= 5 && lev(said, name) <= 1;
}

interface Match { start: number; len: number; score: number }

/** Finner navnet i teksten. Returnerer hvor, eller null. */
function findName(words: string[], name: string): Match | null {
  const n = normalize(name);
  if (!n.length) return null;
  let best: Match | null = null;
  for (let i = 0; i + n.length <= words.length; i++) {
    if (n.every((w, k) => wordMatch(words[i + k], w))) {
      const score = n.join(" ").length;
      if (!best || score > best.score) best = { start: i, len: n.length, score };
    }
  }
  return best;
}

function parseNumber(words: string[]): number | undefined {
  for (const w of words) {
    if (/^\d{1,3}$/.test(w)) return Math.max(0, Math.min(100, Number(w)));
    if (w in NUMBER_WORDS) return NUMBER_WORDS[w];
  }
  return undefined;
}

/** groups er lamper: flere lys med ett navn. De tolkes som et rom. */
export function parse(text: string, rooms: VoiceRoom[], scenes: VoiceScene[], groups: VoiceRoom[] = []): Intent {
  const words = normalize(text);
  if (!words.length) return { kind: "unknown" };

  // «lagre scene kino» / «lagre som kino»
  const saveAt = words.findIndex((w) => w === "lagre" || w === "lagr");
  if (saveAt >= 0) {
    const rest = words.slice(saveAt + 1).filter((w) => !["som", "scene", "scenen", "en", "ny"].includes(w));
    const name = rest.join(" ").trim();
    if (name) {
      // Bruk samme skrivemåte som en scene som finnes fra før.
      const existing = scenes.find((s) => normalize(s.name).join(" ") === name);
      return { kind: "save", name: existing?.name ?? name.charAt(0).toLocaleUpperCase("nb") + name.slice(1) };
    }
  }

  const sceneWord = words.includes("scene") || words.includes("scenen");
  type Cand = { type: "scene" | "room" | "light"; m: Match; scene?: VoiceScene; room?: VoiceRoom; light?: VoiceLight };
  const cands: Cand[] = [];
  for (const s of scenes) { const m = findName(words, s.name); if (m) cands.push({ type: "scene", m, scene: s }); }
  for (const r of [...rooms, ...groups]) { const m = findName(words, r.name); if (m) cands.push({ type: "room", m, room: r }); }
  for (const r of rooms) for (const l of r.lights) { const m = findName(words, l.name); if (m) cands.push({ type: "light", m, light: l }); }

  const rank = (c: Cand) => c.m.score * 10 + (c.type === "scene" ? (sceneWord ? 50 : 2) : c.type === "room" ? 1 : 0);
  cands.sort((a, b) => rank(b) - rank(a));
  const best = cands[0];

  const leftover = best ? [...words.slice(0, best.m.start), ...words.slice(best.m.start + best.m.len)] : words;
  const off = leftover.some((w) => OFF.has(w));
  const up = leftover.some((w) => UP.has(w));
  const down = leftover.some((w) => DOWN.has(w));
  const num = parseNumber(leftover);
  const hasAction = off || up || down || num !== undefined || leftover.includes("på") || leftover.includes("tenn");

  // En scene aktiveres bare når det ikke også er sagt noe som «av» eller «30 prosent».
  if (best?.type === "scene" && (!hasAction || sceneWord)) return { kind: "scene", scene: best.scene! };

  const target = best?.type === "scene" ? cands.find((c) => c.type !== "scene") : best;
  const everything = leftover.some((w) => ALL.has(w)) && (!target || target.type !== "light");
  if (!target && !everything) return { kind: "unknown" };

  const lights = everything ? rooms.flatMap((r) => r.lights) : target!.type === "room" ? target!.room!.lights : [target!.light!];
  const label = everything ? "alle lys" : target!.type === "room" ? target!.room!.name : target!.light!.name;
  if (off || num === 0) return { kind: "set", label, lights, on: false };
  if (up) return { kind: "set", label, lights, on: true, step: 20 };
  if (down) return { kind: "set", label, lights, on: true, step: -20 };
  return { kind: "set", label, lights, on: true, brightness: num };
}

/** Lager lyskommandoer for en «set»-kommando. Relativ endring tar utgangspunkt i nåværende lysstyrke. */
export function commandsFor(intent: Extract<Intent, { kind: "set" }>) {
  return intent.lights.map((l) => {
    if (!intent.on) return { id: l.id, on: false };
    if (!l.dimmable) return { id: l.id, on: true };
    if (intent.step !== undefined) {
      const now = l.on ? l.brightness ?? 100 : 0;
      return { id: l.id, on: true, brightness: Math.max(5, Math.min(100, now + intent.step)) };
    }
    return { id: l.id, on: true, brightness: intent.brightness ?? (l.on ? l.brightness ?? 100 : 100) };
  });
}

export function replyFor(intent: Intent, savedCount?: number): string {
  switch (intent.kind) {
    case "scene": return `${intent.scene.name} er aktivert.`;
    case "save": return `Lagret scenen ${intent.name} med ${savedCount ?? 0} lys.`;
    case "set": {
      const l = intent.label.charAt(0).toLocaleUpperCase("nb") + intent.label.slice(1);
      if (!intent.on) return `${l} er slått av.`;
      if (intent.step !== undefined) return `${l} er ${intent.step > 0 ? "lysere" : "dempet"}.`;
      if (intent.brightness !== undefined) return `${l} er satt til ${intent.brightness} prosent.`;
      return `${l} er slått på.`;
    }
    default: return "Det skjønte jeg ikke. Si for eksempel «stue 30 prosent», «slå av alt» eller navnet på en scene.";
  }
}
