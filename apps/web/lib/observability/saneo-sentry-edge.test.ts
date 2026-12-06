import assert from "node:assert/strict";
import test from "node:test";
import * as Sentry from "@sentry/nextjs";
import { quedaHuella } from "../pruebas/huella";
import { sanearBreadcrumb, sanearEvento } from "./saneo-ubicacion";

type Item = [{ type: string }, Record<string, unknown>];
type Sobre = [unknown, Item[]];

/** Falla si una huella sigue en los sobres. Sin stacktrace: son lineas de codigo fuente, no datos del evento. */
function sinHuellas(sobres: Sobre[], huellas: readonly string[]): void {
  const todo = JSON.stringify(sobres, (clave, valor: unknown) => (clave === "stacktrace" ? undefined : valor));
  for (const huella of huellas) assert.ok(!quedaHuella(todo, huella), `quedo ${huella}`);
}

test("sinHuellas no confunde la hora del sobre con la latitud", () => {
  // timestamp y sent_at como los pone el SDK: llevan "19.04" y no son fugas.
  const conHora: Sobre = [{ sent_at: "2026-12-06T10:30:19.045Z" }, [[{ type: "event" }, { timestamp: 1796500019.045 }]]];
  assert.doesNotThrow(() => sinHuellas([conHora], ["19.04"]));
  // La cabecera de latitud de Vercel, si quedara: eso si es fuga.
  const conLatitud: Sobre = [{}, [[{ type: "event" }, { request: { headers: { "x-vercel-ip-latitude": "19.0414" } } }]]];
  assert.throws(() => sinHuellas([conLatitud], ["19.04"]), /quedo 19\.04/);
});

/**
 * El CABLEADO de sentry.edge.config.ts: los mismos ganchos que el servidor.
 * En Node "@sentry/nextjs" resuelve al build de servidor, asi que esto prueba
 * las opciones que el archivo le pasa a Sentry.init, no el SDK de edge; la
 * logica de saneo es la misma funcion en los dos. DSN sintetico y send()
 * interceptado: nada sale a la red.
 */
test("sentry.edge.config.ts sanea migas, errores y transacciones como el servidor", async () => {
  process.env.SENTRY_DSN = "https://sintetico@sintetico.invalid/6";
  await import("../../sentry.edge.config");
  const cliente = Sentry.getClient();
  assert.ok(cliente, "sentry.edge.config.ts no inicio el cliente");
  const opciones = cliente.getOptions();
  assert.equal(opciones.beforeBreadcrumb, sanearBreadcrumb);
  assert.equal(opciones.beforeSend, sanearEvento);
  assert.equal(opciones.beforeSendTransaction, sanearEvento);

  const transporte = cliente.getTransport();
  assert.ok(transporte);
  const sobres: Sobre[] = [];
  transporte.send = async (sobre) => {
    sobres.push(sobre as unknown as Sobre);
    return { statusCode: 200 };
  };
  try {
    Sentry.withScope((scope) => {
      scope.setSDKProcessingMetadata({
        normalizedRequest: {
          url: "https://vicinomarket.com/admin/users?q=buscada%40ejemplo.invalid",
          query_string: "q=buscada%40ejemplo.invalid",
          headers: { "x-vercel-ip-latitude": "19.0414", cookie: "sb-sintetico-auth-token=base64-SINTETICO" },
        },
      });
      Sentry.captureException(new Error("sintetico-edge"));
    });
    await Sentry.flush(2_000);
    const eventos = sobres.flatMap((sobre) => sobre[1]).filter(([cabecera]) => cabecera.type === "event");
    assert.equal(eventos.length, 1);
    const request = eventos[0]?.[1].request as { url?: string; query_string?: unknown; headers?: Record<string, unknown> };
    assert.equal(request.url, "https://vicinomarket.com/admin/users");
    assert.equal(request.query_string, undefined);
    sinHuellas(sobres, ["buscada", "19.04", "base64-SINTETICO"]);
  } finally {
    await Sentry.close(1_000);
  }
});
