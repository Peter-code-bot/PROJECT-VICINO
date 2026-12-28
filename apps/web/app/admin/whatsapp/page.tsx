import { notFound } from "next/navigation";
import { cleanDisplayName, formatDate, publicProfileName } from "@vicino/shared";

import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { comoLasOtras, conexionDe, esDelEquipo } from "@/lib/redes/conexiones";
import { vistaDeConexion } from "@/lib/redes/estados-de-conexion";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import { eliminarCanalWhatsApp } from "./actions";
import { COLOR_DE_TONO } from "./color-de-tono";
import { AccionesCanal, ConectarCanalForm } from "./conectar-form";
import { PestanasDeRedes } from "./pestanas-de-redes";

export const metadata = { title: "WhatsApp" };

export default async function AdminWhatsAppPage() {
  if (!BANDEJA_WHATSAPP_ACTIVA) notFound();
  const { supabase } = await requireAdminPage();

  // La RLS deja al admin ver los canales (no las conversaciones ni los mensajes). Con «*»:
  // `origen` y `conexion` llegan con la migracion 20261228000000.
  const { data: canales, error } = await supabase
    .from("canales_whatsapp")
    .select("*, negocio:profiles!canales_whatsapp_negocio_id_fkey(nombre, nombre_negocio, username, es_vendedor, seller_type)")
    .order("created_at", { ascending: false });

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <PestanasDeRedes activa="/admin/whatsapp" />
      <h1 className="text-xl font-bold">WhatsApp</h1>
      <p className="text-sm text-[color:var(--fg-muted)]">
        Qué número de WhatsApp Business (Cloud API) está conectado a qué negocio. Los mensajes solo los
        ve el negocio dueño del número; aquí no se leen. Pausar impide responder (lo que llegue se sigue
        guardando); desconectar borra el número con sus conversaciones. El que conectó su tienda solo lo
        desconecta ella. Si ya lo desconectó y quiere conectar otro, lo quita ella con «Quitar y borrar», en
        «Mis redes». Si no le sale ese botón, como cuando está en pausa, quítalo de aquí cuando te lo pida:
        también se borran sus conversaciones.
      </p>

      <ConectarCanalForm />

      {error ? <p className="text-sm text-[color:var(--danger)]">No se pudieron cargar los números.</p> : null}

      <div className="space-y-2">
        {canales?.map((c) => {
          const negocio = Array.isArray(c.negocio) ? c.negocio[0] : c.negocio;
          const conexion = conexionDe(comoLasOtras(c));
          const { etiqueta, tono } = vistaDeConexion(conexion.red, conexion.estado);
          const delEquipo = esDelEquipo(c);
          const yaDesconectado = conexion.estado === "desconectado";
          return (
            <div key={c.id} className="flex w-full flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="truncate text-sm font-medium">{cleanDisplayName(publicProfileName(negocio, "Negocio"))}</span>
                  {negocio?.username ? <span className="text-xs text-[color:var(--fg-dim)]">@{negocio.username}</span> : null}
                  <span className={`rounded-full px-2 py-0.5 text-xs ${COLOR_DE_TONO[tono]}`}>{etiqueta}</span>
                </div>
                {/* La fecha es de cuando llego el numero: si primero lo conecto el equipo y despues su tienda, no cambia. */}
                <p className="text-xs text-[color:var(--fg-muted)]">
                  {c.numero_mostrado ? `${c.numero_mostrado} · ` : ""}Phone number ID {c.phone_number_id} · WABA {c.waba_id} · lo conectó{" "}
                  {delEquipo ? "el equipo" : "su tienda"} · en VICINO desde el {formatDate(c.created_at)}
                  {yaDesconectado && c.estado === "pausado" ? " · sigue en pausa: si lo quitas de aquí, la pausa se pierde" : ""}
                </p>
              </div>
              <AccionesCanal
                canalId={c.id}
                activo={c.estado === "activo"}
                etiqueta={c.numero_mostrado ?? `el número ${c.phone_number_id}`}
                yaDesconectado={yaDesconectado}
                eliminar={delEquipo || yaDesconectado ? eliminarCanalWhatsApp : null}
              />
            </div>
          );
        })}
        {canales && canales.length === 0 ? (
          <p className="text-sm text-[color:var(--fg-muted)]">Todavía no hay números conectados.</p>
        ) : null}
      </div>
    </div>
  );
}
