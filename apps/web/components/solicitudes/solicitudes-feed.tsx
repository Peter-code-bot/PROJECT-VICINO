"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSessionUI } from "@/components/layout/session-data-provider";
import { ActivateLocationCard } from "@/components/rankings/activate-location-card";
import { useRequestReturnScroll } from "@/hooks/use-request-return-scroll";
import { leerVista, readRequestCollection, requestCollectionURL, vistaURL, type VistaDeSolicitudes } from "@/lib/solicitudes/request-navigation";
import { createClient } from "@/lib/supabase/client";
import { RequestCard, type RequestCardData } from "./request-card";
import { RequestCarousel } from "./request-rows";
import { CreateRequestDrawer, type BorradorDeSolicitud } from "./create-request-drawer";
import { MisSolicitudes } from "./mis-solicitudes";
import { SelectorDeSolicitudes } from "./selector-de-solicitudes";
import { FiltroCategoriasDrawer } from "@/components/shared/filtro-categorias-drawer";
import { useOportunidades } from "@/hooks/use-oportunidades";
import { OPORTUNIDADES_MAX } from "@/lib/solicitudes/oportunidades";
import { useRefreshSignal, useRequestPage, type RequestZone } from "@/hooks/use-request-page";
import { cortarTexto } from "@/lib/cortar-texto";
import { CATEGORIES, TITULO_DE_SOLICITUD_MAXIMO } from "@vicino/shared";
import { Plus, Inbox, ArrowLeft } from "lucide-react";
import { Button } from "glisse";

type Category = { slug: string; nombre: string };
interface SolicitudesFeedProps { userLat: number | null; userLng: number | null; radiusMeters: number; userId: string | null; esVendedor?: boolean }

