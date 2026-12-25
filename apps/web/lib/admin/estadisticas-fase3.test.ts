import assert from "node:assert/strict";
import test from "node:test";
import { seccionesEstadisticas } from "./estadisticas-catalogo";
import { estadisticasCategoriasSchema, rankingsDeCategorias } from "./estadisticas-categorias";
import { esEventoDeControl, eventoDeFormulario } from "../metricas/interacciones-controles";
import { eventosDeSesion } from "../metricas/interacciones-sesion";

test("las 6 claves nuevas de Fase 3 son válidas y figuran en el catálogo", () => {
  const clavesF3 = [
    "tienda:abrir_enlace_externo",
    "inicio:ver_todas_categorias",
    "inicio:quitar_filtro_categoria",
    "buscar:ejecutar_busqueda",
    "buscar:aplicar_filtros",
    "buscar:abrir_publicacion",
  ] as const;

  const eventosEnCatalogo = new Set<string>();
  for (const seccion of seccionesEstadisticas) {
    for (const grupo of seccion.grupos) {
      for (const accion of grupo.acciones) {
        if (typeof accion !== "string" && "evento" in accion) {
          assert.equal(
            Object.hasOwn(eventosDeSesion, accion.evento) || esEventoDeControl(accion.evento),
            true,
            `Evento inválido: ${accion.evento}`,
          );
          eventosEnCatalogo.add(accion.evento);
        }
      }
    }
  }

  for (const clave of clavesF3) {
    assert.equal(esEventoDeControl(clave), true, `No reconocida: ${clave}`);
    assert.equal(eventosEnCatalogo.has(clave), true, `Falta en catálogo: ${clave}`);
  }

  assert.equal(esEventoDeControl("chat:abrir_enlace_externo"), false);
  assert.equal(esEventoDeControl("inicio:ejecutar_busqueda"), false);

  const perfilTienda = seccionesEstadisticas
    .find(s => s.id === "tienda-publica")?.grupos
    .find(g => g.id === "perfil")?.acciones ?? [];
  assert.equal(perfilTienda.some(a => typeof a !== "string" && "evento" in a && a.evento === "tienda:abrir_enlace_externo"), true);
  assert.equal(perfilTienda.some(a => typeof a !== "string" && "resultadoDominio" in a && a.resultadoDominio === "enlaces_externos" && a.etiqueta === "Tiendas con clics en enlaces externos"), true);

  const buscarResultados = seccionesEstadisticas
    .find(s => s.id === "buscar")?.grupos
    .find(g => g.id === "resultados")?.acciones ?? [];
  assert.equal(buscarResultados.includes("Limpiar búsqueda"), true);
});

test("eventoDeFormulario valida data-interaccion-submit y rechaza claves reservadas o inválidas", () => {
  const form = (attr: string | null) => ({ getAttribute: (n: string) => (n === "data-interaccion-submit" ? attr : null) }) as unknown as Element;
  assert.equal(eventoDeFormulario("buscar", form("ejecutar_busqueda")), "buscar:ejecutar_busqueda");
  assert.equal(eventoDeFormulario("buscar", form(null)), null);
  assert.equal(eventoDeFormulario("buscar", form("")), null);
  assert.equal(eventoDeFormulario("buscar", form("vista")), null);
  assert.equal(eventoDeFormulario("publicar", form("publicacion_creada")), null);
  assert.equal(eventoDeFormulario("inicio", form("ejecutar_busqueda")), null);
  assert.equal(eventoDeFormulario("buscar", form("no_existe")), null);
});

test("estadisticasCategoriasSchema admite 4 rankings y conserva compatibilidad con 3 rankings", () => {
  assert.equal(rankingsDeCategorias.inicio.titulo, "Categorías más exploradas en Inicio");
  const corte = { estado: "recopilando" as const, inicio: "2026-12-25" };
  const disponible = {
    estado: "disponible" as const,
    inicio: "2026-12-17",
    fin: "2026-12-24",
    filas: [{ categoria: "Ropa y Moda", slug: "ropa", total: 5 }],
  };

  assert.equal(estadisticasCategoriasSchema.safeParse({
    inicio: disponible,
    buscadas: corte,
    solicitadas: disponible,
    publicadas: corte,
  }).success, true);

  assert.equal(estadisticasCategoriasSchema.safeParse({
    buscadas: corte,
    solicitadas: disponible,
    publicadas: corte,
  }).success, true);
});
