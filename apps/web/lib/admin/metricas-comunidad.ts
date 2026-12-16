import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { leerCuentasInternas } from "./cuentas-internas";
import {
  DOMINIOS_DE_PRUEBA,
  enTrozos,
  patronDeDominio,
  resumirComunidad,
  type ConteoComunidad,
} from "./cuentas-fuera-de-metricas";

type ClienteDeServicio = SupabaseClient<Database>;

export type ResultadoComunidad = { ok: true; conteo: ConteoComunidad } | { ok: false };

/** 100 UUID en un filtro .in() son unos 3,7 KB de URL: lejos de cualquier limite. */
const TROZO_DE_IDS = 100;

type IdsDeDominio = { ok: true; ids: string[] } | { ok: false; error: unknown };

/**
 * Usuarios reales y cuentas con Modo Vendedor para la tarjeta "Comunidad".
 *
 * Usuario real = perfil que no esta en public.cuentas_internas, el mismo
 * criterio de metricas_resumen_externas() y de toda metrica para terceros.
 *
 * Necesita el cliente de servicio: cuentas_internas y la columna `email` no
 * se leen con el cliente de usuario. Quien llame tiene que haber pasado antes
 * por requireAdminPage().
 *
 * Los totales salen de conteos exactos de la base (`count: "exact"`), no de
 * filas traidas y contadas aqui: PostgREST corta las respuestas a 1000 filas
 * sin avisar. Las listas que si se traen como filas (cuentas internas, perfiles
 * con correo de prueba) comprueban su conteo exacto y fallan si llegan cortas.
 */
export async function contarComunidad(admin: ClienteDeServicio): Promise<ResultadoComunidad> {
  const [perfiles, conModoVendedor, internas, porDominio] = await Promise.all([
    admin.from("profiles").select("id", { count: "exact", head: true }),
    admin.from("profiles").select("id", { count: "exact", head: true }).eq("es_vendedor", true),
    leerCuentasInternas(admin),
    Promise.all(DOMINIOS_DE_PRUEBA.map((dominio) => idsDeDominio(admin, dominio))),
  ]);

  const falloDominio = porDominio.find((dominio) => !dominio.ok);
  const fallo =
    perfiles.error ??
    conModoVendedor.error ??
    (falloDominio && !falloDominio.ok ? falloDominio.error : null) ??
    (perfiles.count === null || conModoVendedor.count === null ? new Error("conteo nulo") : null);
  // Primero el fallo de las otras lecturas, para no perderlo en Sentry si
  // cuentas_internas tambien fallo (leerCuentasInternas ya mando el suyo).
  if (fallo || perfiles.count === null || conModoVendedor.count === null) {
    Sentry.captureException(fallo ?? new Error("conteo nulo"), { tags: { action: "admin.metricas.comunidad" } });
    return { ok: false };
  }
  if (!internas.ok) return { ok: false };

  const trozos = await Promise.all(
    enTrozos([...internas.tipos.keys()], TROZO_DE_IDS).map((ids) =>
      admin.from("profiles").select("id, es_vendedor").in("id", ids),
    ),
  );
  // Un trozo sin filas y sin error se tomaria por "cero cuentas internas" e
  // inflaria la cifra: tambien es un fallo.
  const falloTrozo = trozos.find((trozo) => trozo.error || !trozo.data);
  if (falloTrozo) {
    Sentry.captureException(falloTrozo.error ?? new Error("perfiles internos incompletos"), {
      tags: { action: "admin.metricas.comunidad" },
    });
    return { ok: false };
  }

  const conteo = resumirComunidad({
    totalPerfiles: perfiles.count,
    totalConModoVendedor: conModoVendedor.count,
    perfilesInternos: trozos.flatMap((trozo) => trozo.data ?? []),
    idsDeDominioDePrueba: porDominio.flatMap((dominio) => (dominio.ok ? dominio.ids : [])),
  });
  return { ok: true, conteo };
}

/** Ids de los perfiles con correo de un dominio de prueba (para la alarma de cuentas sin marcar). */
async function idsDeDominio(admin: ClienteDeServicio, dominio: string): Promise<IdsDeDominio> {
  const { data, count, error } = await admin
    .from("profiles")
    .select("id", { count: "exact" })
    .ilike("email", patronDeDominio(dominio));
  if (error || !data || count === null || count !== data.length) {
    return { ok: false, error: error ?? new Error(`perfiles de ${dominio} incompletos`) };
  }
  return { ok: true, ids: data.map((fila) => fila.id) };
}
