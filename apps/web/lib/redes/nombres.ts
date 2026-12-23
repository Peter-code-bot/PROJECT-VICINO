/**
 * Los avisos de Meta no dicen el nombre de quien escribe: se pide aparte. Lo hace el
 * servidor despues de entregar la lista de chats, con la sesion del negocio. Al
 * guardarlo, el aviso en vivo de su conversacion repinta la lista y el hilo.
 */
import "server-only";

import * as Sentry from "@sentry/nextjs";

import type { ContextoChat } from "@/lib/chat/contexto";
import { configuracionMeta } from "./config";
import { clienteDePagina, leerPerfilDeRed } from "./graph";
import { motivoDeMeta, redDe } from "./presentacion";

/** Los que se piden cada vez. Al guardarse, la lista se vuelve a pedir y siguen los demas. */
const POR_VISITA = 10;
const ESPERA_MS = 5_000;

/** Sin el permiso fallan todos: se avisa una vez por codigo en cada servidor. */
const avisados = new Set<number>();

export async function completarNombres({ supabase, userId }: ContextoChat): Promise<void> {
  const config = configuracionMeta();
  if (!config) return;
  const { data: sinNombre, error } = await supabase
    .from("conversaciones_meta")
    .select("id, plataforma, contacto_id, canales_meta(pagina_id)")
    .eq("negocio_id", userId)
    .is("perfil_consultado_at", null)
    .order("ultimo_mensaje_at", { ascending: false, nullsFirst: false })
    .limit(POR_VISITA);
  if (error) {
    Sentry.captureException(error, { tags: { surface: "chat", query: "redes_sin_nombre" } });
    return;
  }

  const paginas = new Map<string, ReturnType<typeof clienteDePagina>>();
  const comoPagina = (paginaId: string) => {
    const pagina = paginas.get(paginaId) ?? clienteDePagina({ ...config, timeoutMs: ESPERA_MS }, paginaId);
    paginas.set(paginaId, pagina);
    return pagina;
  };

  await Promise.all(
    sinNombre.map(async ({ id, plataforma, contacto_id, canales_meta: { pagina_id } }) => {
      const pagina = await comoPagina(pagina_id);
      const perfil = pagina.ok
        ? await leerPerfilDeRed(pagina.cliente, { red: redDe(plataforma), paginaId: pagina_id, contactoId: contacto_id })
        : pagina;
      if (!perfil.ok) {
        const motivo = motivoDeMeta(perfil.codigo);
        // Pasajero: no se apunta, y la siguiente visita lo vuelve a pedir.
        if (perfil.codigo === null || motivo === "ritmo" || motivo === "temporal") return;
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
