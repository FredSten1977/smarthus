import { test } from "node:test";
import { deepStrictEqual as eq } from "node:assert/strict";
import { parse, commandsFor, type VoiceRoom } from "./voice.ts";

const L = (id: string, name: string, on = false, brightness: number | null = null, dimmable = true) => ({ id, name, on, brightness, dimmable });
const rooms: VoiceRoom[] = [
  { name: "Stue", lights: [L("plejd:1", "Taklys", true, 80), L("hue:a", "Leselampe", false, 40)] },
  { name: "Kjøkken", lights: [L("plejd:2", "Benk", false, null, false)] },
  { name: "Soverom", lights: [L("hue:b", "Nattbord", true, 50)] },
];
const scenes = [{ id: "egen:1", name: "Kino" }, { id: "hue:s", name: "Lesing" }];
const p = (t: string) => parse(t, rooms, scenes);

test("scene ved navn", () => {
  eq(p("Kino").kind, "scene");
  eq(p("aktiver scenen lesing"), { kind: "scene", scene: scenes[1] });
});

test("rom med prosent", () => {
  const i = p("Stua 30 %");
  eq(i.kind === "set" && [i.label, i.brightness, i.lights.length], ["Stue", 30, 2]);
  const j = p("sett lyset på kjøkkenet til femti prosent");
  eq(j.kind === "set" && [j.label, j.brightness], ["Kjøkken", 50]);
});

test("av og på", () => {
  eq(p("slå av soverommet").kind === "set" && (p("slå av soverommet") as any).on, false);
  const i = p("slå på leselampen");
  eq(i.kind === "set" && [i.label, i.on], ["Leselampe", true]);
});

test("alt av", () => {
  const i = p("slå av alt");
  eq(i.kind === "set" && [i.lights.length, i.on], [4, false]);
});

test("lysere og mørkere", () => {
  const i = p("stue lysere");
  if (i.kind !== "set") throw new Error(i.kind);
  eq(commandsFor(i), [{ id: "plejd:1", on: true, brightness: 100 }, { id: "hue:a", on: true, brightness: 20 }]);
  const j = p("soverom mørkere");
  if (j.kind !== "set") throw new Error(j.kind);
  eq(commandsFor(j), [{ id: "hue:b", on: true, brightness: 30 }]);
});

test("lagre scene", () => {
  eq(p("lagre scene kino"), { kind: "save", name: "Kino" });
  eq(p("Lagre som scene middag"), { kind: "save", name: "Middag" });
});

test("ikke forstått", () => {
  eq(p("hva er klokka").kind, "unknown");
});

test("lampe med flere pærer styres som én", () => {
  const lamp = { name: "Taklampe", lights: [L("plejd:7", "Taklampe 1", true, 60), L("plejd:8", "Taklampe 2", true, 30)] };
  const withLamp: VoiceRoom[] = [...rooms, { name: "Gang", lights: lamp.lights }];
  const i = parse("taklampen 20 prosent", withLamp, scenes, [lamp]);
  eq(i.kind === "set" && [i.label, i.brightness, i.lights.map((l) => l.id)], ["Taklampe", 20, ["plejd:7", "plejd:8"]]);
});
