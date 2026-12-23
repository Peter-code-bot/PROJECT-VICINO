import { redirect } from "next/navigation";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { mensajeDelAviso } from "@/lib/notificaciones/mensaje";
import { NotificationList } from "./notification-list";
import { WeeklyAppointmentsWidget } from "@/components/appointments/weekly-widget";
import { Bell } from "lucide-react";

export const metadata = { title: "Notificaciones" };

// Instancia unica y congelada: la comparten todas las filas cuyo `data` no es
// un diccionario, y nadie debe escribir en ella.
const SIN_DATOS: Record<string, unknown> = Object.freeze({});

/** Cuantos avisos trae cada lectura. La lista no tiene pagina siguiente. */
const TOPE_DE_LISTA = 50;

const anotarFallo = (error: { code?: string }, lectura: "lista" | "rezagados") =>
  Sentry.captureException(error, {
    tags: { action: "notificaciones_cargar", lectura },
    contexts: { supabase: { code: error.code } },
  });

export default async function NotificacionesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/notificaciones");

  const [{ data: notifications, error: errorDeLista }, { data: perfil }, { count: sinLeerEnTotal }] = await Promise.all([
    supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .neq("tipo", "message")
      .order("created_at", { ascending: false })
      .limit(TOPE_DE_LISTA),
    supabase.from("profiles").select("es_vendedor").eq("id", user.id).maybeSingle(),
    // El mismo recuento que el globo de la campana (layout.tsx): la cabecera de
    // esta pagina contaba solo dentro de los 50 que trae la lista.
    supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .eq("leida", false)
      .neq("tipo", "message"),
  ]);

  // Una consulta que falla llega sin filas, igual que una cuenta sin avisos. Sin
  // mirar el error, la pantalla decia «Sin notificaciones» con la red cortada o
  // la base sin contestar: afirmaba algo que no sabia. El fallo va a Sentry; a
  // la pantalla no llega el texto de Postgres.
  const falloLaLista = errorDeLista !== null || notifications === null;
  if (errorDeLista) anotarFallo(errorDeLista, "lista");

  // LO QUE FALTA POR LEER Y QUEDO DETRAS DE LOS 50 MAS NUEVOS.
  //
  // Sin pagina siguiente, un aviso sin leer mas viejo que esos 50 contaba en el
  // globo y no salia en ningun lado: ni se podia abrir ni marcar, y «Marcar todo
  // como leido» solo aparece cuando la lista trae alguno sin leer. Se anaden al
  // final, que es su sitio por fecha. `lte` y no `lt`: dos avisos pueden compartir
  // la hora del ultimo de la lista, y el que ya esta a la vista se descarta por id.
  // Sin recuento no se sabe si falta alguno, y con la lista llena se pregunta.
  const recientes = notifications ?? [];
  const ultimo = recientes.at(-1);
  let rezagados: typeof recientes = [];
  if (
    !falloLaLista &&
    recientes.length >= TOPE_DE_LISTA &&
    ultimo?.created_at &&
    (sinLeerEnTotal ?? Infinity) > recientes.filter((n) => !n.leida).length
  ) {
    const { data: masViejos, error: errorDeViejos } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .neq("tipo", "message")
      .eq("leida", false)
      .lte("created_at", ultimo.created_at)
      .order("created_at", { ascending: false })
      .limit(TOPE_DE_LISTA);
    // Si esta lectura falla, la lista de los 50 sale igual: es lo que habia.
    if (errorDeViejos) anotarFallo(errorDeViejos, "rezagados");
    const aLaVista = new Set(recientes.map((n) => n.id));
    rezagados = (masViejos ?? []).filter((n) => !aLaVista.has(n.id));
  }
  const todas = [...recientes, ...rezagados];

  // El recuento de la base, y nunca menos de lo que hay a la vista: puede faltar,
  // y no es del mismo instante que la lista.
  const unreadCount = Math.max(sinLeerEnTotal ?? 0, todas.filter((n) => !n.leida).length);

  // `data` es una columna jsonb: la base acepta ahi un escalar, un arreglo o
  // NULL, no solo un diccionario. La lista lee claves sueltas (chat_id,
  // appointment_id) para armar el enlace, asi que la forma se comprueba aqui,
  // en la frontera, y lo que no sea diccionario entra como vacio.
  const items = todas.map((n) => {
    const data =
      n.data !== null && typeof n.data === "object" && !Array.isArray(n.data)
        ? n.data
        : SIN_DATOS;
    return { ...n, data, mensaje: mensajeDelAviso(n, data) };
  });

  return (
    <div className="flex gap-6 max-w-7xl mx-auto px-4 py-6">
      <main className="min-w-0 flex-1">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-brand-texto">
              Actividad
            </div>
            <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">
              Notificaciones
            </h1>
          </div>
          {unreadCount > 0 && (
            <span className="inline-flex items-center rounded-full bg-[color:var(--fg)] px-3 py-1 text-xs font-semibold text-[color:var(--bg)] shadow-sm">
              {unreadCount} sin leer
            </span>
          )}
        </div>

        {falloLaLista ? (
          <div className="py-20 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl product-card-custom">
              <Bell className="h-7 w-7 text-[color:var(--fg)]" />
            </div>
            <h2 className="mb-2 font-heading text-lg font-bold text-[color:var(--fg)]">
              No pudimos cargar tus notificaciones
            </h2>
            <p className="mb-6 text-sm text-[color:var(--fg-muted)]">
              Fue un problema nuestro, no tuyo. Tus avisos siguen guardados;
              vuelve a intentarlo en un momento.
            </p>
            {/* prefetch={false}: reintenta una consulta que acaba de fallar, y
                precargarla solo guardaria el fallo en la cache del router. */}
            <Link
              href="/notificaciones"
              prefetch={false}
              className="inline-flex min-h-12 items-center rounded-2xl bg-[color:var(--brand)] px-6 font-semibold text-white"
            >
              Reintentar
            </Link>
          </div>
        ) : items.length > 0 ? (
          <NotificationList notifications={items} esVendedor={perfil?.es_vendedor === true} />
        ) : (
          <div className="py-20 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl product-card-custom">
              <Bell className="h-7 w-7 text-[color:var(--fg)]" />
            </div>
            <h2 className="mb-2 font-heading text-lg font-bold text-[color:var(--fg)]">
              Sin notificaciones
            </h2>
            <p className="text-sm text-[color:var(--fg-muted)]">
              Cuando tengas actividad, las notificaciones aparecerán aquí
            </p>
          </div>
        )}
      </main>

      <WeeklyAppointmentsWidget />
    </div>
  );
}
