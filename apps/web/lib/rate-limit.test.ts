/**
 * Volumen del reporte semanal de Sentry (25-sep a 2-oct): 756 «errores» con
 * solo ~41 de nivel error a la vista. El total del reporte suma los eventos
 * aceptados de todos los niveles; los warnings cuentan.
 *
 * El aviso «[rate-limit] NO HAY LIMITE...» se mandaba a Sentry una vez por
 * isolate (cada arranque en frio, Node y Edge, cada region). 074dde5 lo bajo
 * a warning creyendo que asi salia del recuento: salio de la lista de issues,
 * no del total ni de la cuota. Desde 6eb060c el guard de build rompe el
 * despliegue de produccion sin Upstash, asi que el aviso en caliente queda
 * solo en los logs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { cargarReal, sentryEspia, WEB } from "./pruebas/cargar-real";

type RateLimit = typeof import("./rate-limit");

/** Fija variables de entorno durante `fn` y deja las de antes al terminar. */
async function conEntorno(valores: Record<string, string | undefined>, fn: () => Promise<void>) {
  const antes = Object.fromEntries(Object.keys(valores).map((k) => [k, process.env[k]]));
  const poner = (v: Record<string, string | undefined>) => {
    for (const [k, valor] of Object.entries(v)) {
      if (valor === undefined) delete process.env[k];
      else process.env[k] = valor;
    }
  };
  poner(valores);
  try {
    await fn();
  } finally {
    poner(antes);
  }
}

const SIN_UPSTASH_EN_PRODUCCION = {
  VERCEL_ENV: "production",
  UPSTASH_REDIS_REST_URL: undefined,
  UPSTASH_REDIS_REST_TOKEN: undefined,
};

test("produccion sin Upstash: el aviso queda en los logs, una vez por isolate, y no va a Sentry", async (t) => {
  const consola = t.mock.method(console, "error", () => {});
  const sentry = sentryEspia();
  await conEntorno(SIN_UPSTASH_EN_PRODUCCION, async () => {
    const rl = await cargarReal<RateLimit>("lib/rate-limit.ts", { stubs: { "@sentry/nextjs": sentry } });
    // Sigue fallando abierto: sin credenciales no se le cierra la app a nadie.
    assert.deepEqual(await rl.enforce(rl.writeRateLimit, "write:u1"), { ok: true });
    assert.deepEqual(await rl.check(rl.readHeavyRateLimit, "pagina:10.0.0.1"), { success: true });
    assert.deepEqual(await rl.enforce(rl.authRateLimit, "auth:10.0.0.1"), { ok: true });
    // El envio a Sentry era un import() perezoso: se deja correr.
    await new Promise((listo) => setTimeout(listo, 20));
  });
  assert.equal(sentry.captureMessage.llamadas.length, 0);
  assert.equal(sentry.captureException.llamadas.length, 0);
  assert.equal(consola.mock.callCount(), 1);
  assert.match(String(consola.mock.calls[0]?.arguments[0]), /NO HAY LIMITE DE PETICIONES EN PRODUCCION/);
});

test("fuera de produccion sin Upstash: ni logs ni Sentry (desarrollo y previews)", async (t) => {
  const consola = t.mock.method(console, "error", () => {});
  const sentry = sentryEspia();
  await conEntorno({ ...SIN_UPSTASH_EN_PRODUCCION, VERCEL_ENV: "preview" }, async () => {
    const rl = await cargarReal<RateLimit>("lib/rate-limit.ts", { stubs: { "@sentry/nextjs": sentry } });
    assert.deepEqual(await rl.enforce(rl.writeRateLimit, "write:u1"), { ok: true });
    await new Promise((listo) => setTimeout(listo, 20));
  });
  assert.equal(sentry.captureMessage.llamadas.length, 0);
  assert.equal(consola.mock.callCount(), 0);
});

