import { test } from "node:test";
import { deepStrictEqual as assertEquals } from "node:assert/strict";
import { buildMeshPublish, decodePush, fromWsPacket, parseMeshState, parseSite, sceneCommand, setLevelCommand, toWsPacket, unb64, b64 } from "./plejd.ts";

test("setLevelCommand bygger 0x0098 med DontRespond", () => {
  assertEquals([...setLevelCommand(11, true, 200)], [11, 0x01, 0x10, 0x00, 0x98, 1, 200, 200]);
});

test("ws-pakke: type, opkode little-endian, lengde, data", () => {
  const p = toWsPacket(setLevelCommand(11, true, 200));
  assertEquals(p.length, 23);
  assertEquals([...p.slice(0, 7)], [0x10, 0x98, 0x00, 3, 1, 200, 200]);
  assertEquals([...fromWsPacket(p, 11)], [...setLevelCommand(11, true, 200)]);
});

test("scene går til adresse 0", () => {
  assertEquals([...sceneCommand(4)], [0, 1, 0x10, 0x00, 0x21, 4]);
});

test("publish-konvolutt", () => {
  const m = buildMeshPublish(setLevelCommand(11, false, 0));
  const inner = JSON.parse(new TextDecoder().decode(unb64(m.data)));
  assertEquals(inner.index, 11);
  assertEquals(m.topic, ["mesh.in"]);
  assertEquals(unb64(inner.raw).length, 23);
});

test("MeshStateReply tolkes", () => {
  const s = parseMeshState({ controlType: "MeshStateReply", "11": "1,65534", "12": "0,0", x: "1,1" });
  assertEquals(s.get(11), { on: true, level: 255 });
  assertEquals(s.get(12), { on: false, level: 0 });
  assertEquals(s.size, 2);
});

test("push 0x0098 tolkes", () => {
  const raw = b64(toWsPacket(setLevelCommand(9, true, 128)));
  assertEquals(decodePush(raw, 9), { address: 9, state: { on: true, level: 128 } });
});

test("parseSite henter lys, rom, scener og gateway", () => {
  const site = parseSite({
    site: { siteId: "S1", title: "Hjemme" },
    devices: [
      { deviceId: "A", title: "Taklys", outputType: "LIGHT", traits: 3, roomId: "r1" },
      { deviceId: "B", title: "Utelys", outputType: "RELAY", traits: 1, roomId: "r2" },
      { deviceId: "C", title: "Termostat", outputType: "THERMOSTAT" },
    ],
    outputAddress: { A: { "0": 11 }, B: { "0": 12 } },
    deviceAddress: { A: 1, B: 2, C: 3 },
    rooms: [{ roomId: "r1", title: "Stue" }, { roomId: "r2", title: "Ute" }],
    scenes: [{ sceneId: "s1", title: "Kveld" }, { sceneId: "s2", title: "Skjult", hiddenFromSceneList: true }],
    sceneIndex: { s1: 2, s2: 3 },
    gateways: [{ deviceId: "G", resourceSetId: "RS1" }],
  });
  assertEquals(site.siteId, "S1");
  assertEquals(site.lights.map((l) => [l.address, l.dimmable, l.kind]), [[11, true, "light"], [12, false, "switch"]]);
  assertEquals(site.scenes, [{ sceneId: "s1", title: "Kveld", index: 2 }]);
  assertEquals(site.resourceSetId, "RS1");
  assertEquals(site.hasGateway, true);
});
