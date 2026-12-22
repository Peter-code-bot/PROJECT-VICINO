import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_SIN_RESPUESTA, sinLanzar } from "./sin-lanzar";

test("lo que la accion contesta llega tal cual, sea que si o que no", async () => {
  assert.deepEqual(await sinLanzar(Promise.resolve({ success: true })), { success: true });
  assert.deepEqual(await sinLanzar(Promise.resolve({ error: "Clave incorrecta." })), { error: "Clave incorrecta." });
});

test("si la llamada se cae, vuelve como error: con el aviso de siempre o con el de quien llama", async () => {
  const cortada = () => Promise.reject(new TypeError("Failed to fetch"));
  assert.deepEqual(await sinLanzar(cortada()), { error: MENSAJE_SIN_RESPUESTA });
  assert.deepEqual(await sinLanzar(cortada(), "Intenta de nuevo."), { error: "Intenta de nuevo." });
});

test("una redireccion de Next no se atrapa", async () => {
  const redireccion = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
  await assert.rejects(sinLanzar(Promise.reject(redireccion)), redireccion);
});
