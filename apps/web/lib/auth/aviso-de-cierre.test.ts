/** Quién deja dicho que la sesión se cerró, para que la pantalla de entrar lo explique solo cuando no fue la persona. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { crearCookiesFalsas } from "../cuentas/pruebas-entorno";
import { cargarReal } from "../pruebas/cargar-real";

type Modulo = typeof import("./aviso-de-cierre");

async function navegador(documento: { cookie: string }, protocol = "https:") {
  const puestas: string[] = [];
  const document = {
    get cookie() { return documento.cookie; },
    set cookie(una: string) { puestas.push(una); documento.cookie = una; },
  };
  const modulo = await cargarReal<Modulo>("lib/auth/aviso-de-cierre.ts", { globales: { document, window: { location: { protocol } } } });
  return { modulo, puestas, cookies: () => documento.cookie };
}

test("quien se queda sin sesión lo ve explicado diez minutos; quien sale aquí, no", async () => {
  const { modulo, puestas, cookies } = await navegador(crearCookiesFalsas("vicino_radius=5"));
  modulo.recordarCierrePorFuera();
  assert.equal(cookies(), "vicino_radius=5; vicino_cierre=fuera");
  modulo.recordarQueSalioAqui();
  assert.equal(cookies(), "vicino_radius=5; vicino_cierre=aqui");
  modulo.recordarCierrePorFuera();
  assert.equal(cookies(), "vicino_radius=5; vicino_cierre=aqui", "lo que llega después de salir no lo cambia");
  assert.deepEqual(puestas, [
    "vicino_cierre=fuera; Max-Age=600; Path=/; SameSite=Lax; Secure",
    "vicino_cierre=aqui; Max-Age=120; Path=/; SameSite=Lax; Secure",
  ]);
});

test("la pantalla solo reconoce el valor fijo: nada de lo demás enseña el aviso", async () => {
  const { modulo } = await navegador(crearCookiesFalsas());
  assert.equal(modulo.seCerroPorFuera("fuera"), true);
  for (const otro of [undefined, "", "aqui", "1", "Fuera", "fuera ", "Tu cuenta fue bloqueada"]) {
    assert.equal(modulo.seCerroPorFuera(otro), false, String(otro));
  }
});

test("en desarrollo, sin https, también se guarda; con las cookies bloqueadas no truena", async () => {
  const local = await navegador(crearCookiesFalsas(), "http:");
  local.modulo.recordarCierrePorFuera();
  assert.deepEqual(local.puestas, ["vicino_cierre=fuera; Max-Age=600; Path=/; SameSite=Lax"]);

  const { modulo } = await navegador({
    get cookie(): string { throw new Error("cookies bloqueadas"); },
    set cookie(_: string) { throw new Error("cookies bloqueadas"); },
  });
  assert.doesNotThrow(() => { modulo.recordarCierrePorFuera(); modulo.recordarQueSalioAqui(); });
});
