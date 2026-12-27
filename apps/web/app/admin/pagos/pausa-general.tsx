import { createAdminClient } from "@/lib/supabase/admin";
import { SeccionPausa } from "./seccion-pausa";

/** Antes de la migración 20261231000400 no hay pausa que enseñar: la página se queda como estaba. */
const SIN_LA_TABLA: ReadonlySet<string> = new Set(["PGRST205", "42P01"]);

const enPalabras = (fecha: string): string =>
  new Date(fecha).toLocaleString("es-MX", { dateStyle: "long", timeStyle: "short", timeZone: "America/Mexico_City" });

/** Las filas, solo si llegaron todas: la base recorta una respuesta muy larga, y un número a medias engaña. */
const completas = <F,>({ error, data, count }: { error: unknown; data: F[] | null; count: number | null }): F[] | null =>
  !error && data && data.length === count ? data : null;

/**
 * Pausar los cobros de todos los vendedores, o volver a permitirlos. La pinta AdminPagosPage, que ya comprobó el rol.
 * Si no se puede contar a cuántos afecta, los botones se quedan: en una emergencia importa más poder pausar.
 */
export async function PausaGeneral() {
  const admin = createAdminClient();
  const [pausa, cobran, suspendidas, alertas] = await Promise.all([
    admin.from("pagos_pausa_general").select("desde").maybeSingle(),
    // Los mismos que detiene pagos_pausar_todos.
    admin
      .from("pagos_cuentas_vendedor")
      .select("id", { count: "exact", head: true })
      .not("user_id", "is", null)
      .in("estado", ["activa", "pendiente", "restringida"])
      .or("habilitado_piloto.eq.true,cuenta_externa_id.not.is.null"),
    // A quien detuvo la pausa, y a quien se quedó detenido al terminar otra: los distingue el motivo.
    admin
      .from("pagos_cuentas_vendedor")
      .select("id, user_id, suspendida_motivo", { count: "exact" })
      .not("user_id", "is", null)
      .eq("estado", "suspendida")
      .in("suspendida_motivo", ["pausa_general", "pausa_con_alerta"]),
    // Con una alerta abierta, de su cuenta o de una de sus órdenes, pagos_reanudar_todos no regresa a nadie.
    admin.from("pagos_alertas").select("cuenta_id, ordenes_pago(seller_id)", { count: "exact" }).is("atendida_at", null),
  ]);
  if (pausa.error) {
    if (SIN_LA_TABLA.has(pausa.error.code)) return null;
    return (
      <p role="alert" className="text-sm text-danger">
        No se pudo leer si los cobros están en pausa. Recarga la página.
      </p>
    );
  }
  const desde = pausa.data?.desde ?? null;
  const motivo = desde ? "pausa_general" : "pausa_con_alerta";
  const detenidos = completas(suspendidas)?.filter((cuenta) => cuenta.suspendida_motivo === motivo);
  const abiertas = completas(alertas);
  const conAlerta = new Set(abiertas?.flatMap((alerta) => [alerta.cuenta_id, alerta.ordenes_pago?.seller_id]));
  const vuelven = abiertas && detenidos?.filter(({ id, user_id }) => !conAlerta.has(id) && !conAlerta.has(user_id));
  return (
    <SeccionPausa
      desde={desde && enPalabras(desde)}
      cobran={cobran.error ? null : cobran.count}
      detenidos={detenidos?.length ?? null}
      vuelven={vuelven?.length ?? null}
    />
  );
}