test("checkStrict no deja pasar sin freno: ni si falta, ni si falla, ni si tarda", async (t) => {
  const consola = t.mock.method(console, "error", () => {});
  const rl = await cargarReal<RateLimit>("lib/rate-limit.ts");
  const freno = (limit: () => Promise<object>) => ({ limit }) as unknown as typeof rl.authRateLimit;
  const caido = freno(async () => {
    throw new Error("fetch failed");
  });
  assert.equal(await rl.checkStrict(null, "baja:u1"), "sin_freno");
  assert.equal(await rl.checkStrict(caido, "baja:u1"), "sin_freno");
  // A los 5 s el SDK deja de esperar a Redis y contesta que si, con este motivo.
  assert.equal(await rl.checkStrict(freno(async () => ({ success: true, reason: "timeout" })), "baja:u1"), "sin_freno");
  assert.equal(await rl.checkStrict(freno(async () => ({ success: false })), "baja:u1"), "tope");
  assert.equal(await rl.checkStrict(freno(async () => ({ success: true })), "baja:u1"), "pasa");
  assert.equal(consola.mock.callCount(), 1, "un fallo de Upstash queda en los logs");
});

test("si Upstash rechaza la peticion, los logs dicen por que y no de quien era", async (t) => {
  const dicho = [t.mock.method(console, "error", () => {}), t.mock.method(console, "warn", () => {})];
  const rl = await cargarReal<RateLimit>("lib/rate-limit.ts");
  // Asi arma el SDK su error: el motivo y, pegado, el comando entero con la clave.
  const freno = {
    limit: async (clave: string) => {
      const comando = JSON.stringify(["evalsha", "abc", 2, `rl:auth:${clave}:29`, `rl:auth:${clave}:28`]);
      throw Object.assign(new Error(`WRONGPASS invalid or missing auth token, command was: ${comando}`), { name: "UpstashError" });
    },
  } as unknown as typeof rl.authRateLimit;

  await conEntorno({ VERCEL_ENV: "production" }, async () => {
    assert.equal(await rl.checkStrict(freno, "baja:cuenta-de-ana"), "sin_freno");
    assert.deepEqual(await rl.check(freno, "write:cuenta-de-ana"), { success: true });
    assert.deepEqual(await rl.enforce(freno, "otp:r:ana@example.invalid"), { ok: true });
    assert.equal((await rl.enforce(freno, "admin-seguridad:cuenta-de-ana")).ok, false);
  });
  const lineas = dicho.flatMap((metodo) => metodo.mock.calls.map((llamada) => llamada.arguments.map(String).join(" ")));
  assert.equal(lineas.length, 4);
  for (const linea of lineas) {
    assert.match(linea, /UpstashError: WRONGPASS invalid or missing auth token/);
    assert.doesNotMatch(linea, /ana/);
  }
});

/**
 * El freno con el SDK de verdad contra un Upstash local. `estado` dice con que
 * codigo contesta cada peticion (0: no contesta), y `quedan`, cuantas caben todavia
 * (-1: al tope). Devuelve las ordenes que llegaron.
 */
async function conUpstashLocal(
  estado: (peticion: number) => number,
  fn: (rl: RateLimit) => Promise<void>,
  quedan: number | (() => number) = 4,
  stubs: Record<string, object> = {},
) {
  const recibidas: string[][] = [];
  let peticiones = 0;
  const servidor = createServer((peticion, respuesta) => {
    let cuerpo = "";
    peticion.on("data", (trozo) => (cuerpo += trozo));
    peticion.on("end", () => {
      peticiones += 1;
      const ordenes = JSON.parse(cuerpo) as string[][];
      recibidas.push(...ordenes);
      const bien = ordenes.map(([orden]) => ({ result: orden === "evalsha" ? [typeof quedan === "function" ? quedan() : quedan, 5] : 1 }));
      const codigo = estado(peticiones);
      if (codigo === 0) return;
      respuesta.writeHead(codigo, { "content-type": "application/json" });
      respuesta.end(JSON.stringify(codigo === 200 ? bien : { error: "ERR service unavailable" }));
    });
  });
  await new Promise<void>((listo) => servidor.listen(0, "127.0.0.1", listo));
  const entorno = {
    VERCEL_ENV: "production",
    UPSTASH_REDIS_REST_URL: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    UPSTASH_REDIS_REST_TOKEN: "ficticio",
  };
  try {
    await conEntorno(entorno, async () => fn(await cargarReal<RateLimit>("lib/rate-limit.ts", { stubs })));
  } finally {
    servidor.closeAllConnections();
    servidor.close();
  }
  return recibidas;
}

