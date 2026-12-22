import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { cargarReal } from "./lib/pruebas/cargar-real";

// Hay acciones que ensenan el aviso de zod sin importar @vicino/shared (las de
// WhatsApp, en el chat y en el panel). A esas el espanol les llega por aqui: el
// servidor llama a register() una vez, antes de atender nada.

type Instrumentacion = typeof import("./instrumentation");

const primerAviso = () => z.string().max(64).safeParse("x".repeat(65)).error?.issues[0]?.message;

test("al arrancar el servidor zod queda en espanol, tambien sin @vicino/shared", async (t) => {
  const anterior = process.env.NEXT_RUNTIME;
  t.after(() => {
    if (anterior === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = anterior;
  });
  process.env.NEXT_RUNTIME = "nodejs";
  assert.match(primerAviso() ?? "", /Too big/, "la prueba tiene que empezar con zod sin configurar");

  const { register } = await cargarReal<Instrumentacion>("instrumentation.ts", {
    stubs: { "@sentry/nextjs": { captureRequestError: () => undefined }, "./sentry.server.config": {}, "./sentry.edge.config": {} },
  });
  await register();

  assert.equal(primerAviso(), "Máximo 64 caracteres.");
});
