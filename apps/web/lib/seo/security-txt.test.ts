/**
 * /.well-known/security.txt: a donde avisar de una falla de seguridad. Lo lee quien sea, sin cuenta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { GET, dynamic } from "@/app/.well-known/security.txt/route";
import { requiereSesion } from "@/lib/auth/acceso-invitado";
import { CORREO_DE_SOPORTE } from "@/lib/ayuda/preguntas";
import { correElProxy } from "@/lib/pruebas/matcher-de-proxy";

const RUTA = "/.well-known/security.txt";
const DIA = 24 * 60 * 60 * 1000;

test("dice el correo que el sitio ya enseña, en texto, y caduca en menos de un año", async () => {
  const respuesta = GET();
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get("content-type"), "text/plain; charset=utf-8");
  const campos = new Map((await respuesta.text()).trimEnd().split("\n").map((linea) => {
    const [, nombre = "", valor = ""] = /^([A-Za-z-]+): (.+)$/.exec(linea) ?? [];
    return [nombre, valor] as const;
  }));
  assert.deepEqual([...campos.keys()], ["Contact", "Expires", "Preferred-Languages", "Canonical"]);
  assert.equal(campos.get("Contact"), `mailto:${CORREO_DE_SOPORTE}`);
  assert.equal(new URL(campos.get("Canonical") ?? "").pathname, RUTA);
  const falta = Date.parse(campos.get("Expires") ?? "") - Date.now();
  assert.ok(falta > 180 * DIA && falta < 365 * DIA, `caduca en ${Math.round(falta / DIA)} dias`);
});

test("se escribe al compilar y nada pide sesion para leerlo", () => {
  assert.equal(dynamic, "force-static");
  assert.equal(correElProxy(RUTA), false, "pasa por el proxy, que puede mandar a entrar o contestar 503");
  assert.equal(requiereSesion(RUTA), false);
  // El resto de /.well-known/ sigue pasando por el proxy.
  assert.equal(correElProxy(`${RUTA}.bak`), true);
});
