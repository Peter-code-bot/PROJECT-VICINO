import Link from "next/link";
import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import type { PostgrestError } from "@supabase/supabase-js";
import { Lock } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { ComunidadNoDisponible } from "@/components/comunidades/no-disponible";
import { DirectorioComercios } from "@/components/comunidades/directorio/directorio-comercios";
import { InterruptorDirectorio } from "@/components/comunidades/directorio/interruptor-directorio";
import {
  esErrorDePermiso,
  esErrorNoDisponible,
  traducirErrorComunidad,
} from "@/lib/comunidades/errores";
import { textoTotalComercios } from "@/lib/comunidades/directorio";
import { leerEstadoDirectorio, leerPaginaDirectorio } from "@/lib/comunidades/leer-directorio";

interface Props {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Comercios — Comunidades VICINO" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Sentry todo menos 42501 y P0002: dicen que quien mira ya no es miembro o la comunidad cayo. */
function reportar(error: PostgrestError, action: string): void {
  if (!esErrorDePermiso(error) && !esErrorNoDisponible(error)) Sentry.captureException(error, { tags: { action } });
}

/**
 * El directorio de comercios de una comunidad (fase 2): los miembros que
 * aceptaron aparecer, con su tienda y sus ultimas publicaciones, y el
 * interruptor para aparecer o no.
 *
 * Solo para miembros de la comunidad viva (y admins de VICINO): la base lo
 * decide, y aqui un 42501 o un P0002 se pinta como aviso, no como error.
 * Las lecturas del directorio nunca tumban la pagina: si fallan, la cabecera
 * y el regreso siguen, y el bloque dice que no se pudo cargar.
 */
export default async function ComerciosPage({ params }: Props) {
  const { id } = await params;
  const rutaComunidad = `/comunidades/${encodeURIComponent(id)}`;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(loginPara(`${rutaComunidad}/comercios`));

  if (!UUID_RE.test(id)) return <ComunidadNoDisponible />;

  const [detalleR, estadoR, paginaR] = await Promise.all([
    supabase.rpc("detalle_comunidad", { p_community_id: id }),
    leerEstadoDirectorio(supabase, id).catch((error: unknown) => ({ excepcion: error })),
    leerPaginaDirectorio(supabase, id, null).catch((error: unknown) => ({ excepcion: error })),
  ]);

  if (detalleR.error) {
    Sentry.captureException(detalleR.error, { tags: { action: "detalle_comunidad@comercios" } });
    return <ComunidadNoDisponible titulo={traducirErrorComunidad(detalleR.error)} />;
  }
  const detalle = detalleR.data?.[0];
  if (!detalle) return <ComunidadNoDisponible />;

  // La puerta es la de la base (comunidad_exige_directorio): un no miembro o
  // una comunidad caida responden 42501 o P0002 en las dos lecturas.
  let aviso: string | null = null;
  let errorLista: string | null = null;
  if ("excepcion" in estadoR) Sentry.captureException(estadoR.excepcion, { tags: { action: "estado_directorio_comunidad" } });
  else if ("error" in estadoR) {
    reportar(estadoR.error, "estado_directorio_comunidad");
    if (esErrorDePermiso(estadoR.error) || esErrorNoDisponible(estadoR.error)) aviso = traducirErrorComunidad(estadoR.error);
  }
  if ("excepcion" in paginaR) {
    Sentry.captureException(paginaR.excepcion, { tags: { action: "comercios_de_comunidad" } });
    errorLista = "No se pudo cargar el directorio. Intenta de nuevo más tarde.";
  } else if ("error" in paginaR) {
    reportar(paginaR.error, "comercios_de_comunidad");
    if (esErrorDePermiso(paginaR.error) || esErrorNoDisponible(paginaR.error)) aviso ??= traducirErrorComunidad(paginaR.error);
    else errorLista = traducirErrorComunidad(paginaR.error);
  }

  const estado = "data" in estadoR ? estadoR.data : null;
  const pagina = "data" in paginaR ? paginaR.data : null;
  // El interruptor es de quien es miembro activo de la comunidad viva.
  const muestroInterruptor = !aviso && estado !== null && detalle.soy_miembro === true && detalle.disponible === true;

  return (
    <div className="mx-auto w-full max-w-lg pb-28">
      <div className="flex items-center gap-3 px-4 pt-3 pb-2">
        <BotonRegresar href={rutaComunidad} aria-label="Volver a la comunidad" />
        <div className="min-w-0">
          <h1 className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--brand-hi)]">Comercios</h1>
          <Link
            href={rutaComunidad}
            className="flex items-center gap-1 truncate font-heading text-[15px] font-bold text-[color:var(--fg)] hover:underline"
          >
            {detalle.es_privada && <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            <span className="truncate">{detalle.nombre}</span>
          </Link>
        </div>
      </div>

      {aviso ? (
        <div className="mx-4 mt-6 rounded-2xl bg-[color:var(--card-2)] p-4 text-center shadow-[inset_0_0_0_1px_var(--border)]">
          <p className="text-sm text-[color:var(--fg)]">{aviso}</p>
          <Link
            href={rutaComunidad}
            className="mt-3 inline-flex h-11 items-center rounded-full px-4 text-sm font-semibold text-[color:var(--brand-hi)] hover:underline"
          >
            Ir a la comunidad
          </Link>
        </div>
      ) : (
        <>
          {muestroInterruptor && estado && (
            <div className="mt-2 px-4">
              <InterruptorDirectorio
                communityId={id}
                aparezco={estado.aparezco}
                puedoAparecer={estado.puedo_aparecer}
              />
            </div>
          )}

          <section aria-labelledby="comercios-lista" className="mt-5 px-4">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 id="comercios-lista" className="font-heading text-[15px] font-bold text-[color:var(--fg)]">
                Directorio
              </h2>
              {estado && estado.total > 0 && (
                <span className="text-xs text-[color:var(--fg-muted)]">{textoTotalComercios(estado.total)}</span>
              )}
            </div>
            {errorLista || !pagina ? (
              <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">
                {errorLista ?? "No se pudo cargar el directorio. Intenta de nuevo más tarde."}
              </p>
            ) : (
              <DirectorioComercios
                // Al encender o apagar el interruptor la pagina se vuelve a pedir:
                // la key nueva reinicia la lista con la primera pagina fresca.
                key={`${estado?.aparezco ?? "x"}-${estado?.total ?? "x"}`}
                communityId={id}
                iniciales={pagina.comercios}
                cursorInicial={pagina.cursor}
                mensajeVacio={
                  estado?.puedo_aparecer && !estado.aparezco
                    ? "Sé el primero: activa «Aparecer en el directorio» y tu tienda se verá aquí."
                    : "Cuando los comercios de la comunidad acepten aparecer, sus tiendas se verán aquí."
                }
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}
