import Link from "next/link";
import {
  ChartNoAxesColumnIncreasing, ChevronDown, ChevronRight, Heart, Inbox, LayoutGrid, Package,
  Settings, Store, Users, type LucideIcon,
} from "lucide-react";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { IconoBuscar, IconoCampana, IconoChat, IconoInicio, IconoPerfil } from "@/components/vidrio/iconos";
import { etiquetaCorte } from "@/lib/admin/actividad-panel";
import {
  enlaceEstadisticas, seleccionarEstadisticas, seccionesEstadisticas,
  type AccionEstadistica, type SubseccionEstadistica,
} from "@/lib/admin/estadisticas-catalogo";
import type { EstadisticasDominio } from "@/lib/admin/estadisticas-dominio";
import type { EstadisticasVentasChat } from "@/lib/admin/estadisticas-ventas-chat";
import type { InteraccionesSecciones } from "@/lib/metricas/interacciones-sesion";

type IconoEstadistica = LucideIcon | typeof IconoInicio;

const iconos: Readonly<Record<string, IconoEstadistica>> = {
  inicio: IconoInicio, "mi-tienda": Store, ficha: Package, "tienda-publica": Store, siguiendo: Heart,
  solicitudes: Inbox, comunidades: Users, chat: IconoChat, buscar: IconoBuscar, perfil: IconoPerfil,
  actividad: IconoCampana, configuracion: Settings,
};

const numeros = new Intl.NumberFormat("es-MX");
const horas = new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fechaYHora = new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", dateStyle: "medium", timeStyle: "short" });
type FilaInteraccion = Extract<InteraccionesSecciones, { estado: "disponible" }>["secciones"][number]["filas"][number];
type FilaVenta = EstadisticasVentasChat["filas"][number];

export function EncabezadoEstadisticas({ titulo, regresar }: { titulo: string; regresar?: { href: string; etiqueta: string } }) {
  return (
    <div className="encabezado-estadisticas flex min-w-0 items-center gap-3">
      {regresar && <BotonRegresar href={regresar.href} aria-label={regresar.etiqueta} />}
      <h1 className="min-w-0 break-words font-heading text-2xl font-semibold leading-tight text-fg">{titulo}</h1>
    </div>
  );
}

function Acceso({ titulo, descripcion, href, icono: Icono, destacado = false }: {
  titulo: string;
  descripcion?: string;
  href: string;
  icono?: IconoEstadistica;
  destacado?: boolean;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={destacado
        ? "superficie-estadisticas group relative flex h-full min-h-28 min-w-0 flex-col items-start gap-2 rounded-2xl border border-border/40 bg-card p-3.5 hover:bg-[color:var(--bg-elev-1)] sm:p-4"
        : "superficie-estadisticas group flex min-h-13 min-w-0 items-center gap-3 rounded-xl border border-border/40 bg-card px-3.5 py-2.5 hover:bg-[color:var(--bg-elev-1)]"}
    >
      {Icono && (
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted/65 text-fg">
          <Icono aria-hidden="true" className="size-4.5" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={destacado ? "block break-words font-heading text-lg font-semibold" : "block break-words text-sm font-semibold"}>
          {titulo}
        </span>
        {descripcion && <span className="mt-0.5 block break-words text-xs text-muted-foreground">{descripcion}</span>}
      </span>
      <ChevronRight aria-hidden="true" className={destacado
        ? "absolute right-3.5 top-4 size-4 text-muted-foreground"
        : "size-4 shrink-0 text-muted-foreground"} />
    </Link>
  );
}

function Portada() {
  const [inicio, tienda, ...otras] = seccionesEstadisticas;
  const mostrar = (seccion: (typeof seccionesEstadisticas)[number], destacado = false) => (
    <Acceso
      titulo={seccion.titulo}
      descripcion={seccion.descripcion}
      href={enlaceEstadisticas(seccion.id)}
      icono={iconos[seccion.id] ?? LayoutGrid}
      destacado={destacado}
    />
  );
  return (
    <div className="space-y-3">
      {inicio && tienda && <div className="grid grid-cols-2 gap-2.5 sm:gap-3">{mostrar(inicio, true)}{mostrar(tienda, true)}</div>}
      <ul className="space-y-2">
        <li>
          <Acceso titulo="Categorías" descripcion="Búsquedas, solicitudes y publicaciones" href={enlaceEstadisticas("categorias")} icono={LayoutGrid} />
        </li>
        {otras.map(seccion => <li key={seccion.id}>{mostrar(seccion)}</li>)}
        <li>
          <Acceso titulo="Indicadores generales" descripcion="Activación, respuesta en 24 h y recorrido de compra" href={enlaceEstadisticas("general")} icono={ChartNoAxesColumnIncreasing} />
        </li>
      </ul>
    </div>
  );
}

function TextoEstado({ dato }: { dato?: InteraccionesSecciones }) {
  if (dato?.estado === "disponible") {
    return <p className="text-sm text-muted-foreground">{etiquetaCorte(dato.desde, dato.hasta)} · Ciudad de México</p>;
  }
  const texto = dato?.estado === "recopilando"
    ? `Recopilando desde el ${fechaYHora.format(new Date(dato.desde))}. El corte usa un día completo.`
    : dato?.estado === "cobertura_parcial" ? "El corte anterior tiene cobertura parcial."
      : dato?.estado === "error" ? "No se pudo cargar el registro de interacciones." : "Sin medición de interacciones para este corte.";
  return <p role="status" className="text-sm text-muted-foreground">{texto}</p>;
}

function ResumenFila({ etiqueta, personas, total, detalle }: {
  etiqueta: string;
  personas?: string;
  total: number | null | undefined;
  detalle?: boolean;
}) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium">{etiqueta}</span>
        {personas && <span className="mt-0.5 block text-xs text-muted-foreground">{personas}</span>}
      </span>
      {total != null && <span className="shrink-0 font-heading text-xl font-semibold tabular-nums">{numeros.format(total)}</span>}
      {detalle && <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />}
    </>
  );
}