function Retry({ onRetry }: { onRetry: () => void }) {
  return <div role="alert" className="py-6 text-sm text-fg"><p>No pudimos cargar las solicitudes.</p><button type="button" className="mt-2 min-h-11 underline underline-offset-4" onClick={onRetry}>Reintentar</button></div>;
}
/** `alto`: el de las tarjetas que vienen, para que al llegar no muevan nada. */
function Skeleton({ alto = "h-[calc(9.65rem+var(--tarjeta-en-fila))]" }: { alto?: string }) {
  return <div className="flex gap-3 overflow-hidden" aria-label="Cargando solicitudes" aria-busy="true">{[1,2,3].map(i => <div key={i} className={`${alto} w-(--tarjeta-en-fila) shrink-0 animate-pulse rounded-2xl bg-bg-elev-2`} />)}</div>;
}
function CategoryRowContent({ zone, category, onNavigate }: { zone: RequestZone; category: Category | null; onNavigate: () => void }) {
  const page = useRequestPage(zone, category?.slug ?? null);
  if (page.loading) return <Skeleton />;
  if (page.error) return <Retry onRetry={page.retry} />;
  if (!page.requests.length) return <p className="py-4 text-sm text-fg-muted">No hay solicitudes vigentes en esta categoría.</p>;
  return <RequestStrip requests={page.requests} category={category ?? undefined} scope={zone.cacheScope} onNavigate={onNavigate} />;
}
/** `accion`: lo que dice la tarjeta que se puede hacer al abrirla. */
function RequestStrip({ requests, category, scope, onNavigate, accion }: { requests: RequestCardData[]; category?: Category; scope?: string; onNavigate: () => void; accion?: string }) {
  // Embla itself needs IntersectionObserver. Keep horizontal navigation usable
  // with native scrolling on the same browsers that need our proximity fallback.
  if (typeof IntersectionObserver === "undefined") return <div className="-mx-4 overflow-x-auto px-4" data-no-page-swipe>
    <div className="flex gap-3">{requests.map(request => <div key={request.id} className="w-(--tarjeta-en-fila) shrink-0"><RequestCard data={request} category={category} onNavigate={onNavigate} accion={accion} /></div>)}</div>
  </div>;
  return <RequestCarousel requests={requests} category={category} scope={scope} onNavigate={onNavigate} accion={accion} />;
}
function CategoryRow({ zone, category, eager = false, onViewMore, onNavigate }: { zone: RequestZone; category: Category | null; eager?: boolean; onViewMore: () => void; onNavigate: () => void }) {
  // Remember visited rows as well as their pages: a deep return has the same
  // content/height on its first render, before the scroll restoration runs.
  const [active, setActive] = useSessionUI(`request-row:${zone.cacheScope}:${category?.slug ?? "all"}`, eager);
  const activate = useRef(setActive);
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    if (active) return;
    const element = row.current;
    if (!element) return;
    let observer: IntersectionObserver | undefined;
    let frame = 0;
    const near = (margin: number) => {
      const bounds = element.getBoundingClientRect();
      if (bounds.top < window.innerHeight + margin && bounds.bottom > -margin) activate.current(true);
    };
    const visible = () => near(0);
    const start = () => {
      // On opening, fill the actual viewport. Scrolling also prepares one
      // nearby row, without consulting the distant categories.
      window.removeEventListener("scroll", start);
      if (typeof IntersectionObserver !== "undefined") {
        observer = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting)) activate.current(true);
        }, { rootMargin: "160px 0px" });
        observer.observe(element);
      } else {
        window.addEventListener("scroll", schedule, { passive: true });
      }
      near(160);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => near(160)); };
    visible();
    window.addEventListener("scroll", start, { passive: true });
    window.addEventListener("resize", visible);
    window.addEventListener("orientationchange", visible);
    return () => {
      observer?.disconnect(); cancelAnimationFrame(frame);
      window.removeEventListener("scroll", start);
      window.removeEventListener("resize", visible);
      window.removeEventListener("orientationchange", visible);
      window.removeEventListener("scroll", schedule);
    };
  }, [active]);
  return <section ref={row} data-request-row={category?.slug ?? "all"} onFocusCapture={event => { if (!active && event.target.matches(":focus-visible")) activate.current(true); }}>
    <div className="mb-3 flex items-center justify-between gap-3"><h2 className="font-heading text-base font-bold text-fg">{category?.nombre ?? "Recientes"}</h2><button type="button" onClick={onViewMore} className="min-h-10 px-2 text-sm font-medium underline underline-offset-4">Ver más<span className="sr-only"> {category?.nombre ?? "solicitudes recientes"}</span></button></div>
    <div className="min-h-[calc(9.65rem+var(--tarjeta-en-fila))]">{active ? <CategoryRowContent zone={zone} category={category} onNavigate={onNavigate} /> : <Skeleton />}</div>
  </section>;
}
/** Para quien vende: lo que piden en su zona de las categorias que ya vende. A los demas no les sale. */
function Oportunidades({ zone, userId, esVendedor, onNavigate }: { zone: RequestZone; userId: string; esVendedor?: boolean; onNavigate: () => void }) {
  const { requests, error, cargando, reservada, retry } = useOportunidades(zone, userId, esVendedor);
  if (!requests?.length && !error && !reservada) return null;
  return <section data-request-row="oportunidades">
    <div className="mb-3 flex min-h-10 items-center justify-between gap-3">
      <h2 className="font-heading text-base font-bold text-fg">Oportunidades de venta</h2>
      {requests?.length === OPORTUNIDADES_MAX && <p className="text-sm text-fg-muted">Las {OPORTUNIDADES_MAX} más nuevas</p>}
    </div>
    {/* Más alto que las otras filas: estas tarjetas llevan el botón «Ofrecer». Sin nada que enseñar, el lugar se cierra. */}
    <div className={`transition-[min-height] duration-300 motion-reduce:transition-none ${cargando || requests?.length ? "min-h-[calc(12.275rem+var(--tarjeta-en-fila))]" : "min-h-0"}`}>
      {requests?.length ? <RequestStrip requests={requests} scope={`${zone.cacheScope}:oportunidades`} onNavigate={onNavigate} accion="Ofrecer" />
        : cargando ? <Skeleton alto="h-[calc(12.275rem+var(--tarjeta-en-fila))]" />
        : error ? <Retry onRetry={retry} />
        : <p className="py-4 text-sm text-fg-muted">Por ahora nadie cerca de ti pide lo que vendes.</p>}
    </div>
  </section>;
}
function RequestOverview({ zone, userId, esVendedor, onViewMore, fresh }: { zone: RequestZone; userId: string; esVendedor?: boolean; onViewMore: (category: Category | null) => void; fresh: boolean }) {
  const saveY = useRequestReturnScroll(`${zone.cacheScope}:overview`, fresh);
  const [cachedCategories, saveCategories] = useSessionUI<Category[] | null>(`request-catalog:${zone.cacheScope}`, null);
  const saveCatalog = useRef(saveCategories);
  const [categories, setCategories] = useState<Category[]>(cachedCategories ?? []);
  const [state, setState] = useState<"loading" | "ready" | "error">(cachedCategories ? "ready" : "loading");
  const [retry, setRetry] = useState(0);
  const { lat, lng, radius } = zone;
  useRefreshSignal(useCallback(() => setRetry(value => value+1), []));
  useEffect(() => {
    let cancelled = false;
    // Con categorias a la vista, un fallo no las quita.
    const failed = () => { if (!cancelled) setState(current => current === "ready" ? current : "error"); };
    void (async () => {
      try {
        const { data, error } = await createClient().rpc("nearby_request_categories", { user_lat: lat, user_lng: lng, radius_meters: Math.max(1000, Math.min(50000,radius)) });
        if (cancelled) return;
        if (error || !data) { failed(); return; }
        saveCatalog.current(data); setCategories(data); setState("ready");
      } catch { failed(); }
    })();
    return () => { cancelled = true; };
  }, [lat,lng,radius,retry]);
  return <div className="space-y-6">
    <Oportunidades zone={zone} userId={userId} esVendedor={esVendedor} onNavigate={saveY} />
    <CategoryRow zone={zone} category={null} eager onViewMore={() => { saveY(); onViewMore(null); }} onNavigate={saveY} />
    {state === "loading" && <Skeleton />}
    {state === "error" && <Retry onRetry={() => { setState("loading"); setRetry(value => value+1); }} />}
    {state === "ready" && categories.map((category, index) => <CategoryRow key={category.slug} zone={zone} category={category} eager={index === 0} onViewMore={() => { saveY(); onViewMore(category); }} onNavigate={saveY} />)}
  </div>;
}
function RequestCollection({ zone, category, onBack, fresh }: { zone: RequestZone; category: Category | null; onBack: () => void; fresh: boolean }) {
  const page = useRequestPage(zone, category?.slug ?? null);
  const saveY = useRequestReturnScroll(`${zone.cacheScope}:collection:${category?.slug ?? "all"}`, fresh);
  return <section>
    <button type="button" onClick={onBack} className="mb-3 flex min-h-11 items-center gap-2 text-sm"><ArrowLeft className="h-4 w-4" />Volver a las categorías</button>
    <h2 className="mb-4 font-heading text-xl font-bold">{category?.nombre ?? "Solicitudes recientes"}</h2>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{page.requests.map(request => <RequestCard key={request.id} data={request} category={category ?? undefined} onNavigate={saveY} />)}</div>
    {page.loading && <Skeleton />}
    {page.error && <Retry onRetry={page.retry} />}
    {!page.loading && !page.error && !page.requests.length && <div className="py-12 text-center text-sm text-fg-muted"><Inbox className="mx-auto mb-3 h-7 w-7" />No hay solicitudes vigentes cerca de ti.</div>}
    {!page.error && page.hasMore && <button type="button" disabled={page.loading} onClick={page.loadMore} className="mt-4 min-h-11 w-full rounded-xl border border-border px-4 py-2 text-sm disabled:opacity-50">{page.loading ? "Cargando…" : "Cargar más solicitudes"}</button>}
  </section>;
}

