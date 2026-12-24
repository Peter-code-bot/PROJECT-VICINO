/**
 * Los avisos de Meta no dicen el nombre de quien escribe: se pide aparte. Lo hace el
 * servidor despues de entregar la lista de chats, con la sesion del negocio. Al
 * guardarlo, el aviso en vivo de su conversacion repinta la lista y el hilo.
 *
 * Se piden con lo mismo que se contesta: en una cuenta que conecto el vendedor, con su llave.
 */
import "server-only";

import * as Sentry from "@sentry/nextjs";

import type { ContextoChat } from "@/lib/chat/contexto";
import { esDelEquipo } from "./conexiones";
import { configuracionMeta } from "./config";
import { clienteDeCuenta, leerPerfilDeRed } from "./graph";
import { llaveDeCanal } from "./llave-de-canal";
import { motivoDeMeta, redDe } from "./presentacion";

/** Los que se piden cada vez. Al guardarse, la lista se vuelve a pedir y siguen los demas. */
const POR_VISITA = 10;
const ESPERA_MS = 5_000;

/** Sin el permiso fallan todos: se avisa una vez por codigo en cada servidor. */
const avisados = new Set<number>();

interface Cuenta {
  id: string;
  plataforma: string;
  pagina_id: string;
  origen?: string | null;
}

/** null: no hay con que pedirlos. */
async function comoPagina(cuenta: Cuenta, tienda: string) {
  const red = redDe(cuenta.plataforma);
  const llave = await llaveDeCanal(cuenta, red, tienda);
  const config = llave.ok ? (llave.cliente ?? configuracionMeta()) : null;
  return config && clienteDeCuenta({ ...config, timeoutMs: ESPERA_MS }, { red, paginaId: cuenta.pagina_id });
}

export async function completarNombres({ supabase, userId }: ContextoChat): Promise<void> {
  const { data: sinNombre, error } = await supabase
    .from("conversaciones_meta")
    .select("id, plataforma, contacto_id, canales_meta(*)")
    .eq("negocio_id", userId)
    .is("perfil_consultado_at", null)
    .order("ultimo_mensaje_at", { ascending: false, nullsFirst: false })
    .limit(POR_VISITA);
  if (error) {
    Sentry.captureException(error, { tags: { surface: "chat", query: "redes_sin_nombre" } });
    return;
  }

  const paginas = new Map<string, ReturnType<typeof comoPagina>>();
  const paginaDe = (cuenta: Cuenta) => {
    // El token de VICINO vale para las dos redes de una pagina; la llave de un vendedor, solo para su cuenta.
    const clave = esDelEquipo(cuenta) ? cuenta.pagina_id : cuenta.id;
    const pagina = paginas.get(clave) ?? comoPagina(cuenta, userId);
    paginas.set(clave, pagina);
    return pagina;
  };

  await Promise.all(
    sinNombre.map(async ({ id, plataforma, contacto_id, canales_meta: cuenta }) => {
      const pagina = await paginaDe(cuenta);
      if (!pagina) return;
      const perfil = pagina.ok
        ? await leerPerfilDeRed(pagina.cliente, { red: redDe(plataforma), paginaId: cuenta.pagina_id, contactoId: contacto_id })
        : pagina;
      if (!perfil.ok) {
        const motivo = motivoDeMeta(perfil.codigo);
        // Pasajero, o la llave de la tienda no sirvio (los codigos propios son negativos):
        // no se apunta, y la siguiente visita lo vuelve a pedir.
        if (perfil.codigo === null || perfil.codigo < 0 || motivo === "ritmo" || motivo === "temporal") return;
        if (motivo === "permiso" && !avisados.has(perfil.codigo)) {
          avisados.add(perfil.codigo);
          Sentry.captureMessage(`Meta no deja leer los nombres (${perfil.codigo})`, {
            level: "warning",
            tags: { surface: "chat", codigo: String(perfil.codigo) },
            extra: { detalle: perfil.detalle },
          });
        }
      }
      const { error: alGuardar } = await supabase.rpc("guardar_perfil_conversacion_meta", {
        p_conversacion_id: id,
        p_nombre: (perfil.ok && perfil.nombre) || undefined,
        p_usuario: (perfil.ok && perfil.usuario) || undefined,
      });
      if (alGuardar) Sentry.captureException(alGuardar, { tags: { surface: "chat", query: "redes_guardar_nombre" } });
    }),
  );
}