function FilaAccion({ accion, fila, disponible }: {
  accion: string | AccionEstadistica;
  fila?: FilaInteraccion;
  disponible: boolean;
}) {
  const etiqueta = typeof accion === "string" ? accion : accion.etiqueta;
  const pendiente = typeof accion === "string" || !("evento" in accion);
  const personas = fila?.personas != null
    ? `${numeros.format(fila.personas)} personas únicas`
    : pendiente ? "Medición pendiente" : disponible ? "Sin cifra publicable" : undefined;
  const bloques = fila?.horas;
  const detalle = Boolean(bloques?.length || fila?.ultima_hora);
  const unidad = typeof accion !== "string" && "evento" in accion && accion.evento === "publicar:publicacion_creada"
    ? "publicaciones" : "pulsaciones";
  const contenido = <ResumenFila etiqueta={etiqueta} personas={personas} total={fila?.pulsaciones} detalle={detalle} />;
  if (!detalle) return <div className="flex min-h-12 items-center gap-3 px-3.5 py-2.5">{contenido}</div>;
  return (
    <details className="group">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-3.5 py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
        {contenido}
      </summary>
      <div className="subdetalle-estadisticas mx-3.5 mb-3 rounded-xl bg-muted/65 px-3 py-2 text-xs">
        {bloques?.length ? (
          <dl className="space-y-1.5 tabular-nums">
            {bloques.map(({ hora, pulsaciones }) => {
              const inicio = new Date(hora);
              const fin = new Date(inicio.getTime() + 60 * 60_000);
              return (
                <div key={hora} className="flex flex-wrap justify-between gap-x-2">
                  <dt><time dateTime={hora}>{horas.format(inicio)}–{horas.format(fin)}</time></dt>
                  <dd>{numeros.format(pulsaciones)} {unidad}</dd>
                </div>
              );
            })}
          </dl>
        ) : fila?.ultima_hora && (
          <p>Última hora con datos <time dateTime={fila.ultima_hora}>{horas.format(new Date(fila.ultima_hora))}</time></p>
        )}
      </div>
    </details>
  );
}

type FilaDominio = EstadisticasDominio["filas"][number];

