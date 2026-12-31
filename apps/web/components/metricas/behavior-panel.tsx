import Link from "next/link";
import type { BehaviorReport, MetricCell } from "@vicino/shared";
import type { ReportResult } from "@/lib/metricas/read-report";

const STATES = { completo: "Completo", parcial: "Cobertura parcial", sin_medicion: "Sin medición", muestra_insuficiente: "Muestra insuficiente", error: "No disponible" } as const;
const format = new Intl.NumberFormat("es-MX");
const date = new Intl.DateTimeFormat("es-MX", { timeZone: "America/Mexico_City", dateStyle: "medium" });

function Cell({ cell }: { cell?: MetricCell }) {
  if (!cell) return <span>Sin medición</span>;
  if (cell.estado !== "completo") return <span>{STATES[cell.estado]}</span>;
  if (cell.numerador !== undefined && cell.denominador !== undefined) return <span>{format.format(cell.numerador)} / {format.format(cell.denominador)} ({format.format(100 * cell.numerador / cell.denominador)} %)</span>;
  return <span>{cell.valor !== undefined ? format.format(cell.valor) : "Sin medición"}</span>;
}

function Metric({ label, cell }: { label: string; cell?: MetricCell }) {
  return <div className="superficie-estadisticas rounded-2xl bg-card p-4 shadow-sm"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-2 text-lg font-semibold"><Cell cell={cell} /></dd></div>;
}

/** Cada vista cuenta una vez por visita y por seccion: son vistas, no personas. */
function fraseDeAperturas(vio: string, aperturas: number, vistas: number): string {
  if (aperturas === 0) return `De las ${format.format(vistas)} veces que alguien vio ${vio} en Explorar, no la abrió ninguna.`;
  // Con menos de 100 vistas, «de cada 100» seria inventar.
  if (vistas < 100) return `De las ${vistas} veces que alguien vio ${vio} en Explorar, la abrió ${aperturas}.`;
  const deCada100 = Math.round(100 * aperturas / vistas);
  const veces = deCada100 === 0 ? "menos de 1 vez"
    : deCada100 === 100 && aperturas < vistas ? "más de 99 veces"
    : `${deCada100} ${deCada100 === 1 ? "vez" : "veces"}`;
  return `De cada 100 veces que alguien vio ${vio} en Explorar, la abrió ${veces}.`;
}

function DeExplorarALaFicha({ vio, cell }: { vio: string; cell: MetricCell }) {
  const label = "De Explorar a la ficha";
  if (cell.estado !== "completo" || cell.numerador === undefined || !cell.denominador) {
    return <Metric label={label} cell={cell.estado === "completo" ? undefined : cell} />;
  }
  return <div className="superficie-estadisticas rounded-2xl bg-card p-4 shadow-sm"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-2"><p className="font-semibold">{fraseDeAperturas(vio, cell.numerador, cell.denominador)}</p><p className="mt-1 text-sm text-muted-foreground"><Cell cell={cell} /></p></dd></div>;
}

function Funnel({ report, scope }: { report: BehaviorReport; scope: "vendedor" | "admin" }) {
  return <section aria-label="Recorrido desde Explorar" className="space-y-3">
    <h3 className="font-semibold">Recorrido desde Explorar</h3>
    <p className="text-sm text-muted-foreground">Parejas de cuenta y publicación con pasos enlazados durante 168 horas.{scope === "vendedor" ? " Una venta sin recorrido comprobable queda fuera de este embudo." : null} {STATES[report.embudo.estado]}.</p>
    <dl className={`grid gap-3 sm:grid-cols-2 ${scope === "vendedor" ? "lg:grid-cols-5" : "lg:grid-cols-3"}`}>
      <Metric label="Vieron una tarjeta" cell={report.embudo.etapas.impresiones} />
      <Metric label="Abrieron la ficha" cell={report.embudo.etapas.aperturas} />
      <Metric label="Iniciaron contacto" cell={report.embudo.etapas.contactos} />
      {scope === "vendedor" ? <>
        <Metric label="Recibieron respuesta" cell={report.embudo.etapas.respuestas} />
        <Metric label="Confirmaron compra" cell={report.embudo.etapas.ventas} />
      </> : null}
    </dl>
  </section>;
}

export function BehaviorPanel({ result, scope, days }: { result: ReportResult; scope: "vendedor" | "admin"; days: 7 | 30 }) {
  if (result.estado === "desactivado") return null;
  return <section className="space-y-5" aria-label={scope === "admin" ? "Métricas de producto" : "Comportamiento de tus publicaciones"}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{scope === "admin" ? "Métricas de producto" : "Comportamiento de tus publicaciones"}</h2>
      {scope === "vendedor" ? <nav aria-label="Periodo operativo" className="flex gap-2">{([7, 30] as const).map(period => <Link key={period} href={`/seller/analytics?periodo=${period}`} aria-current={days === period ? "page" : undefined} className="min-h-11 rounded-xl px-3 py-3 text-sm underline underline-offset-4">{period} días</Link>)}</nav> : null}
    </div>
    {result.estado !== "disponible" ? <p role="status">{result.estado === "sin_acceso" ? "No tienes acceso a estas estadísticas." : result.estado === "requiere_verificacion" ? "Verifica tu sesión con un segundo factor para consultar las métricas de producto." : "No pudimos cargar las estadísticas. Intenta de nuevo en un momento."}</p> : <Report report={result.report} scope={scope} />}
  </section>;
}

