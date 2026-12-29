"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Clock, LocateFixed, Loader2, Plus, Users, MapPin } from "lucide-react";
import { Button } from "glisse";
import { formatRelativeTime } from "@vicino/shared";
import { useGeolocation } from "@/hooks/useGeolocation";
import { ElegirZona } from "@/components/home/hoja-de-zona";
import { cancelarSolicitud } from "@/app/(marketplace)/comunidades/actions";
import { alDia, cambiando } from "@/lib/comunidades/al-dia";
import { tiempoQueFalta } from "@/lib/comunidades/errores";
import { conRelacion } from "@/lib/comunidades/relacion";
import { avisoDeRed, esFalloDeRed } from "@/lib/net/fallo-de-red";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { replaceCommunityNavigationUrl } from "@/lib/navigation/retorno-comunidad";
import { invalidateSessionData } from "@/lib/session-events";
import type {
  PostComunidad,
  ComunidadMia,
  ComunidadCercana,
  SolicitudMia,
  EstadoCuotaFundacion,
  CursorComunidad,
} from "@/lib/comunidades/tipos";
import { BuscarComunidades, Fallo } from "./buscar-comunidades";
import { SubTabs, type SubTabComunidades } from "./sub-tabs";
import { MuroComunidad } from "./muro-comunidad";
import { CommunityCarousel } from "./community-carousel";
import { FundarDrawer } from "./fundar-drawer";
import { AccesoPublicacionesGuardadas, PublicacionesGuardadas } from "./publicaciones-guardadas";
import type { EstadoRelacion } from "./join-button";
import { toast } from "sonner";

const cargarDescubrir = enSegundoPlano("cargarDescubrir");

/** Vuelve a pedir la pestaña entera: lo que fallo llego junto con lo demas. */
const pedirDeNuevo = () => invalidateSessionData("/api/session/home");

/** Lo que da descubrir_comunidades de una vez: si llegan todas estas, puede haber mas. */
const PAGINA_DESCUBRIR = 30;

/** Como va lo que sigue de la lista de Descubrir. */
type Siguientes = "hay" | "cargando" | "no hay" | { error: string };

interface ComunidadesFeedProps {
  user: { id: string; nombre: string; foto: string | null } | null;
  userLat: number | null;
  userLng: number | null;
  initialTab: SubTabComunidades;
  muro: { posts: PostComunidad[]; cursor: CursorComunidad | null };
  mias: ComunidadMia[];
  misSolicitudes: SolicitudMia[];
  /** null = el servidor no tenia ubicacion; se intenta con la del cliente. */
  cercanas: ComunidadCercana[] | null;
  cuota: EstadoCuotaFundacion;
  errores?: { muro?: string; mias?: string; cercanas?: string; solicitudes?: string };
  /** La pestaña entera se esta volviendo a pedir. */
  pidiendo?: boolean;
}

/**
 * Cuarto feed del home (decision 1). Tres sub-pestanas en un selector
 * secundario (decision 9): Muro (unificado de mis comunidades), Mis
 * comunidades y Descubrir (por la ubicacion de la cookie / el hook).
 */