function Resultados({ grupo, disponibles, ventas, dominio }: {
  grupo: SubseccionEstadistica;
  disponibles?: Extract<InteraccionesSecciones, { estado: "disponible" }>;
  ventas?: EstadisticasVentasChat;
  dominio?: EstadisticasDominio;
}) {
  const resultados = grupo.acciones.filter(accion => typeof accion !== "string" && (
    "resultadoVenta" in accion || "resultadoDominio" in accion || ("evento" in accion && accion.evento === "publicar:publicacion_creada")
  ));
  if (!resultados.length) return null;
  const corte = ventas ?? dominio;
  return (
    <section aria-labelledby="estadisticas-resultados" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="estadisticas-resultados" className="font-heading text-lg font-semibold">Resultados registrados</h2>
        {corte && <p className="text-xs text-muted-foreground">{etiquetaCorte(corte.inicio, corte.fin)} · Ciudad de México</p>}
      </div>
      <ul className="superficie-estadisticas filas-estadisticas divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/40 bg-card">
        {resultados.map(accion => {
          if (typeof accion === "string") return null;
          if ("resultadoVenta" in accion) {
            const fila: FilaVenta | undefined = ventas?.filas.find(item => item.accion === accion.resultadoVenta);
            const personas = fila?.personas != null
              ? `${numeros.format(fila.personas)} ${accion.resultadoVenta === "completadas" ? "vendedores únicos" : "personas únicas"}`
              : ventas ? "Muestra insuficiente" : "Sin medición";
            return (
              <li key={accion.resultadoVenta} className="flex min-h-12 items-center gap-3 px-3.5 py-2.5">
                <ResumenFila etiqueta={accion.etiqueta} personas={personas} total={fila?.total} />
              </li>
            );
          }
          if ("resultadoDominio" in accion) {
            const fila: FilaDominio | undefined = dominio?.filas.find(item => item.accion === accion.resultadoDominio);
            const unidad = accion.resultadoDominio === "enlaces_externos" ? "tiendas únicas" : "personas únicas";
            const personas = fila?.personas != null
              ? `${numeros.format(fila.personas)} ${unidad}`
              : dominio ? "Muestra insuficiente" : "Sin medición";
            return (
              <li key={accion.resultadoDominio} className="flex min-h-12 items-center gap-3 px-3.5 py-2.5">
                <ResumenFila etiqueta={accion.etiqueta} personas={personas} total={fila?.total} />
              </li>
            );
          }
          return (
            <li key={accion.etiqueta}>
              <FilaAccion accion={accion} disponible={Boolean(disponibles)}
                fila={disponibles?.secciones.flatMap(item => item.filas).find(item => "evento" in accion && item.evento === accion.evento)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Detalle({ grupo, dato, ventas, dominio }: {
  grupo: SubseccionEstadistica;
  dato?: InteraccionesSecciones;
  ventas?: EstadisticasVentasChat;
  dominio?: EstadisticasDominio;
}) {
  const disponibles = dato?.estado === "disponible" ? dato : undefined;
  const porEvento = new Map(disponibles?.secciones.flatMap(item => item.filas.map(fila => [fila.evento, fila] as const)));
  const controles = grupo.acciones.filter(accion => typeof accion === "string" || (
    !("resultadoVenta" in accion) && !("resultadoDominio" in accion) && (!("evento" in accion) || accion.evento !== "publicar:publicacion_creada")
  ));
  return (
    <>
      <TextoEstado dato={dato} />
      <section aria-labelledby="estadisticas-acciones" className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="estadisticas-acciones" className="font-heading text-lg font-semibold">Acciones</h2>
          <span className="text-xs text-muted-foreground">Pulsaciones</span>
        </div>
        <ul className="superficie-estadisticas filas-estadisticas divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/40 bg-card">
          {controles.map(accion => (
            <li key={typeof accion === "string" ? accion : accion.etiqueta}>
              <FilaAccion accion={accion} disponible={Boolean(disponibles)}
                fila={typeof accion !== "string" && "evento" in accion ? porEvento.get(accion.evento) : undefined} />
            </li>
          ))}
        </ul>
      </section>
      <Resultados grupo={grupo} disponibles={disponibles} ventas={ventas} dominio={dominio} />
    </>
  );
}

export function EstadisticasPanel({ seccion, subseccion, dato, ventas, dominio }: {
  seccion?: string;
  subseccion?: string;
  dato?: InteraccionesSecciones;
  ventas?: EstadisticasVentasChat;
  dominio?: EstadisticasDominio;
}) {
  const { area, grupo } = seleccionarEstadisticas(seccion, subseccion);
  return (
    <div className="space-y-4">
      <EncabezadoEstadisticas
        titulo={grupo?.titulo ?? area?.titulo ?? "Estadísticas"}
        regresar={area ? {
          href: grupo ? enlaceEstadisticas(area.id) : enlaceEstadisticas(),
          etiqueta: grupo ? `Volver a ${area.titulo}` : "Volver a Estadísticas",
        } : undefined}
      />
      {grupo ? <Detalle grupo={grupo} dato={dato} ventas={ventas} dominio={dominio} /> : area ? (
        <ul className="space-y-2">
          {area.grupos.map(item => (
            <li key={item.id}>
              <Acceso titulo={item.titulo} href={enlaceEstadisticas(area.id, item.id)} />
            </li>
          ))}
        </ul>
      ) : <Portada />}
    </div>
  );
}
