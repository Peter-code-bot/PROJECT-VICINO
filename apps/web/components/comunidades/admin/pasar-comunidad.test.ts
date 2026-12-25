/** Pasar la comunidad: a quién se le puede pasar, que antes se pregunta, y que la pantalla no se queda con lo de antes. */
import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_SE_PUEDE_REPETIR } from "../../../lib/comunidades/errores";
import type { MiembroComunidad } from "../../../lib/comunidades/tipos";
import { buscarElementos, buscarPorProp } from "../../../lib/pruebas/cargar-real";
import {
  ACCIONES_MANDO,
  AVISO_DE_OTRA_VERSION,
  COMUNIDAD,
  cortada,
  deOtraVersion,
  pantalla,
  reposo,
} from "../../../lib/pruebas/pantalla-de-comunidad";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";

const persona = (user_id: string, nombre: string, role: string): MiembroComunidad => ({
  user_id, nombre, role, foto: null, joined_at: "2026-12-01T08:00:00Z",
});
const YO = persona("yo", "Yo", "owner");
const ANA = persona("ana", "Ana", "member");
const BETO = persona("beto", "Beto", "moderator");
const seQuedaComo = (mi_rol: string | null) => async () => ({ data: { mi_rol } });

async function seccion(pasarComunidad: () => Promise<unknown>, miembros: MiembroComunidad[] = [YO, ANA, BETO]) {
  const pedidos: unknown[] = [];
  const cambios: unknown[][] = [];
  let quitada = false;
  const panel = await pantalla(
    "admin/pasar-comunidad.tsx",
    "PasarComunidad",
    {
      communityId: COMUNIDAD,
      miUserId: "yo",
      padron: {
        miembros, hayMas: false, cargandoMas: false, moderadoresFuera: 0, error: undefined,
        cargarMas: async () => {},
        cambiarRol: (...cambio: unknown[]) => cambios.push(cambio),
        quitar: (userId: string) => cambios.push([userId, "fuera"]),
      },
      onQuitar: () => (quitada = true),
    },
    {},
    {
      stubs: {
        [ACCIONES_MANDO]: {
          pasarComunidad: (pedido: unknown) => {
            pedidos.push(pedido);
            return pasarComunidad();
          },
        },
      },
    },
  );
  /** Las personas que se ofrecen, en orden. Vacía en el segundo paso, que ya es la pregunta. */
  const filas = () =>
    buscarElementos(panel.arbol(), "li").map(
      (li) => (li.props?.children as { props: { persona: MiembroComunidad; onElegir: () => void } }).props,
    );
  return {
    ...panel, pedidos, cambios, filas,
    quitada: () => quitada,
    texto: () => textoDe(panel.arbol()).replace(/\s+/g, " "),
    nombres: () => filas().map((f) => f.persona.nombre),
    elegir: (nombre: string) => filas().find((f) => f.persona.nombre === nombre)!.onElegir(),
    /** `onOpenChange` es lo que llaman el botón de la sección, la X, Escape y tocar fuera. */
    dialogo: () =>
      [true, false].flatMap((open) => buscarPorProp(panel.arbol(), "open", open))[0] as {
        open: boolean;
        onOpenChange: (abrir: boolean) => void;
      },
    confirmar: async () => {
      panel.uno("variant", "primary").onClick?.();
      await reposo();
    },
  };
}

test("se ofrece primero a los moderadores, y nunca a quien la administra", async () => {
  const s = await seccion(cortada);
  assert.deepEqual(s.nombres(), ["Beto", "Ana"]);
});

test("elegir a alguien no la pasa: pregunta con su nombre y dice qué va a poder hacer", async () => {
  const s = await seccion(cortada);
  s.elegir("Ana");
  assert.deepEqual(s.pedidos, []);
  assert.deepEqual(s.nombres(), []);
  assert.match(s.texto(), /¿Pasar la comunidad a Ana\?/);
  assert.match(s.texto(), /Ana podrá cambiarla, nombrar moderadores y eliminarla\. Tú dejarás de administrarla, y solo Ana podría regresártela\./);
  // «Elegir a otra persona» regresa a la lista.
  s.uno("children", "Elegir a otra persona").onClick?.();
  assert.deepEqual(s.nombres(), ["Beto", "Ana"]);
  assert.deepEqual(s.pedidos, []);
});

test("si me quedo moderando, cambian los dos roles y sigo en esta pantalla", async () => {
  const s = await seccion(seQuedaComo("moderator"));
  s.elegir("Ana");
  await s.confirmar();
  assert.deepEqual(s.pedidos, [{ community_id: COMUNIDAD, user_id: "ana" }]);
  assert.deepEqual(s.cambios, [["ana", "owner"], ["yo", "moderator"]]);
  assert.deepEqual(s.avisos, [["bien", "Ana ya administra la comunidad. Tú te quedas moderando."]]);
  assert.deepEqual(s.rutas, ["refresh"]);
  assert.equal(s.quitada(), true);
});

test("si me quedo como miembro, esta pantalla ya no es mía: voy a la comunidad", async () => {
  const s = await seccion(seQuedaComo("member"));
  s.elegir("Beto");
  await s.confirmar();
  assert.deepEqual(s.cambios, [["beto", "owner"], ["yo", "member"]]);
  assert.deepEqual(s.avisos, [["bien", "Beto ya administra la comunidad. Tú te quedas como miembro."]]);
  assert.deepEqual(s.rutas, [`/comunidades/${COMUNIDAD}`, "refresh"]);
});