test("cada peticion mueve el contador de su ventana y no deja nada mas escrito", async () => {
  let frenos = 0;
  const ordenes = await conUpstashLocal(
    () => 200,
    async (rl) => {
      for (const [nombre, freno] of Object.entries(rl)) {
        if (!nombre.endsWith("RateLimit")) continue;
        frenos += 1;
        const respuesta = await (freno as NonNullable<RateLimit["authRateLimit"]>).limit("cuenta-de-ana");
        // Lo que el SDK manda sin que nadie lo espere tambien cuenta.
        await respuesta.pending;
      }
    },
  );
  assert.ok(frenos > 20, `solo se probaron ${frenos} frenos`);
  // El guion de la ventana, que es lo unico que les pone caducidad a sus claves.
  assert.deepEqual([...new Set(ordenes.map(([orden]) => orden))], ["evalsha"]);
  assert.equal(ordenes.length, frenos);
});

test("la visita del día cuenta desde la primera: su cubeta no se parte con las ventanas de Londres", async () => {
  const [[, , , cubeta] = []] = await conUpstashLocal(() => 200, async (rl) => {
    await rl.enforce(rl.visitaDelDiaRateLimit, "visita-dia:resumen");
  });
  // Las de ventana llevan detrás el número de la suya.
  assert.equal(cubeta, "rl:visita-dia:visita-dia:resumen");
});

test("al tope, enforce y enforceStrict dicen cuantos segundos faltan para que acabe la ventana", async (t) => {
  // Van cinco minutos de los quince.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 18, 5) });
  await conUpstashLocal(() => 200, async (rl) => {
    for (const contar of [rl.enforce, rl.enforceStrict]) {
      assert.deepEqual(await contar(rl.authRateLimit, `prueba:${contar.name}`), {
        ok: false, error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo.", segundos: 600,
      });
    }
  }, -1);
});

test("el SDK junta las ordenes de varias cubetas en una peticion: los logs no dicen de quien era ninguna", async (t) => {
  const dicho = [t.mock.method(console, "error", () => {}), t.mock.method(console, "warn", () => {})];
  // Contesta la primera peticion y rechaza las demas.
  await conUpstashLocal((peticion) => (peticion === 1 ? 200 : 503), async (rl) => {
    assert.equal((await rl.check(rl.writeRateLimit, "write:cuenta-de-ana")).success, true);
    assert.equal(await rl.checkStrict(rl.authRateLimit, "baja:cuenta-de-ana"), "sin_freno");
    // Y dos personas en el mismo instante comparten peticion, y el fallo se dice una vez.
    await Promise.all([
      rl.check(rl.readHeavyRateLimit, "buscar:cuenta-de-ana"),
      rl.enforce(rl.otpResendRateLimit, "otp:r:beto@example.invalid"),
    ]);
  });
  const nuestras = dicho
    .flatMap((metodo) => metodo.mock.calls.map((llamada) => llamada.arguments.map(String).join(" ")))
    .filter((linea) => linea.startsWith("[rate-limit]"));
  assert.equal(nuestras.length, 2);
  for (const linea of nuestras) {
    assert.match(linea, /UpstashError: ERR service unavailable/);
    assert.doesNotMatch(linea, /ana|beto/);
  }
});

test("si no hay conexion con Upstash, los logs dicen la causa", async (t) => {
  const consola = t.mock.method(console, "error", () => {});
  const rl = await cargarReal<RateLimit>("lib/rate-limit.ts");
  const causa = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), { code: "ECONNREFUSED" });
  const freno = {
    limit: async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: causa });
    },
  } as unknown as typeof rl.authRateLimit;
  assert.equal(await rl.checkStrict(freno, "baja:u1"), "sin_freno");
  assert.match(String(consola.mock.calls[0]?.arguments[1]), /^TypeError: fetch failed \(ECONNREFUSED\)$/);
});

