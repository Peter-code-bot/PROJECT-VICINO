import assert from "node:assert/strict";
import test from "node:test";
import { notFound } from "next/navigation";
import { MENSAJE_OTRA_VERSION, MENSAJE_SIN_RESPUESTA, sinLanzar } from "./sin-lanzar";

test("lo que la accion contesta llega tal cual, sea que si o que no", async () => {
  assert.deepEqual(await sinLanzar(Promise.resolve({ success: true })), { success: true });
  assert.deepEqual(await sinLanzar(Promise.resolve({ error: "Clave incorrecta." })), { error: "Clave incorrecta." });
});

test("si la llamada se cae, vuelve como error: con el aviso de siempre o con el de quien llama", async () => {
  const cortada = () => Promise.reject(new TypeError("Failed to fetch"));
  assert.deepEqual(await sinLanzar(cortada()), { error: MENSAJE_SIN_RESPUESTA });
  assert.deepEqual(await sinLanzar(cortada(), "Intenta de nuevo."), { error: "Intenta de nuevo." });
});

test("si la pagina es de una version anterior, no pide repetir algo que nunca va a salir", async () => {
  const deOtraVersion = () =>
    Promise.reject(Object.assign(new Error('Server Action "40995e31" was not found on the server.'), { name: "UnrecognizedActionError" }));
  assert.deepEqual(await sinLanzar(deOtraVersion()), { error: MENSAJE_OTRA_VERSION });
  assert.deepEqual(await sinLanzar(deOtraVersion(), "Intenta de nuevo."), { error: MENSAJE_OTRA_VERSION });
});

test("una redireccion de Next no se atrapa", async () => {
  const redireccion = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
  await assert.rejects(sinLanzar(Promise.reject(redireccion)), redireccion);
});

test("el notFound() de verdad tampoco: la persona ve «no existe», no «sin respuesta»", async () => {
  await assert.rejects(sinLanzar((async () => notFound())()), (error: { digest?: string }) => error.digest === "NEXT_HTTP_ERROR_FALLBACK;404");
});
