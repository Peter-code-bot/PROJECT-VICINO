import Link from "next/link";
import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { Lock } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { ComunidadNoDisponible } from "@/components/comunidades/no-disponible";
import { EventoTarjeta } from "@/components/comunidades/eventos/evento-tarjeta";
import { EventosPasados } from "@/components/comunidades/eventos/eventos-pasados";
import {
  CODIGO_NO_EXISTE,
  CODIGO_PERMISO,
  traducirErrorComunidad,
} from "@/lib/comunidades/errores";
import { leerEventosConFoto } from "@/lib/comunidades/eventos/leer-eventos";

interface Props {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Eventos — Comunidades VICINO" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Estados de la base que no son un incidente: la comunidad dejo de verse entre una lectura y otra. */
const ESPERADOS = new Set([CODIGO_NO_EXISTE, CODIGO_PERMISO]);

/**
 * Los eventos de una comunidad: los proximos (cancelados incluidos, con su
 * etiqueta) al pintar, y los pasados solo cuando alguien los abre.
 *
 * Quien no puede ver los eventos (privada sin ser miembro, o la comunidad ya
 * no esta viva) va a la pagina de la comunidad, que ya explica por que y
 * ofrece unirse: eventos_de_comunidad daria cero filas y aqui pareceria que
 * no hay eventos.
 */
export default async function EventosPage({ params }: Props) {
  const { id } = await params;
  const rutaComunidad = `/comunidades/${encodeURIComponent(id)}`;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(loginPara(`${rutaComunidad}/eventos`));

  if (!UUID_RE.test(id)) return <ComunidadNoDisponible />;

  const [detalleR, eventosR] = await Promise.all([
    supabase.rpc("detalle_comunidad", { p_community_id: id }),
    leerEventosConFoto(supabase, id, false),
  ]);

  if (detalleR.error) {
    Sentry.captureException(detalleR.error, { tags: { action: "detalle_comunidad@eventos" } });
    return <ComunidadNoDisponible titulo={traducirErrorComunidad(detalleR.error)} />;
  }
  const detalle = detalleR.data?.[0];
  if (!detalle) return <ComunidadNoDisponible />;
  if (detalle.disponible !== true || (detalle.es_privada === true && detalle.soy_miembro !== true)) {
    redirect(rutaComunidad);
  }

  let error: string | null = null;
  if ("error" in eventosR) {
    if (!eventosR.error.code || !ESPERADOS.has(eventosR.error.code)) {
      Sentry.captureException(eventosR.error, { tags: { action: "eventos_de_comunidad" } });
    }
    error = traducirErrorComunidad(eventosR.error);
  }
  const eventos = "data" in eventosR ? eventosR.data : [];

  return (
    <div className="mx-auto w-full max-w-lg pb-28">
      <div className="flex items-center gap-3 px-4 pt-3 pb-2">
        <BotonRegresar href={rutaComunidad} aria-label="Volver a la comunidad" />
        <div className="min-w-0">
          <h1 className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--brand-hi)]">Eventos</h1>
          <Link
            href={rutaComunidad}
            className="flex items-center gap-1 truncate font-heading text-[15px] font-bold text-[color:var(--fg)] hover:underline"
          >
            {detalle.es_privada && <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            <span className="truncate">{detalle.nombre}</span>
          </Link>
        </div>
      </div>

      <section aria-labelledby="eventos-proximos" className="mt-2 px-4">
        <h2 id="eventos-proximos" className="mb-2 font-heading text-[15px] font-bold text-[color:var(--fg)]">
          Próximos
        </h2>
        {error ? (
          <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">{error}</p>
        ) : eventos.length === 0 ? (
          <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">No hay eventos próximos.</p>
        ) : (
          <ul className="space-y-3">
            {eventos.map((evento) => (
              <li key={evento.id}>
                <EventoTarjeta evento={evento} communityId={id} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <EventosPasados communityId={id} />
    </div>
  );
}
