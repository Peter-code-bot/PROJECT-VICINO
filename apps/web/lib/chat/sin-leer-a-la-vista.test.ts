/**
 * Con mas de 100 conversaciones en una red, una vieja con algo sin leer tiene que
 * salir en la lista y contar en el globo: si no, nadie se entera de ese mensaje.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { sinFunciones } from "../pruebas/supabase-falso";

type ModuloLista = typeof import("../chat-list-data");
type Acciones = typeof import("../../app/(marketplace)/chat/actions");
type Fila = Record<string, string | number | null>;

const NEGOCIO = "aaaaaaaa-0000-4000-8000-000000000001";
const REDES = [
  { red: "whatsapp", canales: "canales_whatsapp", conversaciones: "conversaciones_whatsapp" },
  { red: "redes", canales: "canales_meta", conversaciones: "conversaciones_meta" },
] as const;

/** `total` conversaciones, una por minuto; c-1 es la mas nueva. `porLeer` da los mensajes sin leer de cada una. */
const conversaciones = (total: number, porLeer: (n: number) => number): Fila[] =>
  Array.from({ length: total }, (_, i) => ({
    id: `c-${i + 1}`,
    negocio_id: NEGOCIO,
    plataforma: "instagram",
    perfil_consultado_at: "2026-12-22T09:00:00Z",
    ultimo_mensaje_at: new Date(Date.UTC(2026, 11, 22) - i * 60_000).toISOString(),
    no_leidos: porLeer(i + 1),
  }));

/** Una base que si filtra, ordena y corta, en ese orden, como PostgREST. */
function base(tablas: Record<string, Fila[]>) {
  const consultadas: string[] = [];
  const from = (tabla: string) => {
    consultadas.push(tabla);
    const filtros: Array<(fila: Fila) => boolean> = [];
    let orden = "id";
    let tope = Infinity;
    let una = false;
    const consulta = {
      select: () => consulta,
      or: () => consulta,
      throwOnError: () => consulta,
      eq: (columna: string, valor: unknown) => (filtros.push((f) => f[columna] === valor), consulta),
      gt: (columna: string, valor: number) => (filtros.push((f) => Number(f[columna]) > valor), consulta),
      not: (columna: string, _es: "is", valor: unknown) => (filtros.push((f) => f[columna] !== valor), consulta),
      order: (columna: string) => ((orden = columna), consulta),
      limit: (cuantas: number) => ((tope = cuantas), consulta),
      maybeSingle: () => ((una = true), consulta),
      then(listo: (respuesta: { data: unknown; error: null }) => unknown) {
        const filas = (tablas[tabla] ?? [])
          .filter((fila) => filtros.every((pasa) => pasa(fila)))
          .toSorted((a, b) => String(b[orden]).localeCompare(String(a[orden])))
          .slice(0, tope);
        return listo({ data: una ? (filas[0] ?? null) : filas, error: null });
      },
    };
    return consulta;
  };
  const supabase = { auth: { getUser: async () => ({ data: { user: { id: NEGOCIO } }, error: null }) }, rpc: sinFunciones, from };
  return { supabase, consultadas };
}

/** Lo que ve un negocio con esas conversaciones en esa red: su lista y su globo. */
async function ver({ red, canales, conversaciones: tabla }: (typeof REDES)[number], filas: Fila[]) {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = "1";
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = "1";
  const cargar = async <T>(archivo: string) => {
    const { supabase, consultadas } = base({ [canales]: [{ id: "k-1", negocio_id: NEGOCIO }], [tabla]: filas });
    const modulo = await cargarReal<T>(archivo, {
      stubs: {
        "@/lib/supabase/server": { createClient: async () => supabase },
        "@sentry/nextjs": sentryEspia(),
        "@/lib/redes/nombres": {},
        "next/server": { after: () => assert.fail("ya se sabe como se llaman todos") },
        "next/navigation": {},
        "@/lib/revalidate-session": {},
        "@/lib/wallet/sincronizar": {},
        "@/lib/rate-limit": {},
      },
    });
    return { modulo, veces: () => consultadas.filter((t) => t === tabla).length };
  };
  const lista = await cargar<ModuloLista>("lib/chat-list-data.ts");
  const acciones = await cargar<Acciones>("app/(marketplace)/chat/actions.ts");
  const vistas = (await lista.modulo.getChatList())?.value[red]?.conversaciones ?? [];
  return {
    ids: vistas.map((c) => c.id),
    porLeerEnLaLista: vistas.reduce((suma, c) => suma + c.no_leidos, 0),
    globo: (await acciones.modulo.getTotalUnreadChats()).count,
    lecturas: lista.veces(),
  };
}

for (const donde of REDES) {
  test(`${donde.red}: una vieja sin leer entra en la lista de 100 y enciende el globo`, async () => {
    const v = await ver(donde, conversaciones(130, (n) => ({ 3: 1, 120: 4 })[n] ?? 0));
    assert.ok(v.ids.includes("c-120"), "tiene 4 mensajes que nadie ha visto");
    assert.equal(v.ids.length, 100);
    assert.equal(new Set(v.ids).size, 100, "la 3 sale una vez, aunque sea reciente y este sin leer");
    assert.ok(v.ids.includes("c-99") && !v.ids.includes("c-100"), "cede su lugar la mas vieja de las leidas");
    assert.deepEqual([v.porLeerEnLaLista, v.globo], [5, 5]);
  });

  test(`${donde.red}: con mas de 100 sin leer se ven las 100 mas recientes, y el globo cuenta esas`, async () => {
    // Las viejas tienen mas mensajes sin leer: no por eso le quitan el lugar a la que acaba de llegar.
    const v = await ver(donde, conversaciones(130, (n) => (n > 100 ? 9 : 1)));
    assert.deepEqual(v.ids.toSorted(), Array.from({ length: 100 }, (_, i) => `c-${i + 1}`).toSorted());
    assert.deepEqual([v.porLeerEnLaLista, v.globo], [100, 100]);
  });

  test(`${donde.red}: con menos de 100 vienen todas en una sola lectura`, async () => {
    const v = await ver(donde, conversaciones(40, (n) => (n === 40 ? 2 : 0)));
    assert.deepEqual([v.ids.length, v.porLeerEnLaLista, v.globo, v.lecturas], [40, 2, 2, 1]);
  });
}
