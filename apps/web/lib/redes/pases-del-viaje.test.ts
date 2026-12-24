/**
 * Las cookies del viaje a Meta. Cada intento lleva las suyas, ninguna la puede leer
 * un guion y solo una se comparte entre los dos dominios.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

type Pases = typeof import("./pases-del-viaje");
type FinalDelViaje = import("./pases-del-viaje").FinalDelViaje;
const cargar = () => cargarReal<Pases>("lib/redes/pases-del-viaje.ts");

const pase = () => randomBytes(32).toString("base64url");
const ESTADO = randomBytes(32).toString("hex");
const QUINCE_MINUTOS = 900;

const TIENDA = { red: "instagram", superficie: "web", tienda: "Panadería Ana", usuario: "panaderia-ana", desde: "2026-03-01T12:00:00+00:00" } as const;
const porConfirmar = (cuentas: string[]): FinalDelViaje => ({ ...TIENDA, como: { que: "por_confirmar", comprobante: pase(), cuentas, cuantas: cuentas.length } });

test("dos intentos no comparten cookie, y el nombre no dice el estado completo", async () => {
  const { claveDe, nombreDeInicio, nombreDeNavegador, nombreDeFinal } = await cargar();
  const otro = randomBytes(32).toString("hex");
  for (const nombre of [nombreDeInicio, nombreDeNavegador, nombreDeFinal]) {
    assert.notEqual(nombre(claveDe(ESTADO)), nombre(claveDe(otro)));
    assert.equal(nombre(claveDe(ESTADO)).includes(ESTADO), false);
    assert.match(nombre(claveDe(ESTADO)), /^[A-Za-z0-9_-]+$/);
  }
  assert.match(claveDe(ESTADO), /^[0-9a-f]{8}$/);
});

test("la de inicio se comparte con conectar., solo la reciben las rutas del viaje y dura 15 minutos", async () => {
  const { claveDe, cookieDeInicio, nombreDeInicio } = await cargar();
  const valor = pase();
  assert.deepEqual(cookieDeInicio(ESTADO, valor, "vicinomarket.com"), {
    name: nombreDeInicio(claveDe(ESTADO)), value: valor,
    domain: "vicinomarket.com", path: "/api/redes", httpOnly: true, secure: true, sameSite: "lax", maxAge: QUINCE_MINUTOS,
  });
  // localhost no se puede compartir con conectar.localhost: ahí la cookie se queda en su dominio.
  assert.equal("domain" in cookieDeInicio(ESTADO, valor, "localhost:3000"), false);
});

test("las de conectar. son solo de ese dominio: con __Host-, sin Domain y sin que las lea un guion", async () => {
  const { claveDe, cookieDeNavegador, cookieDeFinal } = await cargar();
  for (const cookie of [cookieDeNavegador(claveDe(ESTADO), pase()), cookieDeFinal(claveDe(ESTADO), porConfirmar(["@panaderia.ana"]))]) {
    const { name, value, ...resto } = cookie;
    assert.match(name, /^__Host-vicino-(?:red|listo)-[0-9a-f]{8}$/);
    assert.ok(value.length > 0);
    // Lo que el navegador le exige a una __Host-: Secure, Path=/ y sin Domain.
    assert.deepEqual(resto, { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: QUINCE_MINUTOS });
  }
});

test("quitar una cookie conserva todo lo demás: si no, el navegador no la reconoce", async () => {
  const { claveDe, cookieDeInicio, cookieDeNavegador, sinCookie } = await cargar();
  for (const cookie of [cookieDeInicio(ESTADO, pase(), "vicinomarket.com"), cookieDeNavegador(claveDe(ESTADO), pase())]) {
    assert.deepEqual(sinCookie(cookie), { ...cookie, value: "", maxAge: 0 });
  }
});

test("lo de «Listo» vuelve igual que se guardó, con acentos, comillas y emojis", async () => {
  const { claveDe, cookieDeFinal, leerFinal } = await cargar();
  const finales: FinalDelViaje[] = [
    porConfirmar(["@panaderia.ana"]),
    { ...porConfirmar(["Ñandú «El 1\"», S.A. 🥐", "<b>x</b>"]), tienda: "La \\ Ñ; =, 🥖", superficie: "app", red: "whatsapp" },
    { ...TIENDA, como: { que: "sin_conectar", motivo: "cancelada" } },
    { ...TIENDA, como: { que: "ya_confirmada" } },
  ];
  for (const final of finales) {
    const { value } = cookieDeFinal(claveDe(ESTADO), final);
    assert.match(value, /^[A-Za-z0-9_-]+$/, "solo lo que cabe en una cookie sin codificarla");
    assert.deepEqual(leerFinal(value), final);
  }
});

test("una cookie rota, vieja o de otra cosa no es un final", async () => {
  const { leerFinal } = await cargar();
  const escrita = (dato: unknown) => Buffer.from(JSON.stringify(dato), "utf8").toString("base64url");
  const buena = porConfirmar(["@panaderia.ana"]);
  assert.ok(leerFinal(escrita(buena)));
  for (const [caso, valor] of Object.entries({
    ninguna: undefined, vacía: "", "que no es base64": "%%%", "que no es JSON": Buffer.from("hola").toString("base64url"),
    "de otra forma": escrita({ hola: 1 }), "otra red": escrita({ ...buena, red: "tiktok" }), "otra superficie": escrita({ ...buena, superficie: "otra" }),
    "un motivo que no existe": escrita({ ...TIENDA, como: { que: "sin_conectar", motivo: "otro" } }),
    "un comprobante que no es un pase": escrita({ ...TIENDA, como: { que: "por_confirmar", comprobante: "\"><script>", cuentas: ["@a"], cuantas: 1 } }),
  })) assert.equal(leerFinal(valor), null, caso);
});

test("con los nombres más largos que acepta VICINO, la cookie cabe en el navegador", async () => {
  const { claveDe, cookieDeFinal, leerFinal, resumenDeCuentas } = await cargar();
  const largo = "🥐".repeat(100);
  const { cuentas, cuantas } = resumenDeCuentas(Array.from({ length: 100 }, () => largo));
  assert.equal(cuantas, 100);
  assert.equal(cuentas.length, 3);
  for (const cuenta of cuentas) assert.equal(cuenta, `${"🥐".repeat(59)}…`);
  const { name, value } = cookieDeFinal(claveDe(ESTADO), { ...TIENDA, tienda: largo, usuario: "u".repeat(30), como: { que: "por_confirmar", comprobante: pase(), cuentas, cuantas } });
  assert.ok(name.length + value.length < 4_096, `${name.length + value.length} bytes`);
  assert.equal(leerFinal(value)?.tienda, largo);
});

test("una cuenta sin nombre no deja un hueco en la frase", async () => {
  const { resumenDeCuentas } = await cargar();
  assert.deepEqual(resumenDeCuentas(["@panaderia.ana", "  ", ""]), { cuentas: ["@panaderia.ana"], cuantas: 3 });
  assert.deepEqual(resumenDeCuentas(["corta"]), { cuentas: ["corta"], cuantas: 1 });
});
