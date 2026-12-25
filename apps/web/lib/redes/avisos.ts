/**
 * Que Meta deje de avisar de una pagina: al desconectarla en /admin/redes y al darse
 * de baja su negocio. Borrar sus filas no basta, Meta no se entera.
 */
import "server-only";

import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";

import { prepararApagado } from "@/lib/redes/apagar-avisos";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { configuracionMeta } from "@/lib/redes/config";
import { SIN_TABLA, codigoDeLaBase, esDelEquipo, leerCanales, redDelCanal, type CanalDeMeta } from "@/lib/redes/conexiones";
import { clienteDePagina, quitarSuscripcion, type FalloDeMeta } from "@/lib/redes/graph";
import type { createClient } from "@/lib/supabase/server";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

type Cliente = Awaited<ReturnType<typeof createClient>>;

/** `null` si Meta deja de avisar de esa pagina. */
export async function quitarAvisos(paginaId: string): Promise<FalloDeMeta | null> {
  const config = configuracionMeta();
  if (!config) return { ok: false, codigo: null, detalle: "Servidor sin token de Meta" };
  const pagina = await clienteDePagina(config, paginaId);
  const quitada = pagina.ok ? await quitarSuscripcion(pagina.cliente, paginaId) : pagina;
  return quitada.ok ? null : quitada;
}

/**
 * Las cuentas de quien se da de baja. Se leen antes de borrar: con su perfil se va
 * tambien esa lista. Si no se puede leer, la baja sigue. Apagadas las tres banderas no se
 * consulta: las tablas pueden no existir todavia. Si falta una, ninguna tienda pudo conectar nada.
 */
export async function cuentasDe(supabase: Cliente, negocioId: string): Promise<CanalDeMeta[]> {
  if (!BANDEJA_META_ACTIVA && !BANDEJA_WHATSAPP_ACTIVA && !CONECTAR_REDES_ACTIVO) return [];
  try {
    return await leerCanales(supabase, negocioId);
  } catch (error) {
    if (codigoDeLaBase(error) !== SIN_TABLA) Sentry.captureException(error, { tags: { action: "account/delete", step: "paginas_meta" } });
    return [];
  }
}

/**
 * Las paginas que conecto el equipo: sus avisos se quitan con el token de VICINO. Su WhatsApp no
 * va: los avisos de esa cuenta son de todos los numeros que tenga.
 */
export function paginasDelEquipo(cuentas: readonly CanalDeMeta[]): string[] {
  if (!BANDEJA_META_ACTIVA) return [];
  const paginas = cuentas.filter((canal) => esDelEquipo(canal) && canal.plataforma !== "whatsapp").map((canal) => canal.pagina_id);
  // Messenger e Instagram de un negocio comparten pagina.
  return [...new Set(paginas)];
}

/** Ya con la baja contestada. Si Meta no quiere, queda anotado de que pagina hay que quitarlos a mano. */
export function quitarAvisosTrasLaBaja(paginas: string[]): void {
  if (paginas.length === 0) return;
  after(async () => {
    for (const paginaId of paginas) {
      const fallo = await quitarAvisos(paginaId);
      if (!fallo) continue;
      Sentry.captureMessage("Meta no quito los avisos de una pagina dada de baja", {
        level: "warning",
        tags: { action: "account/delete", codigo: String(fallo.codigo) },
        extra: { paginaId, detalle: fallo.detalle },
      });
      // Sentry vacia su cola al responder, y esto corre despues.
      await Sentry.flush(2000);
    }
  });
}

/** Las que conecto su tienda, listas para pedirle a Meta que deje de avisar de ellas. */
export interface CuentasDeLaTienda {
  /** De donde quitarlos en Meta, por si no se supo si la cuenta se borro. */
  enMeta: string[];
  /** Ya con la baja contestada. */
  quitarAvisosTrasLaBaja: () => void;
}

/**
 * Sus llaves se van con su perfil: se abren antes de borrar y se quedan en memoria hasta
 * usarse. Si una no abre, la baja sigue y al final queda anotado cual es. No van las que ya
 * solto, ni las de una pagina que ya se pide con el token de VICINO.
 */
export async function prepararLasDeLaTienda(cuentas: readonly CanalDeMeta[], tienda: string, yaPedidas: readonly string[]): Promise<CuentasDeLaTienda> {
  const suyas = cuentas.filter((cuenta) => !esDelEquipo(cuenta) && cuenta.conexion !== "desconectada" && !yaPedidas.includes(cuenta.pagina_id));
  const listas = await Promise.all(suyas.map((cuenta) => prepararApagado(cuenta, redDelCanal(cuenta.plataforma), tienda)));
  return {
    enMeta: suyas.map((cuenta) => cuenta.pagina_id),
    quitarAvisosTrasLaBaja: () => {
      if (listas.length === 0) return;
      after(async () => {
        await Promise.all(listas.map((apagar) => apagar()));
        // Igual que arriba.
        await Sentry.flush(2000);
      });
    },
  };
}
