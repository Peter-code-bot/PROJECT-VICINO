import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { formatDate, REPORT_REASON_LABELS } from "@vicino/shared";
import { AvisoSegundoFactor } from "@/components/admin/aviso-segundo-factor";
import {
  leerOcultos, ULTIMOS_REPORTES, type LecturaDeOcultos, type Oculto, type TipoQueSeOculta,
} from "@/lib/admin/contenido-oculto";
import { faltaSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import { AVISO_DE_CONSERVADA } from "@/lib/admin/publicaciones-conservadas";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { RestaurarOculto } from "./restaurar-oculto";

export const metadata: Metadata = { title: "Admin — Contenido oculto" };

/** Una sección por tipo, en este orden. Un tipo nuevo sin la suya no compila. */
const SECCIONES: Record<TipoQueSeOculta, string> = {
  listing: "Productos",
  user: "Cuentas suspendidas",
  message: "Mensajes",
  review: "Reseñas",
  community_post: "Publicaciones de comunidad",
  community_event: "Eventos",
  community: "Comunidades",
};

/**
 * Las cuentas las restaura un admin. Y un moderador solo puede leer un mensaje
 * mientras su reporte sigue abierto (block_aware_messages_select).
 */
const SOLO_ADMIN: ReadonlySet<TipoQueSeOculta> = new Set(["user", "message"]);

/** Lo que se ocultó y ya no sale en ninguna cola, porque sus reportes están cerrados. */
export default async function HiddenContentPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  const tipos = (Object.keys(SECCIONES) as TipoQueSeOculta[]).filter((tipo) => isAdmin || !SOLO_ADMIN.has(tipo));
  const lecturas = await Promise.all(
    tipos.map(async (tipo) => ({ tipo, lectura: await leerOcultos(tipo, supabase, isAdmin) })),
  );
  const conAlgo = lecturas.filter(
    ({ lectura }) => lectura.fallo || lectura.alTope || lectura.ocultos.length > 0 || lectura.reservados > 0,
  );
  // De lo que se restaura aquí, solo una cuenta pide el segundo factor.
  const hayCuentas = lecturas.some(
    ({ tipo, lectura }) => tipo === "user" && !lectura.fallo && lectura.ocultos.length > 0,
  );
  const faltaFactor = hayCuentas && (await faltaSegundoFactor(supabase));

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Contenido oculto</h1>
      <p className="text-xs text-muted-foreground">
        Lo que se ocultó por un reporte y ya no tiene ninguno abierto. &ldquo;Restaurar&rdquo; deshace ese
        ocultamiento; sus reportes siguen cerrados.
        {!isAdmin && " Los mensajes y las cuentas suspendidas solo los ve un admin."}
      </p>

      {conAlgo.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">No hay nada oculto por restaurar</p>
        </div>
      ) : (
        conAlgo.map(({ tipo, lectura }) => (
          <section key={tipo} className="space-y-3">
            <h2 className="text-sm font-semibold">{SECCIONES[tipo]}</h2>
            {tipo === "user" && faltaFactor && (
              <AvisoSegundoFactor volver="contenido-oculto">
                Para restaurar una cuenta, verifica antes tu sesión con tu segundo factor.
              </AvisoSegundoFactor>
            )}
            <Lista tipo={tipo} lectura={lectura} />
          </section>
        ))
      )}
    </div>
  );
}

function Lista({ tipo, lectura }: { tipo: TipoQueSeOculta; lectura: LecturaDeOcultos }) {
  if (lectura.fallo) {
    return (
      <p role="alert" className="text-sm">
        ⚠️ No se pudo leer esta lista. Recarga la página en un momento.
      </p>
    );
  }
  return (
    <>
      {lectura.ocultos.map((oculto) => (
        <div key={oculto.id} className="rounded-lg border p-4 space-y-2 w-full">
          <Ficha oculto={oculto} />
          {oculto.conservada ? (
            <p className="text-xs font-medium text-danger">{AVISO_DE_CONSERVADA}</p>
          ) : (
            <RestaurarOculto tipo={tipo} id={oculto.id} />
          )}
        </div>
      ))}
      {lectura.reservados > 0 && (
        <p className="text-xs text-muted-foreground">
          Hay {lectura.reservados} que, por seguridad infantil, solo ve y decide un admin.
        </p>
      )}
      {lectura.alTope && (
        <p className="text-xs text-muted-foreground">
          Aquí solo sale lo de los últimos {ULTIMOS_REPORTES} reportes cerrados.
        </p>
      )}
    </>
  );
}

function Ficha({ oculto }: { oculto: Oculto }) {
  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <span className="text-xs text-muted-foreground flex-1 min-w-0 break-words">
          {oculto.cerradoAt ? `Reporte cerrado el ${formatDate(oculto.cerradoAt)}` : "Reporte cerrado"}
        </span>
        <span className="flex flex-wrap justify-end gap-1">
          {oculto.motivos.map((motivo) => (
            <span
              key={motivo}
              className="text-xs px-2 py-0.5 rounded-full font-medium bg-warning/10 text-foreground text-center"
            >
              {REPORT_REASON_LABELS[motivo] ?? motivo}
            </span>
          ))}
        </span>
      </div>
      <div className="rounded-md bg-muted/40 p-3 space-y-1.5">
        {oculto.titulo && <p className="text-sm font-medium break-words">{oculto.titulo}</p>}
        {oculto.texto && <p className="text-sm whitespace-pre-wrap break-words">{oculto.texto}</p>}
        {oculto.fotos.length > 0 && (
          // Esta lista no se vacia: lo de seguridad infantil no se abre solo en cada visita.
          <details open={!oculto.seguridadInfantil}>
            <summary className="w-fit cursor-pointer text-xs text-muted-foreground">
              {oculto.fotos.length === 1 ? "1 foto" : `${oculto.fotos.length} fotos`}
            </summary>
            <div className="mt-2 flex flex-wrap gap-2">
              {oculto.fotos.map((foto, i) =>
                foto ? (
                  <a key={i} href={foto} target="_blank" rel="noopener noreferrer" className="block">
                    {/* Unas son URL firmadas de un bucket privado: <img> y no next/image. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      loading="lazy"
                      src={foto}
                      alt={`Foto ${i + 1} de ${oculto.fotos.length} de lo que está oculto`}
                      className="h-24 w-24 rounded-md object-cover"
                    />
                  </a>
                ) : (
                  <span
                    key={i}
                    className="flex h-24 w-24 items-center justify-center rounded-md bg-muted text-center text-xs text-muted-foreground"
                  >
                    Foto no disponible
                  </span>
                ),
              )}
            </div>
          </details>
        )}
        {oculto.detalle && <p className="text-xs text-muted-foreground break-words">{oculto.detalle}</p>}
      </div>
    </>
  );
}