test("si se corta, no se sabe si se pasó: la pregunta sigue abierta y se puede repetir", async () => {
  let primera = true;
  const s = await seccion(async () => {
    if (!primera) return { data: { mi_rol: null } };
    primera = false;
    return cortada();
  });
  s.elegir("Ana");
  await s.confirmar();
  assert.deepEqual(s.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
  assert.match(s.texto(), /¿Pasar la comunidad a Ana\?/);
  assert.deepEqual([s.cambios, s.rutas, s.quitada()], [[], [], false]);
  // La segunda dice que ya no la administro. No se sabe a quién se pasó, y no se afirma.
  await s.confirmar();
  assert.deepEqual(s.avisos.slice(1), [["nota", "Ya no administras esta comunidad."]]);
  assert.deepEqual(s.cambios, []);
  assert.deepEqual(s.rutas, [`/comunidades/${COMUNIDAD}`, "refresh"]);
  assert.equal(s.quitada(), true);
});

test("desde una página de la versión anterior, el aviso trae el botón para actualizarla", async () => {
  const s = await seccion(deOtraVersion);
  s.elegir("Ana");
  await s.confirmar();
  assert.deepEqual(s.avisos, [AVISO_DE_OTRA_VERSION]);
});

test("si la persona ya se había ido, sale de la lista y se elige a otra", async () => {
  const s = await seccion(async () => ({ error: "Esa persona no es miembro de la comunidad." }));
  s.elegir("Ana");
  await s.confirmar();
  assert.deepEqual(s.avisos, [["nota", "Ana ya no estaba en la comunidad."]]);
  assert.deepEqual(s.cambios, [["ana", "fuera"]]);
  assert.deepEqual(s.nombres(), ["Beto", "Ana"]);
  assert.deepEqual([s.rutas, s.quitada()], [[], false]);
});

test("si esa persona no puede administrarla, se dice y no cambia nada", async () => {
  const motivo = "Esa persona no puede administrar otra comunidad por ahora.";
  const s = await seccion(async () => ({ error: motivo }));
  s.elegir("Ana");
  await s.confirmar();
  assert.deepEqual(s.avisos, [["mal", motivo]]);
  assert.deepEqual([s.cambios, s.rutas, s.quitada()], [[], [], false]);
});

test("si la base todavía no sabe pasarla, se dice sin error y la sección se quita", async () => {
  const s = await seccion(async () => ({ sinFuncion: true }));
  s.elegir("Ana");
  await s.confirmar();
  assert.deepEqual(s.avisos, [["nota", "Por ahora no se puede pasar la comunidad."]]);
  assert.deepEqual([s.cambios, s.rutas, s.quitada()], [[], [], true]);
});

test("mientras se está pasando no se cierra, y un segundo toque no la manda dos veces", async () => {
  const s = await seccion(() => new Promise(() => {}));
  s.dialogo().onOpenChange(true);
  s.elegir("Ana");
  await s.confirmar();
  s.dialogo().onOpenChange(false);
  assert.equal(s.dialogo().open, true);
  assert.match(s.texto(), /¿Pasar la comunidad a Ana\?/);
  assert.equal(s.uno("variant", "primary").loading, true);
  await s.confirmar();
  assert.equal(s.pedidos.length, 1);
});

test("al cerrar y volver a abrir se elige de nuevo", async () => {
  const s = await seccion(cortada);
  s.dialogo().onOpenChange(true);
  s.elegir("Ana");
  s.dialogo().onOpenChange(false);
  assert.equal(s.dialogo().open, false);
  s.dialogo().onOpenChange(true);
  assert.deepEqual(s.nombres(), ["Beto", "Ana"]);
});

test("en el panel sale solo a quien la administra, si la base ya sabe, y se quita cuando ya no hay nada que pasar", async () => {
  const enElPanel = async (mi_rol: string, puedePasarla: boolean) => {
    const panel = await pantalla(
      "admin/admin-panel.tsx",
      "AdminPanel",
      {
        detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion: "", mi_rol, es_privada: false },
        centro: null, solicitudes: { items: [], cursor: null }, miembros: { items: [], cursor: null }, miUserId: "yo", topeModeradores: 5,
        puedePasarla, invitaciones: { items: [] }, eventos: { items: [] },
      },
      {},
      { stubs: { "./use-padron": { usePadron: () => ({}) } } },
    );
    return () => buscarPorProp(panel.arbol(), "titulo", "Pasar la comunidad");
  };
  const seccionDe = await enElPanel("owner", true);
  assert.equal(seccionDe().length, 1);
  (seccionDe()[0]!.children as { props: { onQuitar: () => void } }).props.onQuitar();
  assert.equal(seccionDe().length, 0);
  assert.equal((await enElPanel("owner", false))().length, 0);
  assert.equal((await enElPanel("moderator", true))().length, 0);
});

test("si la lista no trae a nadie más, no sale el botón y no se afirma que no haya otros miembros", async () => {
  const s = await seccion(cortada, [YO]);
  assert.match(s.texto(), /^Por ahora no hay a quién pasársela\. Cuando entre alguien más, aquí podrás hacerlo\.$/);
  assert.doesNotMatch(s.texto(), /Pasar la comunidad/);
});
