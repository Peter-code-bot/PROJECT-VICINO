"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { requireAdmin } from "@/lib/auth/require-admin";
import { comprobarClaveDeSeguridad } from "@/lib/admin/clave-de-seguridad";
import { enforce, writeRateLimit } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { hintDeErrorRpc, mensajePagos } from "@/lib/pagos/errores";
import {
  atenderAlertaSchema,
  desvincularCuentaSchema,
  habilitarVendedorSchema,
  leerFormulario,
  pausaGeneralSchema,
  reactivarCuentaSchema,
  resolverCapturaFallidaSchema,
  resolverDisputaSchema,
  resolverReclamoSchema,
} from "@/lib/pagos/admin-esquemas";

export type EstadoAccionPagos = { error?: string; ok?: true };

/**
 * Lo comun de todas las acciones, en el orden de app/admin/users/actions.ts:
 * sesion de admin -> segunda clave -> cuota de escritura -> zod. El actor sale
 * de la sesion, nunca del formulario, y el RPC vuelve a comprobar que sea admin
 * y que no sea parte. El cliente de servicio se crea solo despues de todo eso.
 */
async function preparar<T>(
  esquema: z.ZodType<T>,
  formData: FormData,
): Promise<{ ok: true; actorId: string; datos: T } | { ok: false; estado: EstadoAccionPagos }> {
  let actorId: string;
  try {
    actorId = (await requireAdmin()).user.id;
  } catch {
    return { ok: false, estado: { error: mensajePagos("no_es_admin") } };
  }

  const claveEnviada = formData.get("clave");
  const clave = await comprobarClaveDeSeguridad(actorId, typeof claveEnviada === "string" ? claveEnviada : null);
  if (!clave.ok) return { ok: false, estado: { error: clave.error } };

  const rate = await enforce(writeRateLimit, `write:${actorId}`);
  if (!rate.ok) return { ok: false, estado: { error: rate.error } };

  const leido = leerFormulario(esquema, formData);
  if (!leido.ok) return { ok: false, estado: { error: mensajePagos(leido.error) } };
  return { ok: true, actorId, datos: leido.datos };
}

function terminar(error: unknown): EstadoAccionPagos {
  // Nunca el texto de Postgres: solo el hint del contrato (o el generico).
  if (error) return { error: mensajePagos(hintDeErrorRpc(error)) };
  revalidatePath("/admin/pagos");
  return { ok: true };
}

export async function habilitarVendedor(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(habilitarVendedorSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_habilitar_vendedor_piloto", {
    p_actor_id: listo.actorId,
    p_user_id: listo.datos.userId,
    p_habilitar: listo.datos.habilitar,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}

export async function desvincularCuenta(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(desvincularCuentaSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_desvincular_cuenta", {
    p_actor_id: listo.actorId,
    p_user_id: listo.datos.userId,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}

export async function reactivarCuenta(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(reactivarCuentaSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_reactivar_cuenta", {
    p_actor_id: listo.actorId,
    p_user_id: listo.datos.userId,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}

export async function resolverReclamo(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(resolverReclamoSchema, formData);
  if (!listo.ok) return listo.estado;
  const { reclamoId, resultado, nota, montoCentavos } = listo.datos;
  const { error } = await createAdminClient().rpc("resolver_reclamo_orden", {
    p_actor_id: listo.actorId,
    p_reclamo_id: reclamoId,
    p_resultado: resultado,
    p_nota: nota,
    ...(montoCentavos === null ? {} : { p_monto_reembolso: montoCentavos }),
  });
  return terminar(error);
}

export async function resolverDisputa(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(resolverDisputaSchema, formData);
  if (!listo.ok) return listo.estado;
  const { ordenId, resultado, nota, montoCentavos } = listo.datos;
  const { error } = await createAdminClient().rpc("pagos_resolver_disputa", {
    p_actor_id: listo.actorId,
    p_orden_id: ordenId,
    p_resultado: resultado,
    p_nota: nota,
    ...(montoCentavos === null ? {} : { p_monto_reembolso: montoCentavos }),
  });
  return terminar(error);
}

export async function resolverCapturaFallida(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(resolverCapturaFallidaSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_resolver_captura_fallida", {
    p_actor_id: listo.actorId,
    p_orden_id: listo.datos.ordenId,
    p_accion: listo.datos.accion,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}

export async function atenderAlerta(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(atenderAlertaSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_atender_alerta", {
    p_actor_id: listo.actorId,
    p_alerta_id: listo.datos.alertaId,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}

/** Detiene los cobros de todos los vendedores. Repetirla no cambia nada. */
export async function pausarCobros(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(pausaGeneralSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_pausar_todos", {
    p_actor_id: listo.actorId,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}

/** Termina la pausa y regresa solo a quien ella detuvo. Repetirla no cambia nada. */
export async function reanudarCobros(_prev: EstadoAccionPagos, formData: FormData): Promise<EstadoAccionPagos> {
  const listo = await preparar(pausaGeneralSchema, formData);
  if (!listo.ok) return listo.estado;
  const { error } = await createAdminClient().rpc("pagos_reanudar_todos", {
    p_actor_id: listo.actorId,
    p_nota: listo.datos.nota,
  });
  return terminar(error);
}
