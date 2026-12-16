"use server";

import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { sesionesCuentaSchema, type ConsultaSesiones } from "@/lib/metricas/interacciones-sesion";

export async function consultarSesiones(_previo: ConsultaSesiones, formulario: FormData): Promise<ConsultaSesiones> {
  const { supabase } = await requireAdminPage();
  const entrada = formulario.get("usuario");
  const usuario = typeof entrada === "string" ? entrada.trim().replace(/^@/, "") : "";
  if (!/^[A-Za-z0-9_]{3,30}$/.test(usuario)) return { estado: "usuario_invalido" };
  const segundoFactor = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (segundoFactor.error) return { estado: "error" };
  if (segundoFactor.data.currentLevel !== "aal2") return { estado: "requiere_verificacion" };

  const { data, error } = await supabase.rpc("obtener_sesiones_cuenta_panel", { p_usuario: usuario });
  if (error?.code === "PGRST202") return { estado: "sin_medicion" };
  const respuesta = sesionesCuentaSchema.safeParse(data);
  if (error || !respuesta.success) return { estado: "error" };
  if (respuesta.data.estado === "sin_autorizacion") return { estado: "sin_autorizacion" };

  const eventos = respuesta.data.eventos;
  const ids = [...new Set(eventos.flatMap(({ publicacion_id }) => publicacion_id ? [publicacion_id] : []))];
  const { data: publicaciones } = ids.length ? await supabase.from("products_services").select("id,titulo")
    .in("id", ids).eq("estatus", "disponible").eq("is_hidden", false) : { data: [] };
  const titulos = new Map(publicaciones?.map(publicacion => [publicacion.id, publicacion.titulo]));
  return {
    estado: "disponible", usuario,
    eventos: eventos.map(evento => ({ ...evento, titulo: evento.publicacion_id ? titulos.get(evento.publicacion_id) ?? null : null })),
  };
}