export function SolicitudesFeed({ userLat, userLng, radiusMeters, userId, esVendedor }: SolicitudesFeedProps) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const collection = readRequestCollection(new URLSearchParams(search.toString()));
  const [freshCollection, setFreshCollection] = useState(false);
  // Lo recién elegido empieza arriba. Abrir una categoría lo termina: al cerrarla se vuelve a donde se iba.
  const [recienElegida, setRecienElegida] = useState(false);
  const openCollection = (category: Category | null) => { setFreshCollection(true); setRecienElegida(false); router.push(requestCollectionURL(pathname, new URLSearchParams(search.toString()), category?.slug ?? null), { scroll: false }); };
  const closeCollection = () => router.push(requestCollectionURL(pathname, new URLSearchParams(search.toString()), null, true), { scroll: false });
  // Cambia en el acto, sin esperar a que Next se entere de la dirección nueva. Si la dirección cambia por otro lado, manda ella.
  const enLaDireccion = leerVista(new URLSearchParams(search.toString()));
  const [vista, setVista] = useState(enLaDireccion);
  const [leida, setLeida] = useState(enLaDireccion);
  if (leida !== enLaDireccion) {
    setLeida(enLaDireccion);
    // Con «Atrás» no se acaba de elegir nada: se vuelve a donde se iba.
    if (vista !== enLaDireccion) { setVista(enLaDireccion); setRecienElegida(false); }
  }
  const cambiarVista = (siguiente: VistaDeSolicitudes) => {
    setVista(siguiente);
    setRecienElegida(true);
    window.history.replaceState(null, "", vistaURL(pathname, new URLSearchParams(search.toString()), siguiente));
  };
  const mias = vista === "mias";
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Llega del buscador cuando no hubo resultados: abre la hoja con eso ya escrito. Al cerrarla, Next tarda
  // un momento en enterarse de la dirección nueva; `atendido` la quita en el acto.
  const pedido = search.get("pedir");
  const [atendido, setAtendido] = useState<string | null>(null);
  if (pedido === null && atendido !== null) setAtendido(null);
  const porPedir = pedido !== null && pedido !== atendido;
  const titulo = porPedir ? cortarTexto(pedido, TITULO_DE_SOLICITUD_MAXIMO) : "";
  // Un toque fuera cierra la hoja: lo escrito se queda aquí, y solo para quien lo escribió.
  const [borrador, setBorrador] = useState<{ de: string | null; escrito: BorradorDeSolicitud } | null>(null);
  const sirve = borrador?.de === userId && (!titulo || titulo === borrador.escrito.title);
  const cerrarHoja = (escrito: BorradorDeSolicitud | null) => {
    setDrawerOpen(false);
    if (escrito) setBorrador({ de: userId, escrito });
    if (pedido === null) return;
    setAtendido(pedido);
    const resto = new URLSearchParams(search.toString());
    resto.delete("pedir");
    window.history.replaceState(null, "", `${pathname}?${resto}`);
  };
  const [revision, setRevision] = useSessionUI(`request-revision:${userId}`, 0);
  const hasLocation = userLat !== null && userLng !== null;
  const zoneKey = `${userId}:${userLat}:${userLng}:${radiusMeters}:${revision}`;
  return <div className="w-full">
    {userId && <div className="max-w-lg pb-4"><SelectorDeSolicitudes vista={vista} onCambiar={cambiarVista} /></div>}
    {!mias && <p className="px-4 pb-3 text-sm leading-relaxed text-fg-muted">Publica lo que necesitas y recibe ofertas de personas cercanas.</p>}
    {!mias && <div className="flex items-center px-4 pb-3"><FiltroCategoriasDrawer seleccionadas={collection?.category ? [collection.category.slug] : []} modo="una" onAplicar={slugs => {
      const slug = slugs.at(0);
      if (slug) openCollection({ slug, nombre: CATEGORIES.find(category => category.slug === slug)?.name ?? slug }); else closeCollection();
    }} /></div>}
    <div className="space-y-6 px-4 pb-28">
      {!userId ? <p className="py-16 text-center text-sm text-fg-muted">Inicia sesión para ver las solicitudes de tu zona.</p>
        : mias ? <MisSolicitudes key={userId} userId={userId} revision={revision} fresh={recienElegida} onPedir={() => setDrawerOpen(true)} onPublicada={() => setRevision(revision+1)} />
        : !hasLocation ? <ActivateLocationCard para="ver lo que piden cerca de ti" />
        : collection ? <RequestCollection key={`${zoneKey}:${collection.category?.slug ?? "all"}`} zone={{ lat: userLat, lng: userLng, radius: radiusMeters, cacheScope: zoneKey }} category={collection.category} onBack={closeCollection} fresh={freshCollection} />
        : <RequestOverview key={zoneKey} userId={userId} esVendedor={esVendedor} zone={{ lat: userLat, lng: userLng, radius: radiusMeters, cacheScope: zoneKey }} onViewMore={openCollection} fresh={recienElegida} />}
    </div>
    {/* FAB de vidrio de glisse: 56 px en el mismo sitio de siempre (globals.css, .boton-flotante-vidrio). */}
    {userId && <Button onClick={() => setDrawerOpen(true)} icon={<Plus aria-hidden="true" strokeWidth={2.5} />} aria-label="Crear solicitud" data-interaccion-control="abrir_crear_solicitud" className="boton-flotante-vidrio" />}
    {userId && (drawerOpen || porPedir) && <CreateRequestDrawer tituloInicial={titulo} borrador={sirve ? borrador.escrito : null} onClose={cerrarHoja} onCreated={() => { cerrarHoja(null); setBorrador(null); setRevision(revision+1); }} />}
  </div>;
}