// --- Mientras Redis no contesta ---

const MINUTO = 60_000;
const DURA: Record<string, number> = { "1 m": MINUTO, "5 m": 5 * MINUTO, "15 m": 15 * MINUTO, "1 h": 60 * MINUTO, "24 h": 24 * 60 * MINUTO };
/** Los frenos como estan escritos en rate-limit.ts: nombre, ventana y tope. */
const DECLARADOS = [...readFileSync(path.join(WEB, "lib/rate-limit.ts"), "utf8")
  .matchAll(/export const (\w+RateLimit) = makeLimiter\("([^"]+)", (\d+), /g)]
  .map(([, nombre, ventana, tope]) => ({ nombre: nombre as keyof RateLimit, dura: DURA[ventana!]!, tope: Number(tope) }));
type Freno = RateLimit["authRateLimit"];
const elFreno = (rl: RateLimit, nombre: keyof RateLimit) => rl[nombre] as Freno;
const callar = (t: test.TestContext) => (["error", "warn"] as const).map((metodo) => t.mock.method(console, metodo, () => {}));

test("si Redis falla, cada freno cuenta en memoria con su tope y su ventana, sin mezclar personas ni frenos", async (t) => {
  callar(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 18) });
  await conUpstashLocal(() => 503, async (rl) => {
    assert.equal(DECLARADOS.length, Object.keys(rl).filter((nombre) => nombre.endsWith("RateLimit")).length);
    const pasa = async (nombre: keyof RateLimit, quien: string) => (await rl.enforce(elFreno(rl, nombre), quien)).ok;
    for (const { nombre, dura, tope } of DECLARADOS) {
      for (let n = 1; n <= tope; n += 1) assert.ok(await pasa(nombre, "ana"), `${nombre}: la ${n}`);
      assert.equal(await pasa(nombre, "ana"), false, `${nombre}: la que ya no cabe`);
      assert.equal((await rl.check(elFreno(rl, nombre), "ana")).success, false, `${nombre}: tampoco por check`);
      assert.ok(await pasa(nombre, "beto"), `${nombre}: otra persona`);
      t.mock.timers.tick(dura + 1_000);
      assert.ok(await pasa(nombre, "ana"), `${nombre}: pasada su ventana`);
    }
  }, 4, { "@sentry/nextjs": sentryEspia() });
});

test("si Redis no contesta, espera poco la primera vez y nada las demas; luego vuelve a preguntar de una en una", async (t) => {
  callar(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 18) });
  let peticiones = 0;
  let codigo = 0;
  await conUpstashLocal(() => ((peticiones += 1), codigo), async (rl) => {
    const tarda = async (veces: number) => {
      const desde = performance.now();
      const pasan = await Promise.all(Array.from({ length: veces }, (_, n) => rl.check(rl.paginaRateLimit, `pagina:${n}`)));
      assert.ok(pasan.every(({ success }) => success), "nadie se queda fuera");
      return performance.now() - desde;
    };
    assert.ok((await tarda(1)) < 3_000);
    const trasLaPrimera = peticiones;
    assert.ok((await tarda(50)) < 500, "ya se sabe que no contesta");
    assert.equal(peticiones, trasLaPrimera, "ni se le pregunta");

    // Al rato le pregunta una sola; las demas no la esperan.
    t.mock.timers.tick(31_000);
    const desde = performance.now();
    const laQuePregunta = rl.check(rl.paginaRateLimit, "pagina:una");
    await Promise.all(Array.from({ length: 50 }, (_, n) => rl.check(rl.paginaRateLimit, `pagina:${n}`)));
    assert.ok(performance.now() - desde < 500);
    await laQuePregunta;

    // Cuando contesta, vuelve a contar el.
    codigo = 200;
    t.mock.timers.tick(31_000);
    await rl.check(rl.paginaRateLimit, "pagina:1");
    const alVolver = peticiones;
    await rl.check(rl.paginaRateLimit, "pagina:1");
    assert.equal(peticiones, alVolver + 1);
  }, 4, { "@sentry/nextjs": sentryEspia() });
});