export function ComunidadesFeed({
  user,
  userLat,
  userLng,
  initialTab,
  muro,
  mias,
  misSolicitudes,
  cercanas: cercanasIniciales,
  cuota,
  errores,
  pidiendo,
}: ComunidadesFeedProps) {
  const [tab, setTab] = useState<SubTabComunidades>(initialTab);
  const [verGuardadas, setVerGuardadas] = useState(false);
  const [volverDeGuardadas, setVolverDeGuardadas] = useState(false);
  const [guardadas, setGuardadas] = useState<Record<string, boolean>>({});
  const [borradas, setBorradas] = useState<Set<string>>(() => new Set());
  const [fundar, setFundar] = useState(false);
  const [cercanas, setCercanas] = useState<ComunidadCercana[] | null>(cercanasIniciales);
  const [errorCercanas, setErrorCercanas] = useState<string | null>(errores?.cercanas ?? null);
  const [siguientes, setSiguientes] = useState<Siguientes>("hay");
  const listaDeCercanas = useRef(0);
  const [solicitudes, setSolicitudes] = useState<SolicitudMia[]>(misSolicitudes);
  const { state: geo, request: pedirGeo } = useGeolocation();

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- el servidor manda cuando trae una copia fresca
    setSolicitudes(misSolicitudes);
  }, [misSolicitudes]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- new server payloads replace the location/membership directory
    setCercanas(cercanasIniciales);
    setErrorCercanas(errores?.cercanas ?? null);
    setSiguientes("hay");
    listaDeCercanas.current += 1;
  }, [cercanasIniciales, errores?.cercanas]);

  // La sub-pestana viaja en la URL para que un enlace o un refresh vuelvan
  // al mismo sitio, pero con replaceState: navegar con el router volveria a
  // pedir el RSC entero por cambiar de pestana.
  const cambiarTab = useCallback((siguiente: SubTabComunidades) => {
    setTab(siguiente);
    setVerGuardadas(false);
    setVolverDeGuardadas(false);
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("feed", "comunidades");
    if (siguiente === "muro") url.searchParams.delete("tab");
    else url.searchParams.set("tab", siguiente);
    replaceCommunityNavigationUrl(url);
  }, []);

  function alGuardar(postId: string, guardada: boolean) {
    setGuardadas((prev) => ({ ...prev, [postId]: guardada }));
  }

  function alBorrar(postId: string) {
    setBorradas((prev) => new Set(prev).add(postId));
  }

  // Descubrir sin ubicacion en la cookie: se intenta con la del cliente
  // (cache local del hook), que es lo que hace el feed de solicitudes.
  const posicionCliente = geo.status === "success" ? geo.position : null;
  const lat = userLat ?? posicionCliente?.lat ?? null;
  const lng = userLng ?? posicionCliente?.lng ?? null;

  // "Cargando" se deriva: hay ubicacion y aun no hay lista ni error. Sin
  // estado propio, el efecto solo escribe desde el callback de la accion.
  const cargandoCercanas =
    tab === "descubrir" && cercanas === null && errorCercanas === null && lat !== null && lng !== null;

  useEffect(() => {
    if (tab !== "descubrir" || cercanas !== null || errorCercanas !== null || lat === null || lng === null || !user) return;
    let vivo = true;
    alDia(() => cargarDescubrir({ lat, lng })).then(
      (r) => {
        if (!vivo) return;
        if (r.error) setErrorCercanas(r.error);
        else setCercanas(r.items);
      },
      (err: unknown) => {
        // Sin este brazo, quedarse sin senal dejaba el spinner girando para
        // siempre: cargandoCercanas se deriva de que `cercanas` y
        // `errorCercanas` sigan en null, y la guarda del efecto impide
        // reintentar. Encima el rechazo salia a Sentry como bug.
        if (!vivo) return;
        setErrorCercanas(avisoDeRed(err) ?? "No se pudieron cargar las comunidades cercanas.");
      },
    );
    return () => {
      vivo = false;
    };
  }, [tab, cercanas, errorCercanas, lat, lng, user]);

  const quedanCercanas = siguientes !== "no hay" && (cercanas?.length ?? 0) >= PAGINA_DESCUBRIR;

  async function verMasCercanas() {
    if (!cercanas || lat === null || lng === null) return;
    const lista = listaDeCercanas.current;
    setSiguientes("cargando");
    // La base no cuenta aquellas en las que ya entre: se salta solo las demas.
    const desde = cercanas.filter((c) => !c.soy_miembro).length;
    let r: Awaited<ReturnType<typeof cargarDescubrir>>;
    try {
      r = await alDia(() => cargarDescubrir({ lat, lng, desde }));
    } catch (err) {
      r = { items: [], error: avisoDeRed(err) ?? "No se pudieron cargar más comunidades." };
    }
    // Mientras tanto llego otra lista, de otra zona: estas no son de esa.
    if (lista !== listaDeCercanas.current) return;
    if (r.error) {
      setSiguientes({ error: r.error });
      return;
    }
    setCercanas((prev) => [...(prev ?? []), ...r.items.filter((c) => !prev?.some((ya) => ya.id === c.id))]);
    setSiguientes(r.items.length >= PAGINA_DESCUBRIR ? "hay" : "no hay");
  }

  function actualizarRelacion(id: string, estado: EstadoRelacion) {
    setCercanas((prev) => (prev ? conRelacion(prev, id, estado) : prev));
  }

  async function cancelarMia(s: SolicitudMia) {
    const previo = solicitudes;
    setSolicitudes((prev) => prev.filter((x) => x.id !== s.id));
    let r: Awaited<ReturnType<typeof cancelarSolicitud>>;
    try {
      r = await cambiando(cancelarSolicitud(s.id, s.community_id));
    } catch (err) {
      // El onClick la llama con `void`: sin este catch el fallo de red salia
      // como rechazo no capturado y la fila se quedaba borrada de la lista
      // aunque el servidor no se hubiera enterado.
      setSolicitudes(previo);
      toast.error(
        esFalloDeRed(err)
          ? "Sin conexión. No se canceló la solicitud."
          : "No se pudo cancelar la solicitud.",
      );
      return;
    }
    if ("error" in r) {
      setSolicitudes(previo);
      toast.error(r.error);
      return;
    }
    toast.success("Solicitud cancelada");
    setCercanas((prev) =>
      prev ? prev.map((c) => (c.id === s.community_id ? { ...c, solicitud_pendiente: false } : c)) : prev,
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <div className="mx-auto max-w-sm">
          <div className="relative mx-auto mb-6 h-20 w-20">
            <div className="absolute inset-0 rotate-6 rounded-[20px] bg-[color:var(--brand-tint)]" />
            <div className="absolute inset-0 -rotate-3 rounded-[20px] bg-[color:var(--brand-tint)]" />
            <div className="relative flex h-20 w-20 items-center justify-center rounded-[20px] bg-[color:var(--brand-tint-strong)] text-brand-texto shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]">
              <Users className="h-8 w-8" />
            </div>
          </div>
          <h3 className="mb-2 font-heading text-xl font-bold text-[color:var(--fg)]">Las comunidades de tu barrio</h3>
          <p className="mb-6 text-[14.5px] leading-relaxed text-[color:var(--fg-muted)]">
            Inicia sesión para ver lo que pasa cerca de ti, unirte a una comunidad o fundar la tuya.
          </p>
          <div className="flex flex-col gap-3">
            <Link
              href="/login?next=%2F%3Ffeed%3Dcomunidades"
              className="flex h-12 items-center justify-center rounded-xl bg-[color:var(--brand)] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)]"
            >
              Iniciar sesión
            </Link>
            <Link
              href="/register?next=%2F%3Ffeed%3Dcomunidades"
              className="flex h-12 items-center justify-center rounded-xl bg-[color:var(--card-2)] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
            >
              Crear cuenta
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const pendientes = solicitudes.filter((s) => s.status === "pendiente");
  // mis_comunidades lista tambien las archivadas u ocultas donde sigo siendo
  // miembro (para poder salir); para "estoy en alguna" cuentan solo las vivas.
  const miasVivas = mias.filter((c) => c.disponible);
  // Las archivadas (eliminadas por quien administra, o archivadas al salir la
  // ultima persona) no se pintan: "Eliminar comunidad" promete que desaparece
  // para todos. Ya no ocupan plaza (los topes cuentan solo comunidades vivas),
  // asi que no hace falta salir de ellas. Las ocultas por moderacion si se
  // siguen pintando, atenuadas, para que se pueda salir.
  const miasVisibles = mias.filter((c) => !c.archivada);
  // "Nadie ha fundado" solo se afirma cuando Descubrir YA miro y volvio
  // vacio: con cercanas === null (sin ubicacion en la cookie y sin pedirla
  // aun) no se sabe, y el texto neutro es el honesto (decision 8).
  const sinNada = miasVivas.length === 0 && cercanas !== null && cercanas.length === 0;
  const falta = tiempoQueFalta(cuota.siguiente_en);
  const fundarBloqueado = !cuota.puede_fundar && (cuota.siguiente_en === null || falta !== null);
  // Bloqueo por CANTIDAD (3 vivas, 20 membresias, suspension): no hay reloj
  // que mostrar y el motivo ("Archiva una para fundar otra") tiene que
  // leerse en el telefono, no solo en el title= del hover (decision 10).
  const motivoSinReloj = fundarBloqueado && !falta ? cuota.motivo : null;

  const botonFundar = (
    <div className="flex flex-col items-center gap-2">
      <button
        suppressHydrationWarning
        type="button"
        onClick={() => setFundar(true)}
        disabled={fundarBloqueado}
        title={fundarBloqueado ? cuota.motivo ?? undefined : undefined}
        className="inline-flex h-11 items-center gap-2 rounded-full bg-[color:var(--brand)] px-5 text-[14px] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)] active:scale-[0.97] disabled:opacity-60 disabled:shadow-none"
      >
        {fundarBloqueado && <Clock className="h-4 w-4" />}
        {fundarBloqueado ? (falta ? `Podrás fundar en ${falta}` : "No puedes fundar por ahora") : "Fundar comunidad"}
      </button>
      {motivoSinReloj && (
        <p className="max-w-xs text-xs leading-relaxed text-[color:var(--fg-muted)]" role="status">
          {motivoSinReloj}
        </p>
      )}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-lg pb-28">
      <div className="pt-1 pb-3">
        <SubTabs active={tab} onChange={cambiarTab} pendientes={pendientes.length} />
      </div>

      <div className="px-4">
        {tab === "muro" && (
          // Primero las mias: sin ellas no se sabe si esta en alguna.
          errores?.mias ? (
            <Fallo error={errores.mias} reintentando={pidiendo} onReintentar={pedirDeNuevo} />
          ) : miasVivas.length === 0 ? (
            <EstadoVacio
              titulo="Aún no perteneces a ninguna comunidad"
              texto="Cuando te unas a una, sus publicaciones aparecerán aquí, todas juntas."
            >
              <button
                type="button"
                onClick={() => cambiarTab("descubrir")}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-[color:var(--fg)] px-5 text-[14px] font-semibold text-[color:var(--bg)] transition-all hover:opacity-90 active:scale-[0.97]"
              >
                Descubrir comunidades
                <ArrowRight className="h-4 w-4" />
              </button>
            </EstadoVacio>
          ) : errores?.muro ? (
            <Fallo error={errores.muro} reintentando={pidiendo} onReintentar={pedirDeNuevo} />
          ) : (
            <MuroComunidad
              communityId={null}
              initialPosts={muro.posts.filter((post) => !borradas.has(post.id)).map((post) => (
                guardadas[post.id] === undefined ? post : { ...post, guardada: guardadas[post.id] }
              ))}
              initialCursor={muro.cursor}
              currentUser={user}
              puedoPublicar={false}
              onGuardada={alGuardar}
              onBorrada={alBorrar}
              vacio={{
                titulo: "Tus comunidades están calladas",
                texto: "Entra a una y publica lo primero.",
              }}
            />
          )
        )}

        {tab === "mias" && verGuardadas && (
          <PublicacionesGuardadas
            userId={user.id}
            onVolver={() => { setVerGuardadas(false); setVolverDeGuardadas(true); }}
            onGuardada={alGuardar}
            onBorrada={alBorrar}
          />
        )}

        {tab === "mias" && !verGuardadas && (
          <div className="space-y-5">
            <AccesoPublicacionesGuardadas onAbrir={() => setVerGuardadas(true)} recuperarFoco={volverDeGuardadas} />
            {pendientes.length > 0 && (
              <section className="space-y-2">
                <h3 className="px-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-brand-texto">
                  Solicitudes pendientes
                </h3>
                <div className="divide-y divide-[color:var(--border)]/20 overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
                  {pendientes.map((s) => (
                    <div key={s.id} className="flex items-center gap-3 p-4">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[color:var(--brand-tint)] text-brand-texto">
                        <Clock className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <Link href={`/comunidades/${s.community_id}`} className="block truncate font-medium text-[color:var(--fg)]">
                          {s.community_nombre}
                        </Link>
                        <p suppressHydrationWarning className="text-xs text-[color:var(--fg-muted)]">Enviada {formatRelativeTime(s.created_at)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void cancelarMia(s)}
                        className="text-xs font-semibold text-[color:var(--fg-muted)] hover:text-[color:var(--fg)]"
                      >
                        Cancelar
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {errores?.solicitudes && <Fallo error={errores.solicitudes} reintentando={pidiendo} onReintentar={pedirDeNuevo} />}

            {errores?.mias ? (
              <Fallo error={errores.mias} reintentando={pidiendo} onReintentar={pedirDeNuevo} />
            ) : miasVisibles.length === 0 ? (
              <EstadoVacio
                titulo="Todavía no estás en ninguna comunidad"
                texto={
                  sinNada
                    ? "Nadie ha fundado una por aquí. Puedes ser quien empiece."
                    : "Descubre las que ya existen cerca de ti o funda la tuya."
                }
              >
                {botonFundar}
              </EstadoVacio>
            ) : (
              <CommunityCarousel items={miasVisibles} />
            )}
          </div>
        )}

        {tab === "descubrir" && (
          <BuscarComunidades lat={lat} lng={lng} onEstado={actualizarRelacion}>
            {lat === null || lng === null ? (
              <EstadoVacio
                icono={<MapPin className="h-7 w-7" />}
                titulo="Dinos dónde estás"
                texto="Las comunidades se ordenan por cercanía. Usa tu ubicación o elige tu zona a mano; solo usamos tu zona aproximada."
              >
                <div className="flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={pedirGeo}
                    disabled={geo.status === "loading"}
                    className="inline-flex h-12 items-center gap-2 rounded-xl bg-[color:var(--fg)] px-6 text-base font-semibold text-[color:var(--bg)] transition-all hover:opacity-90 disabled:opacity-60"
                  >
                    {geo.status === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
                    Usar mi ubicación
                  </button>
                  <ElegirZona />
                </div>
                {geo.status === "error" && <p className="mt-2 text-xs text-destructive">{geo.message}</p>}
              </EstadoVacio>
            ) : cargandoCercanas ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-32 animate-pulse rounded-2xl bg-[color:var(--sidebar-bg)]" />
                ))}
              </div>
            ) : errorCercanas ? (
              <Fallo error={errorCercanas} onReintentar={() => setErrorCercanas(null)} />
            ) : errores?.mias && cercanas?.length === 0 ? (
              // Faltan aquellas en las que ya esta: sin saber cuales son no se dice que no haya ninguna.
              <Fallo error={errores.mias} reintentando={pidiendo} onReintentar={pedirDeNuevo} />
            ) : cercanas && cercanas.length === 0 ? (
              // descubrir_comunidades excluye las comunidades donde ya soy
              // miembro: cero filas NO significa "no hay ninguna" si estoy
              // en alguna (decision 8: el estado vacio tiene que ser honesto,
              // y a quien acaba de fundar la primera de la zona no se le
              // puede decir que nadie ha fundado ninguna).
              miasVivas.length > 0 ? (
                <EstadoVacio
                  titulo="Ya estás en todas las comunidades cercanas"
                  texto="Aquí salen las que están a menos de 5 km y en las que aún no estás. Si te queda cupo, puedes fundar otra."
                >
                  {botonFundar}
                </EstadoVacio>
              ) : (
                <EstadoVacio
                  titulo="Nadie ha fundado una comunidad por aquí"
                  texto="Tu zona todavía no tiene ninguna. Sé quien funde la primera: aquí la verán las personas a menos de 5 km."
                >
                  {botonFundar}
                </EstadoVacio>
              )
            ) : (
              <>
                <CommunityCarousel items={cercanas ?? []} conBoton onEstado={actualizarRelacion} />
                <p role="status" className="pt-2 text-center text-xs text-[color:var(--fg-dim)]">
                  {quedanCercanas
                    ? `Se muestran las ${cercanas?.length} comunidades más cercanas a tu zona.`
                    : "Se muestran las comunidades a menos de 5 km de tu zona."}
                </p>
                {typeof siguientes === "object" && (
                  <p role="alert" className="pt-3 text-center text-sm text-[color:var(--fg-muted)]">{siguientes.error}</p>
                )}
                {quedanCercanas && (
                  <div className="flex justify-center pt-3">
                    <button
                      type="button"
                      onClick={verMasCercanas}
                      disabled={siguientes === "cargando"}
                      className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-5 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:bg-[color:var(--border)]/20 disabled:opacity-60"
                    >
                      {siguientes === "cargando" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {typeof siguientes === "object" ? "Reintentar" : "Ver más"}
                    </button>
                  </div>
                )}
              </>
            )}
          </BuscarComunidades>
        )}
      </div>

      {/* FAB de fundar: mismo sitio y tamano que el de solicitudes, en vidrio
          de glisse. Con la cuota agotada se queda visible pero deshabilitado
          (decision 10) y se alarga para el reloj (data-extendido). */}
      {!(tab === "mias" && verGuardadas) && <Button
        onClick={() => setFundar(true)}
        disabled={fundarBloqueado}
        aria-label={
          fundarBloqueado
            ? falta
              ? `Podrás fundar en ${falta}`
              : cuota.motivo ?? "No puedes fundar por ahora"
            : "Fundar comunidad"
        }
        title={fundarBloqueado ? cuota.motivo ?? undefined : "Fundar comunidad"}
        icon={fundarBloqueado ? <Clock aria-hidden="true" /> : <Plus aria-hidden="true" strokeWidth={2.5} />}
        className="boton-flotante-vidrio"
        data-extendido={fundarBloqueado ? "" : undefined}
      >
        {fundarBloqueado ? <span suppressHydrationWarning>{falta ? `En ${falta}` : "Sin cupo"}</span> : undefined}
      </Button>}

      {fundar && (
        <FundarDrawer userId={user.id} onClose={() => setFundar(false)} lat={lat} lng={lng} cuotaInicial={cuota} />
      )}
    </div>
  );
}

function EstadoVacio({
  icono,
  titulo,
  texto,
  children,
}: {
  icono?: React.ReactNode;
  titulo: string;
  texto: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="px-2 py-14 text-center">
      <div className="mx-auto max-w-sm">
        {icono && <div className="mx-auto mb-4 inline-flex h-16 w-16 items-center justify-center rounded-[18px] bg-[color:var(--brand-tint-strong)] text-brand-texto shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]">
          {icono}
        </div>}
        <h3 className="mb-2 font-heading text-[20px] font-bold text-[color:var(--fg)]">{titulo}</h3>
        <p className="mb-5 text-[14.5px] leading-relaxed text-[color:var(--fg-muted)]">{texto}</p>
        {children}
      </div>
    </div>
  );
}
