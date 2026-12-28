import { redirect } from "next/navigation";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import {
  CANALES_ENLACE_NEGOCIO,
  ETIQUETAS_CANAL_ENLACE_NEGOCIO,
  listarEnlacesNegocio,
  type CanalEnlaceNegocio,
} from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import dynamic from "next/dynamic";
import { SkeletonPanel } from "@/components/shared/loading-skeletons";
import { loadBehaviorReport } from "@/lib/metricas/read-report.server";
import { metricsPeriod, reporteTraeVentas } from "@/lib/metricas/read-report";
import { diaEnCdmx } from "@/lib/actividad/marcar-visto";
import { BehaviorPanel } from "@/components/metricas/behavior-panel";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { clicsDesde, ventasDesde, visitasPorCanalDesde } from "./lecturas";
import { MejorasDeMisPublicaciones } from "./mejoras";
import { VisitasPorCanalDeMisEnlaces } from "./visitas-por-canal";

/**
 * recharts pesa 379.377 B sin comprimir (112.827 B gzip) y es el 43 % de los
 * bytes de esta ruta. Con el import estatico viajaba en el chunk de la pagina,
 * asi que el vendedor no veia NADA —ni los numeros, que ya vienen resueltos del
 * servidor— hasta que terminaba de bajarse la libreria de graficas.
 *
 * Cargandolo asi, las cifras y las tablas se pintan de inmediato y la grafica
 * aterriza despues, sobre su esqueleto. Es el unico sitio del repo que importa
 * recharts, comprobado con grep, asi que el chunk sale limpio.
 */
const AnalyticsCharts = dynamic(
  () => import("./analytics-charts").then((m) => m.AnalyticsCharts),
  { loading: () => <SkeletonPanel etiqueta="Cargando las graficas" /> },
);

export const metadata = { title: "Estadísticas" };

const DIA_MS = 24 * 60 * 60 * 1000;

/** Un fallo no se pinta como cero: cero es un dato y esto no lo es. La pantalla lo dice y aqui queda el aviso. */
function reportar(error: Error | null, query: string): void {
  if (!error) return;
  Sentry.captureException(error, {
    tags: { surface: "seller-analytics", query },
    contexts: { supabase: { code: "code" in error ? error.code : undefined } },
  });
}