test("el equipo se entera una vez por caida, sin nada de la persona, y un tropiezo suelto no avisa", async (t) => {
  const consola = callar(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 18) });
  const sentry = sentryEspia();
  let codigo = 503;
  await conUpstashLocal(() => codigo, async (rl) => {
    const navegar = async (minutos: number) => {
      for (let n = 0; n < minutos * 6; n += 1) {
        await rl.enforce(rl.writeRateLimit, `write:ana${n}`);
        await rl.check(rl.paginaRateLimit, `pagina:ana${n}`);
        t.mock.timers.tick(10_000);
      }
      await new Promise((listo) => setTimeout(listo, 20));
    };
    // Falla una vez, con varias personas a la vez, y vuelve.
    await Promise.all([1, 2, 3].map(async (n) => {
      await new Promise((listo) => setTimeout(listo, n));
      await rl.check(rl.paginaRateLimit, `pagina:ana${n}`);
    }));
    codigo = 200;
    t.mock.timers.tick(31_000);
    await navegar(1);
    assert.equal(sentry.captureMessage.llamadas.length, 0);

    codigo = 503;
    await navegar(20);
    assert.equal(sentry.captureMessage.llamadas.length, 1, "240 peticiones, un aviso");
    // Va y viene en la misma hora: ya lo sabe.
    codigo = 200;
    await navegar(1);
    codigo = 503;
    await navegar(5);
    assert.equal(sentry.captureMessage.llamadas.length, 1);
    // Otra caida, horas despues.
    codigo = 200;
    await navegar(1);
    t.mock.timers.tick(3 * 60 * MINUTO);
    codigo = 503;
    await navegar(5);
    assert.equal(sentry.captureMessage.llamadas.length, 2);
  }, 4, { "@sentry/nextjs": sentry });
  assert.doesNotMatch(JSON.stringify([sentry.captureMessage.llamadas, consola.map(({ mock }) => mock.calls.map((una) => una.arguments.map(String)))]), /ana/);
});

test("quien ya estaba al tope no cuenta como que Redis contesto: el equipo se entera igual", async (t) => {
  callar(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 5, 18) });
  const sentry = sentryEspia();
  let codigo = 200;
  let quedan = -1;
  await conUpstashLocal(() => codigo, async (rl) => {
    // Al tope con Redis bien: el SDK lo recuerda y ya no le pregunta por esta persona.
    assert.equal((await rl.check(rl.authRateLimit, "auth:insiste")).success, false);
    quedan = 4;
    codigo = 503;
    for (let vuelta = 0; vuelta < 3; vuelta += 1) {
      assert.equal((await rl.enforce(rl.authRateLimit, "auth:insiste")).ok, false, "sigue al tope");
      assert.equal((await rl.check(rl.paginaRateLimit, "pagina:otra")).success, true);
      t.mock.timers.tick(31_000);
    }
    await new Promise((listo) => setTimeout(listo, 20));
  }, () => quedan, { "@sentry/nextjs": sentry });
  assert.equal(sentry.captureMessage.llamadas.length, 1);
});

test("lo que no se hace sin tope sigue cerrado aunque los demas ya cuenten en memoria, y al volver Redis abre de inmediato", async (t) => {
  callar(t);
  let codigo = 503;
  await conUpstashLocal(() => codigo, async (rl) => {
    assert.equal((await rl.check(rl.paginaRateLimit, "pagina:1")).success, true);
    assert.equal(await rl.checkStrict(rl.authRateLimit, "baja:u1"), "sin_freno");
    assert.equal((await rl.enforceStrict(rl.authRateLimit, "auth:signup:u1")).ok, false);
    assert.equal((await rl.enforce(rl.adminSecurityRateLimit, "admin-seguridad:u1")).ok, false);
    codigo = 200;
    assert.equal(await rl.checkStrict(rl.authRateLimit, "baja:u1"), "pasa");
    assert.equal((await rl.enforce(rl.adminSecurityRateLimit, "admin-seguridad:u1")).ok, true);
  }, 4, { "@sentry/nextjs": sentryEspia() });
});
