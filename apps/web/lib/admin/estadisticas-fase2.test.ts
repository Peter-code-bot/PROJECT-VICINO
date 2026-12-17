import assert from "node:assert/strict";
import test from "node:test";
import { seccionesEstadisticas } from "./estadisticas-catalogo";
import { estadisticasDominioSchema, RESULTADOS_DOMINIO } from "./estadisticas-dominio";
import { respuestaConsultasSchema } from "./respuesta-consultas-panel";
import { esEventoDeControl } from "../metricas/interacciones-controles";
import { eventosDeSesion } from "../metricas/interacciones-sesion";

test("respuestaConsultasSchema valida corte y aplica regla anti-inferencia", () => {
  const valido = respuestaConsultasSchema.safeParse({
    estado: "disponible",
    inicio: "2026-12-21",
    fin: "2026-12-28",
    consultas: 10,
    respondidas: 5,
    mediana_minutos: 120,
  });
  assert.equal(valido.success, true);

  const complementoPequeno = respuestaConsultasSchema.safeParse({
    estado: "disponible",
    inicio: "2026-12-21",
    fin: "2026-12-28",
    consultas: 8,
    respondidas: 5,
    mediana_minutos: 45,
  });
  assert.equal(complementoPequeno.success, false);

  const fechasInvertidas = respuestaConsultasSchema.safeParse({
    estado: "sin_medicion",
    inicio: "2026-12-28",
    fin: "2026-12-21",
  });
  assert.equal(fechasInvertidas.success, false);
});

test("estadisticasDominioSchema valida las 13 acciones de dominio", () => {
  const valido = estadisticasDominioSchema.safeParse({
    inicio: "2026-12-16",
    fin: "2026-12-17",
    filas: RESULTADOS_DOMINIO.map((accion) => ({ accion, total: null, personas: null })),
  });
  assert.equal(valido.success, true);

  const incompleto = estadisticasDominioSchema.safeParse({
    inicio: "2026-12-16",
    fin: "2026-12-17",
    filas: [{ accion: "solicitudes_creadas", total: 5, personas: 5 }],
  });
  assert.equal(incompleto.success, false);
});

test("catálogo de Estadísticas solo usa eventos, ventas o resultados de dominio válidos", () => {
  const dominiosUsados = new Set<string>();
  for (const seccion of seccionesEstadisticas) {
    for (const grupo of seccion.grupos) {
      for (const accion of grupo.acciones) {
        if (typeof accion === "string") continue;
        if ("evento" in accion) {
          const valido = Object.hasOwn(eventosDeSesion, accion.evento) || esEventoDeControl(accion.evento);
          assert.equal(valido, true, `Evento inválido en catálogo: ${accion.evento}`);
        } else if ("resultadoDominio" in accion) {
          assert.equal(RESULTADOS_DOMINIO.includes(accion.resultadoDominio), true, `Dominio inválido: ${accion.resultadoDominio}`);
          dominiosUsados.add(accion.resultadoDominio);
        }
      }
    }
  }
  assert.equal(dominiosUsados.size, RESULTADOS_DOMINIO.length);
});
