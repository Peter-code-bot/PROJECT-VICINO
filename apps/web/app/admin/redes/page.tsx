import { notFound } from "next/navigation";
import { cleanDisplayName, formatDate, publicProfileName } from "@vicino/shared";

import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { conexionDe, esDelEquipo } from "@/lib/redes/conexiones";
import { vistaDeConexion, type TonoDeEstado } from "@/lib/redes/estados-de-conexion";
import { NOMBRE_DE_RED, redDe } from "@/lib/redes/presentacion";
import { AccionesCanal } from "../whatsapp/conectar-form";
import { PestanasDeRedes } from "../whatsapp/pestanas-de-redes";
import { cambiarEstadoCanalMeta, eliminarCanalMeta } from "./actions";
import { ConectarPaginaForm } from "./conectar-form";
import { QuienPuedeConectar } from "./quien-puede-conectar";
import { tiendasHabilitadas } from "./tiendas-habilitadas";

export const metadata = { title: "Instagram y Messenger" };

const POR_ATENDER = "bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300";
const COLOR_DE_TONO: Record<TonoDeEstado, string> = {
  bien: "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300",
  neutro: "bg-[color:var(--bg-elev-2)] text-[color:var(--fg-muted)]",
  en_curso: POR_ATENDER,
  atencion: POR_ATENDER,
  pausa: POR_ATENDER,
};

export default async function AdminRedesPage() {
  if (!BANDEJA_META_ACTIVA) notFound();
  const { supabase } = await requireAdminPage();

  const [{ data: canales, error }, habilitadas] = await Promise.all([
    // La RLS deja al admin ver las cuentas (no las conversaciones ni los mensajes). Con «*»:
    // `origen` y `conexion` llegan con la migracion 20261228000000.
    supabase
      .from("canales_meta")
      .select("*, negocio:profiles!canales_meta_negocio_id_fkey(nombre, nombre_negocio, username, es_vendedor, seller_type)")
      .order("created_at", { ascending: false }),
    // Sin esta lista, las cuentas se ven igual.
    CONECTAR_REDES_ACTIVO ? tiendasHabilitadas(supabase).catch(() => null) : null,
  ]);

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <PestanasDeRedes activa="/admin/redes" />
      <h1 className="text-xl font-bold">Instagram y Messenger</h1>
      <p className="text-sm text-[color:var(--fg-muted)]">
        Qué página de Facebook y qué Instagram profesional están conectados a qué negocio. Los mensajes solo los
        ve el negocio dueño de la cuenta; aquí no se leen. Pausar impide responder (lo que llegue se sigue
        guardando); desconectar borra la cuenta con sus conversaciones. La que conectó su tienda solo la
        desconecta ella.
      </p>

      <ConectarPaginaForm />

      {CONECTAR_REDES_ACTIVO ? <QuienPuedeConectar tiendas={habilitadas} /> : null}

      {error ? <p className="text-sm text-[color:var(--danger)]">No se pudieron cargar las cuentas.</p> : null}

      <div className="space-y-2">
        {canales?.map((c) => {
          const negocio = Array.isArray(c.negocio) ? c.negocio[0] : c.negocio;
          const red = NOMBRE_DE_RED[redDe(c.plataforma)];
          const conexion = conexionDe(c);
          const { etiqueta, tono } = vistaDeConexion(conexion.red, conexion.estado);
          const delEquipo = esDelEquipo(c);
          // Un Instagram que se conecto sin pagina lleva ahi su propio identificador.
          const donde = c.plataforma === "instagram" && c.pagina_id === c.cuenta_id ? "cuenta" : "página";
          return (
            <div key={c.id} className="flex w-full flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate text-sm font-medium">{cleanDisplayName(publicProfileName(negocio, "Negocio"))}</span>
                  {negocio?.username ? <span className="text-xs text-[color:var(--fg-dim)]">@{negocio.username}</span> : null}
                  <span className={`rounded-full px-2 py-0.5 text-xs ${COLOR_DE_TONO[tono]}`}>{etiqueta}</span>
                </div>
                <p className="text-xs text-[color:var(--fg-muted)]">
                  {red}
                  {c.nombre_mostrado ? ` · ${c.nombre_mostrado}` : ""} · {donde} {c.pagina_id} · la conectó{" "}
                  {delEquipo ? "el equipo" : "su tienda"} el {formatDate(c.conectada_at ?? c.created_at)}
                </p>
              </div>
              {/* A la que su tienda ya solto no le llega nada: no hay que pausar. */}
              {conexion.estado === "desconectado" ? null : (
                <AccionesCanal
                  canalId={c.id}
                  activo={c.estado === "activo"}
                  etiqueta={c.nombre_mostrado ?? `la cuenta de ${red}`}
                  que="la cuenta"
                  cambiarEstado={cambiarEstadoCanalMeta}
                  eliminar={delEquipo ? eliminarCanalMeta : null}
                />
              )}
            </div>
          );
        })}
        {canales && canales.length === 0 ? (
          <p className="text-sm text-[color:var(--fg-muted)]">Todavía no hay cuentas conectadas.</p>
        ) : null}
      </div>
    </div>
  );
}