const RECARGA = "Recarga la página en un momento";

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ periodo?: string }> }) {
  const days = metricsPeriod((await searchParams).periodo);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const behavior = await loadBehaviorReport("vendedor", days);
  const conGraficas = !reporteTraeVentas(behavior);

  // Hoy y los 29 dias anteriores, completos y en dias de Puebla (UTC-6 todo el año).
  const ahora = new Date();
  const primerDia = diaEnCdmx(new Date(ahora.getTime() - 29 * DIA_MS));
  const desde = `${primerDia}T00:00:00-06:00`;

  const { data: recentSales, error: errorVentas } = !conGraficas ? { data: null, error: null } : await ventasDesde(supabase, user.id, desde);
  reportar(errorVentas, "sale_confirmations");

  // Aggregate by day
  // Con alguna venta, los dias sin ventas van en cero: si faltan, la linea los salta.
  const salesByDay: Record<string, number> = recentSales?.length
    ? Object.fromEntries(
        Array.from({ length: 30 }, (_, i) => [diaEnCdmx(new Date(ahora.getTime() - (29 - i) * DIA_MS)), 0]),
      )
    : {};
  // Por id y no por titulo: dos publicaciones pueden llamarse igual.
  const productSales = new Map<string, { id: string; name: string; ventas: number }>();

  recentSales?.forEach((s) => {
    if (s.completed_at) {
      const day = diaEnCdmx(new Date(s.completed_at));
      salesByDay[day] = (salesByDay[day] ?? 0) + 1;
    }
    const product = Array.isArray(s.products_services)
      ? s.products_services[0]
      : s.products_services;
    productSales.set(s.product_id, {
      id: s.product_id,
      name: product?.titulo ?? "Producto",
      ventas: (productSales.get(s.product_id)?.ventas ?? 0) + 1,
    });
  });

  const dailyData = Object.entries(salesByDay).map(([date, count]) => ({
    date,
    ventas: count,
  }));

  const topProducts = [...productSales.values()]
    .sort((a, b) => b.ventas - a.ventas)
    .slice(0, 5);

  // Clics a los enlaces externos del negocio, por canal y de los mismos 30 dias
  // que las ventas. Un clic es una apertura del enlace y nada mas: no sabemos si
  // hubo mensaje ni venta, y la pantalla lo dice en voz alta.
  const [
    { data: clicsPorCanal, error: errorClics },
    { data: enlacesPropios, error: errorEnlaces },
    { data: visitas, error: errorVisitas },
    { data: publicaciones, error: errorPublicaciones },
  ] = await Promise.all([
    clicsDesde(supabase, user.id, desde),
    supabase
      .from("profiles")
      .select(
        "instagram_usuario, whatsapp_numero, google_maps_url, google_resenas_url, facebook_ruta, facebook_messenger, tiktok_usuario, youtube_ruta, x_usuario, linkedin_ruta, threads_usuario, pinterest_usuario, telegram_usuario",
      )
      .eq("id", user.id)
      .maybeSingle(),
    visitasPorCanalDesde(supabase, primerDia),
    supabase
      .from("products_services")
      .select("id, titulo, tipo, descripcion, precio, imagen_principal, galeria_imagenes, updated_at")
      .eq("creador_id", user.id)
      .eq("estatus", "disponible")
      .order("created_at", { ascending: false }),
  ]);
  reportar(errorClics, "clics_enlaces_negocio");
  reportar(errorEnlaces, "profiles");
  reportar(errorVisitas, "mis_visitas_por_canal");
  reportar(errorPublicaciones, "products_services");
  // Con trece canales, solo los que importan: los que el negocio tiene puestos
  // hoy y los que recibieron clics en estos 30 dias (aunque ya los haya quitado).
  const configurados = new Set<CanalEnlaceNegocio>(
    listarEnlacesNegocio(enlacesPropios, { incluirResenas: true }).map((enlace) => enlace.canal),
  );
  const canalesAMostrar = CANALES_ENLACE_NEGOCIO.filter(
    (canal) => configurados.has(canal) || (clicsPorCanal.get(canal) ?? 0) > 0,
  );

  return (
    <div className="space-y-6 min-w-0">
      <h1 className="text-xl font-bold truncate">Estadísticas</h1>
      <BehaviorPanel result={behavior} scope="vendedor" days={days} />
      <MejorasDeMisPublicaciones publicaciones={publicaciones} ahora={ahora} recarga={RECARGA} />
      {errorVentas ? (
        <p className="text-xs text-destructive" role="status">
          No pudimos cargar tus ventas ahora. {RECARGA}.
        </p>
      ) : null}
      {conGraficas && !errorVentas ? <div className="w-full min-w-0">
        <AnalyticsCharts dailyData={dailyData} topProducts={topProducts} />
      </div> : null}
      <VisitasPorCanalDeMisEnlaces visitas={visitas} recarga={RECARGA} />
      <section className="space-y-3">
        <h2 className="text-sm font-medium">Clics a tus enlaces (últimos 30 días)</h2>
        {canalesAMostrar.length === 0 && !errorEnlaces ? (
          <p className="text-sm text-muted-foreground">Todavía no tienes enlaces de contacto ni redes en tu perfil.</p>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {canalesAMostrar.map((canal) => (
            <div key={canal} className="rounded-2xl bg-card p-4 shadow-sm">
              <p className="text-2xl font-heading font-bold leading-none">
                {errorClics ? <span aria-label="No disponible">—</span> : (clicsPorCanal.get(canal) ?? 0)}
              </p>
              <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-[0.5px] text-muted-foreground">
                {ETIQUETAS_CANAL_ENLACE_NEGOCIO[canal]}
              </p>
            </div>
          ))}
        </div>
        {errorEnlaces ? (
          <p className="text-xs text-destructive" role="status">
            No pudimos cargar tus enlaces ahora. {RECARGA}.
          </p>
        ) : null}
        {errorClics ? (
          <p className="text-xs text-destructive" role="status">
            No pudimos cargar los clics ahora. {RECARGA}.
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Un clic solo dice que alguien abrió el enlace desde tu perfil: no es un mensaje ni una venta.
          Es un conteo orientativo, con topes contra abusos. Tus enlaces se configuran en{" "}
          <Link href="/perfil/editar" className="underline underline-offset-4">Editar perfil</Link>.
        </p>
      </section>
      {/* Uno solo, aunque fallen varias lecturas: recargar las pide todas. */}
      {errorVentas || errorEnlaces || errorClics || errorVisitas || errorPublicaciones ? <BotonActualizar mensaje={RECARGA} /> : null}
    </div>
  );
}

