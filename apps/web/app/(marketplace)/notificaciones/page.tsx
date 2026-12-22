import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { NotificationList } from "./notification-list";
import { WeeklyAppointmentsWidget } from "@/components/appointments/weekly-widget";
import { Bell } from "lucide-react";

export const metadata = { title: "Notificaciones" };

// Instancia unica y congelada: la comparten todas las filas cuyo `data` no es
// un diccionario, y nadie debe escribir en ella.
const SIN_DATOS: Record<string, unknown> = Object.freeze({});

export default async function NotificacionesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/notificaciones");

  const [{ data: notifications, error: errorDeLista }, { data: perfil }] = await Promise.all([
    supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .neq("tipo", "message")
      .order("created_at", { ascending: false })
      .limit(50),
    supabase.from("profiles").select("es_vendedor").eq("id", user.id).maybeSingle(),
  ]);

  // Una consulta que falla llega sin filas, igual que una cuenta sin avisos. Sin
  // mirar el error, la pantalla decia «Sin notificaciones» con la red cortada o
  // la base sin contestar: afirmaba algo que no sabia. El motivo va a Sentry; a
  // la pantalla no llega el texto de Postgres, solo el aviso con «Reintentar»
  // que ya usan /buscar y las demas listas.
  if (errorDeLista) {
    Sentry.captureException(errorDeLista, { tags: { surface: "notificaciones" } });
  }
  const falloDeLista = errorDeLista ? catalogFailure(errorDeLista) : null;

  const unreadCount = notifications?.filter((n) => !n.leida).length ?? 0;

  // `data` es una columna jsonb: la base acepta ahi un escalar, un arreglo o
  // NULL, no solo un diccionario. La lista lee claves sueltas (chat_id,
  // appointment_id) para armar el enlace, asi que la forma se comprueba aqui,
  // en la frontera, y lo que no sea diccionario entra como vacio.
  const items = (notifications ?? []).map((n) => ({
    ...n,
    data:
      n.data !== null && typeof n.data === "object" && !Array.isArray(n.data)
        ? n.data
        : SIN_DATOS,
  }));

  return (
    <div className="flex gap-6 max-w-7xl mx-auto px-4 py-6">
      <main className="min-w-0 flex-1">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--brand-hi)]">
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

        {falloDeLista ? (
          <CatalogQueryState failure={falloDeLista} section="tus notificaciones" />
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
