/**
 * Tarjeta «Activación a 7 días»: qué dice de la certificación de los días.
 *
 * Desde apps/web:
 *   node --import tsx --test lib/admin/activacion-panel.test.ts
 *
 * La certificación corre sola en la base (20261221210000). Si un día no pasa la
 * revisión, o la tarea deja de correr, la única señal es esta línea.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivacionResumen } from "@/components/metricas/activacion-panel";
import { activacionSchema, textoCertificacion, type ActivacionPanel } from "./activacion-panel";

const corte = { inicio: "2026-12-21", fin: "2026-12-28" };
const pintar = (dato: unknown) => {
  const analisis = activacionSchema.safeParse(dato);
  const panel: ActivacionPanel = analisis.success ? analisis.data : { estado: "error" };
  return renderToStaticMarkup(createElement(ActivacionResumen, { dato: panel }));
};

test("al corriente dice hasta qué día está comprobada la captura", () => {
  const html = pintar({ ...corte, estado: "sin_medicion", certificacion: { hasta: "2026-12-20", pendientes: 0, motivos: [] } });
  assert.match(html, /Captura comprobada hasta el 20 de diciembre\./);
  assert.match(html, /Sin medición/);
});

test("un día que no pasó dice cuál y por qué", () => {
  assert.equal(
    textoCertificacion({ hasta: "2026-12-24", pendientes: 1, desde: "2026-12-22", motivos: ["avisos_sin_marca"] }),
    "Falta comprobar 1 día, desde el 22 de diciembre: hay avisos de cita sin marcar.",
  );
  assert.equal(
    textoCertificacion({ pendientes: 4, desde: "2026-12-17", motivos: ["altas_sin_perfil", "registro_apagado"] }),
    "Falta comprobar 4 días, desde el 17 de diciembre: hay altas sin perfil y el registro de publicaciones está apagado.",
  );
});

test("si la tarea está parada lo dice, aunque además haya un día con problema", () => {
  assert.equal(
    textoCertificacion({ hasta: "2026-12-20", pendientes: 2, desde: "2026-12-21", motivos: ["tarea_detenida"] }),
    "Falta comprobar 2 días, desde el 21 de diciembre: la revisión automática no ha corrido.",
  );
  assert.equal(
    textoCertificacion({ hasta: "2026-12-20", pendientes: 3, desde: "2026-12-21", motivos: ["avisos_sin_marca", "tarea_detenida"] }),
    "Falta comprobar 3 días, desde el 21 de diciembre: hay avisos de cita sin marcar y la revisión automática no ha corrido.",
  );
});

test("un motivo que la web no conoce se enseña tal cual en vez de callarse", () => {
  assert.match(textoCertificacion({ pendientes: 1, desde: "2026-12-22", motivos: ["motivo_nuevo"] }) ?? "", /: motivo_nuevo\.$/);
});

test("el primer día, sin nada que comprobar todavía, no dice nada", () => {
  assert.equal(textoCertificacion({ pendientes: 0, motivos: [] }), null);
  assert.equal(textoCertificacion(undefined), null);
});

test("sin la migración, o con una certificación ilegible, la tarjeta conserva su dato", () => {
  const disponible = { ...corte, estado: "disponible", altas: 10, activadas: 5 };
  for (const certificacion of [undefined, null, "x", { pendientes: -1 }]) {
    const html = pintar({ ...disponible, certificacion });
    assert.match(html, /50\s?%/);
    assert.doesNotMatch(html, /omprobad|omprobar|No disponible/);
  }
});
