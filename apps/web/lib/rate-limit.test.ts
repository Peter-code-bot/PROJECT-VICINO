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
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { cargarReal, sentryEspia } from "./pruebas/cargar-real";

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
 * codigo contesta cada peticion, y `quedan`, cuantas caben todavia (-1: al tope).
 * Devuelve las ordenes que llegaron.
 */
async function conUpstashLocal(estado: (peticion: number) => number, fn: (rl: RateLimit) => Promise<void>, quedan = 4) {
  const recibidas: string[][] = [];
  let peticiones = 0;
  const servidor = createServer((peticion, respuesta) => {
    let cuerpo = "";
    peticion.on("data", (trozo) => (cuerpo += trozo));
    peticion.on("end", () => {
      peticiones += 1;
      const ordenes = JSON.parse(cuerpo) as string[][];
      recibidas.push(...ordenes);
      const bien = ordenes.map(([orden]) => ({ result: orden === "evalsha" ? [quedan, 5] : 1 }));
      const codigo = estado(peticiones);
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
    await conEntorno(entorno, async () => fn(await cargarReal<RateLimit>("lib/rate-limit.ts")));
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
    // Y dos personas en el mismo instante comparten peticion.
    await Promise.all([
      rl.check(rl.readHeavyRateLimit, "buscar:cuenta-de-ana"),
      rl.enforce(rl.otpResendRateLimit, "otp:r:beto@example.invalid"),
    ]);
  });
  const nuestras = dicho
    .flatMap((metodo) => metodo.mock.calls.map((llamada) => llamada.arguments.map(String).join(" ")))
    .filter((linea) => linea.startsWith("[rate-limit]"));
  assert.equal(nuestras.length, 3);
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
