import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "./pruebas/cargar-real";

const conCrypto = async (crypto: object) =>
  (await cargarReal<typeof import("./nuevo-uuid")>("lib/nuevo-uuid.ts", { globales: { crypto } })).nuevoUuid();

test("con randomUUID, el del navegador", async () => {
  assert.equal(await conCrypto({ randomUUID: () => "el-del-navegador" }), "el-del-navegador");
});

test("sin randomUUID, uno de la version 4 con los bytes que toquen", async () => {
  const todos = (valor: number) => ({ getRandomValues: (bytes: Uint8Array) => bytes.fill(valor) });
  assert.equal(await conCrypto(todos(0x00)), "00000000-0000-4000-8000-000000000000");
  assert.equal(await conCrypto(todos(0xff)), "ffffffff-ffff-4fff-bfff-ffffffffffff");
  assert.equal(await conCrypto({ getRandomValues: (bytes: Uint8Array) => bytes.map((_, i) => i) }), "00010203-0405-4607-8809-0a0b0c0d0e0f");
});
