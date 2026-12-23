import { notFound } from "next/navigation";
import { cleanDisplayName, formatDate, publicProfileName } from "@vicino/shared";

import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { NOMBRE_DE_RED, redDe } from "@/lib/redes/presentacion";
import { AccionesCanal } from "../whatsapp/conectar-form";
import { PestanasDeRedes } from "../whatsapp/pestanas-de-redes";
import { cambiarEstadoCanalMeta, eliminarCanalMeta } from "./actions";
import { ConectarPaginaForm } from "./conectar-form";

export const metadata = { title: "Instagram y Messenger" };

export default async function AdminRedesPage() {
  if (!BANDEJA_META_ACTIVA) notFound();
  const { supabase } = await requireAdminPage();

  // La RLS deja al admin ver las cuentas (no las conversaciones ni los mensajes).
  const { data: canales, error } = await supabase
    .from("canales_meta")
    .select(
      "id, plataforma, pagina_id, nombre_mostrado, estado, created_at, negocio:profiles!canales_meta_negocio_id_fkey(nombre, nombre_negocio, username, es_vendedor, seller_type)",
    )
    .order("created_at", { ascending: false });

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <PestanasDeRedes activa="/admin/redes" />
      <h1 className="text-xl font-bold">Instagram y Messenger</h1>
      <p className="text-sm text-[color:var(--fg-muted)]">
        Qué página de Facebook y qué Instagram profesional están conectados a qué negocio. Los mensajes solo los
        ve el negocio dueño de la cuenta; aquí no se leen. Pausar impide responder (lo que llegue se sigue
        guardando); desconectar borra la cuenta con sus conversaciones.
      </p>

      <ConectarPaginaForm />

      {error ? <p className="text-sm text-[color:var(--danger)]">No se pudieron cargar las cuentas.</p> : null}

      <div className="space-y-2">
        {canales?.map((c) => {
          const negocio = Array.isArray(c.negocio) ? c.negocio[0] : c.negocio;
          const red = NOMBRE_DE_RED[redDe(c.plataforma)];
          return (
            <div key={c.id} className="flex w-full flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium">{cleanDisplayName(publicProfileName(negocio, "Negocio"))}</span>
                  {negocio?.username ? <span className="text-xs text-[color:var(--fg-dim)]">@{negocio.username}</span> : null}
                  <span
                    className={
                      c.estado === "activo"
                        ? "text-xs bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-full"
                        : "text-xs bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full"
                    }
                  >
                    {c.estado}
                  </span>
                </div>
                <p className="text-xs text-[color:var(--fg-muted)]">
                  {red}
                  {c.nombre_mostrado ? ` · ${c.nombre_mostrado}` : ""} · página {c.pagina_id} · conectada el {formatDate(c.created_at)}
                </p>
              </div>
              <AccionesCanal
                canalId={c.id}
                activo={c.estado === "activo"}
                etiqueta={c.nombre_mostrado ?? `la cuenta de ${red}`}
                que="la cuenta"
                cambiarEstado={cambiarEstadoCanalMeta}
                eliminar={eliminarCanalMeta}
              />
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
