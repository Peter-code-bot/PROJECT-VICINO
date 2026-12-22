import { test } from "node:test";
import assert from "node:assert/strict";

import { mezclarPorFecha } from "./mezclar-whatsapp";

const chat = (id: string, updated_at: string | null) => ({ id, updated_at });
const wa = (id: string, updated_at: string | null) => ({ id, updated_at });
type Chat = ReturnType<typeof chat>;
type Wa = ReturnType<typeof wa>;
const ids = (filas: ReturnType<typeof mezclarPorFecha<Chat, Wa>>) =>
  filas.map((f) => (f.tipo === "vicino" ? `v:${f.chat.id}` : `w:${f.conversacion.id}`));

test("intercala por fecha, la mas reciente arriba", () => {
  const filas = mezclarPorFecha(
    [chat("a", "2026-12-18T05:00:00Z"), chat("b", "2026-12-17T05:00:00Z")],
    [wa("x", "2026-12-18T06:00:00Z"), wa("y", "2026-12-17T12:00:00Z")],
  );
  assert.deepEqual(ids(filas), ["w:x", "v:a", "w:y", "v:b"]);
});

test("a igual fecha gana el chat de VICINO y lo que no tiene fecha va al final", () => {
  const filas = mezclarPorFecha([chat("a", "2026-12-18T05:00:00Z")], [wa("x", "2026-12-18T05:00:00Z"), wa("z", null)]);
  assert.deepEqual(ids(filas), ["v:a", "w:x", "w:z"]);
});

test("las de varias redes llegan una tras otra y quedan por fecha", () => {
  const filas = mezclarPorFecha(
    [chat("a", "2026-12-18T05:00:00Z")],
    [wa("whatsapp", "2026-12-18T04:00:00Z"), wa("sin fecha", null), wa("instagram", "2026-12-18T06:00:00Z")],
  );
  assert.deepEqual(ids(filas), ["w:instagram", "v:a", "w:whatsapp", "w:sin fecha"]);
});

test("sin conversaciones de WhatsApp la lista queda igual que antes", () => {
  const filas = mezclarPorFecha([chat("a", "2026-12-18T05:00:00Z"), chat("b", null)], []);
  assert.deepEqual(ids(filas), ["v:a", "v:b"]);
  assert.deepEqual(mezclarPorFecha([], []), []);
});