function Report({ report, scope }: { report: BehaviorReport; scope: "vendedor" | "admin" }) {
  return <>
    <p className="text-sm text-muted-foreground">Semana de comportamiento: {date.format(new Date(report.periodo.inicio))} al {date.format(new Date(Date.parse(report.periodo.fin) - 1))}, Ciudad de México. Corte: {date.format(new Date(report.corte))}. {STATES[report.estado]}.</p>
    <p className="text-xs text-muted-foreground">{report.inicio_cobertura ? `Medición desde ${date.format(new Date(report.inicio_cobertura))}.` : "Todavía no hay cobertura de medición."} Sólo cuentas identificadas externas. Las cifras con muestra pequeña se ocultan. {report.captura_habilitada ? "" : "La captura está detenida."}</p>
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Metric label="Aperturas de ficha" cell={report.resumen.aperturas} />
      <Metric label="Visitantes identificados" cell={report.resumen.visitantes} />
      <Metric label="Contactos en VICINO" cell={report.resumen.contactos} />
      {/* El equipo ya tiene «Respuesta a consultas en 24 h» y las ventas del resumen: otra cuenta con otras reglas confunde. */}
      {scope === "vendedor" ? <>
        <Metric label="Contactos con respuesta" cell={report.resumen.respuestas} />
        <Metric label="Ventas confirmadas (operaciones)" cell={report.resumen.ventas} />
        <Metric label="Unidades vendidas" cell={report.resumen.unidades} />
      </> : null}
      <Metric label="Nuevos guardados" cell={report.resumen.favoritos_nuevos} />
      <Metric label="Impresiones en Explorar" cell={report.resumen.impresiones} />
    </dl>
    <dl className="grid gap-3 sm:grid-cols-2"><DeExplorarALaFicha vio={scope === "vendedor" ? "una de tus publicaciones" : "una publicación"} cell={report.resumen.ctr_explorar} /><Metric label="De ficha a contacto, todos los orígenes" cell={report.resumen.conversion_ficha_contacto} /></dl>
    <p className="text-xs text-muted-foreground">De Explorar a la ficha cuenta vistas, no personas: quien la ve en dos visitas cuenta dos veces. De ficha a contacto: parejas con contacto vinculado / parejas que abrieron ficha, dentro de 168 horas; incluye enlaces directos. Cada tasa muestra su numerador y denominador.</p>
    {scope === "vendedor" && report.periodo_operativo ? (
      <p className="text-xs text-muted-foreground">
        Ventas y unidades: {date.format(new Date(report.periodo_operativo.inicio))} al {date.format(new Date(Date.parse(report.periodo_operativo.fin) - 1))}.
        {" El selector cambia el periodo de ventas y unidades. El comportamiento usa una semana cerrada y madura."}
      </p>
    ) : null}
    <Funnel report={report} scope={scope} />
    {scope === "vendedor" ? <section className="space-y-3"><h3 className="font-semibold">Por publicación</h3><p className="text-xs text-muted-foreground">Los visitantes de distintas publicaciones pueden coincidir: no se suman para obtener los únicos de tu tienda.</p>{report.publicaciones.length === 0 ? <p>Sin publicaciones medibles para esta semana.</p> : report.publicaciones.map(publication => <details key={publication.id} className="rounded-2xl bg-card p-4"><summary className="min-h-11 cursor-pointer font-medium">{publication.titulo} · {publication.tipo === "servicio" ? "Servicio" : "Producto"}</summary><dl className="mt-3 grid gap-3 sm:grid-cols-2"><Metric label="Aperturas" cell={publication.aperturas} /><Metric label="Visitantes identificados" cell={publication.visitantes} /><Metric label="Contactos" cell={publication.contactos} /><Metric label="Respuestas" cell={publication.respuestas} /><Metric label="Ventas confirmadas" cell={publication.ventas} /><Metric label="Unidades" cell={publication.unidades} /><Metric label="Nuevos guardados" cell={publication.favoritos_nuevos} /><Metric label="Impresiones" cell={publication.impresiones} /><DeExplorarALaFicha vio="esta publicación" cell={publication.ctr_explorar} /><Metric label="De ficha a contacto, todos los orígenes" cell={publication.conversion_ficha_contacto} /></dl></details>)}</section> : <>
      <dl className="grid gap-3 sm:grid-cols-3"><Metric label="Activos por acciones" cell={report.activos_por_accion} /><Metric label="Con visita autenticada" cell={report.visitas_autenticadas} /><Metric label="Con rol vendedor" cell={report.vendedores_con_rol} /></dl>
      <section className="space-y-3"><h3 className="font-semibold">Retención exacta D7</h3><p className="text-xs text-muted-foreground">Altas elegibles que volvieron exactamente siete días después. Las cohortes inmaduras o sin cobertura completa aún no son medibles.</p>{report.retencion_d7?.cohortes.length ? <ul className="space-y-2">{report.retencion_d7.cohortes.map(cohort => <li key={cohort.dia}>{cohort.dia}: <Cell cell={cohort} /></li>)}</ul> : <p>Aún no medible.</p>}</section>
      <section className="space-y-3"><h3 className="font-semibold">Origen de los registros</h3><p className="text-xs text-muted-foreground">Canal y formato se conservan por separado. Sin evidencia verificable: origen desconocido.</p>{report.origen_registros?.canales.length ? <ul className="space-y-2">{report.origen_registros.canales.map(channel => <li key={`${channel.canal}:${channel.medio}`}>{channel.canal} · {channel.medio}: <Cell cell={channel} /></li>)}</ul> : <p>Sin medición de adquisición.</p>}</section>
    </>}
  </>;
}
