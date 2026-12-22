/**
 * La tira del ranking del inicio enlaza a /rankings, y en ese enlace iba la
 * zona de la persona (lat y lng): quedaba en el historial, en los registros y
 * en cualquier enlace compartido. /rankings lee la zona de la misma cookie, asi
 * que el enlace solo lleva coordenadas cuando son las de por defecto, que no
 * son de nadie y sin las cuales /rankings pediria activar la ubicacion.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../lib/pruebas/cargar-real";

type Tira = typeof import("./rankings-home-strip");
interface Consulta { user_lat: number; user_lng: number; radius_meters: number }

const CATEGORIA = { id: "c1", nombre: "Comida", slug: "comida" };
const PODIO = [1, 2, 3].map((rank) => ({
  rank, seller_id: `v${rank}`, display_name: `Tienda ${rank}`, foto: null, composite_score: 100 - rank, trust_points: 0, is_confiable: false, distancia_aprox: null,
}));
// A proposito distintas de las del codigo: asi se ve que salen del entorno.
const POR_DEFECTO = { NEXT_PUBLIC_DEFAULT_COORDS_LAT: "20.5", NEXT_PUBLIC_DEFAULT_COORDS_LNG: "-99.25" };
const ENLACE_POR_DEFECTO = { pathname: "/rankings", query: { category: "c1", lat: "20.5000", lng: "-99.2500" } };

let entorno: Record<string, string | undefined>;
beforeEach(() => {
  entorno = Object.fromEntries(Object.keys(POR_DEFECTO).map((clave) => [clave, process.env[clave]]));
  Object.assign(process.env, POR_DEFECTO);
});
afterEach(() => {
  for (const [clave, valor] of Object.entries(entorno)) {
    if (valor === undefined) delete process.env[clave];
    else process.env[clave] = valor;
  }
});

/** Pinta la tira del inicio con esas cookies: a donde enlaza y desde que punto pidio el ranking. */
async function pintar(galletas: Record<string, string>) {
  const enlaces: unknown[] = [];
  const consultas: Consulta[] = [];
  const { RankingsHomeStripSection } = await cargarReal<Tira>("components/rankings/rankings-home-strip.tsx", {
    stubs: {
      "next/headers": { cookies: async () => ({ get: (nombre: string) => (Object.hasOwn(galletas, nombre) ? { name: nombre, value: galletas[nombre] } : undefined) }) },
      "@/lib/rankings/queries": {
        currentPeriodInMexicoCity: () => "2026-12",
        getActiveCategoryIdsForPeriod: async () => [CATEGORIA.id],
        getCategories: async () => [CATEGORIA],
        getRankingHiperlocal: async (consulta: Consulta) => { consultas.push(consulta); return PODIO; },
      },
      "@/components/auth/auth-link": {
        default: ({ href, children }: { href: unknown; children: ReactNode }) => { enlaces.push(href); return createElement("a", null, children); },
      },
      "@/components/ui/user-avatar": { UserAvatar: () => null },
    },
  });
  const html = renderToStaticMarkup(await RankingsHomeStripSection());
  assert.match(html, /Los mejores en .*Comida/, "la tira se pinta");
  assert.equal(enlaces.length, 1, "la tira es un solo enlace");
  const [consulta] = consultas;
  return { enlace: enlaces[0], desde: consulta && [consulta.user_lat, consulta.user_lng, consulta.radius_meters] };
}

test("con zona guardada, el ranking es el de la zona y el enlace no la lleva", async () => {
  const { enlace, desde } = await pintar({ vicino_location: "19.072,-98.224", vicino_radius: "5000" });
  assert.deepEqual(desde, [19.072, -98.224, 5000]);
  assert.deepEqual(enlace, { pathname: "/rankings", query: { category: "c1" } });
});

test("sin zona guardada, el enlace lleva las coordenadas por defecto", async () => {
  const { enlace, desde } = await pintar({});
  assert.deepEqual(desde, [20.5, -99.25, 10000]);
  assert.deepEqual(enlace, ENLACE_POR_DEFECTO);
});

test("una cookie de zona que no se puede leer cuenta como sin zona", async () => {
  for (const ilegible of ["abc", "19.072,", ",-98.224"]) {
    const { enlace, desde } = await pintar({ vicino_location: ilegible });
    assert.deepEqual(desde, [20.5, -99.25, 10000], ilegible);
    assert.deepEqual(enlace, ENLACE_POR_DEFECTO, ilegible);
  }
});
