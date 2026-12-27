import { publicProfileName } from "@vicino/shared";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { createAdminClient } from "@/lib/supabase/admin";
import { CHAT_BUCKET } from "@/lib/chat/attachments";
import { etiquetaDeEstado } from "@/lib/pagos/acciones";
import { datosDeAlerta, textoDeAlerta, textoDeDetencion } from "@/lib/pagos/alertas";
import { formatearCentavos } from "@/lib/pagos/montos";
import { estadoOrdenSchema } from "@/lib/pagos/tipos";
import {
  FormAtenderAlerta,
  FormCapturaFallida,
  FormDesvincularCuenta,
  FormHabilitarVendedor,
  FormReactivarCuenta,
  FormResolverDisputa,
  FormResolverReclamo,
} from "./panel-pagos";
import { PausaGeneral } from "./pausa-general";

export const metadata = { title: "Admin — Pagos" };

/** Las fotos de un reclamo se firman por poco tiempo: la pagina se lee y se decide. */
const FIRMA_EVIDENCIA_SEGUNDOS = 10 * 60;

/** Cuantas alertas se ensenan. Si hay mas, la pagina lo dice. */
const TOPE_ALERTAS = 100;

// Un solo literal (no concatenado) para que el cliente tipado lea las columnas.
const COLUMNAS_ORDEN =
  "id, sale_confirmation_id, chat_id, buyer_id, seller_id, estado, clase_plazo, monto_autorizado, monto_capturado, monto_reembolsado, intentos_pago_fallidos, creada_at, autorizada_at, cobrada_at, entregar_antes_de, reclamo_hasta" as const;

type FilaOrden = {
  id: string;
  sale_confirmation_id: string | null;
  chat_id: string | null;
  buyer_id: string | null;
  seller_id: string | null;
  estado: string;
  clase_plazo: string;
  monto_autorizado: number;
  monto_capturado: number;
  monto_reembolsado: number;
  intentos_pago_fallidos: number;
  creada_at: string;
  autorizada_at: string | null;
  cobrada_at: string | null;
  entregar_antes_de: string | null;
  reclamo_hasta: string | null;
};

function fecha(valor: string | null): string {
  if (!valor) return "—";
  return new Date(valor).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short", timeZone: "America/Mexico_City" });
}

function estado(valor: string): string {
  const leido = estadoOrdenSchema.safeParse(valor);
  return leido.success ? etiquetaDeEstado(leido.data) : valor;
}

function corto(id: string | null): string {
  return id ? id.slice(0, 8) : "—";
}

const MOTIVOS: Record<string, string> = {
  no_recibido: "No lo recibió",
  no_coincide: "No coincide con lo acordado",
  danado: "Llegó dañado",
  otro: "Otro",
};

function Seccion({ titulo, children, vacio }: { titulo: string; children: React.ReactNode; vacio: boolean }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{titulo}</h2>
      {vacio ? <p className="text-sm text-muted-foreground">Nada por ahora.</p> : children}
    </section>
  );
}

function ErrorDeLectura({ que }: { que: string }) {
  return <p role="alert" className="text-sm text-danger">No se pudo leer {que}. Recarga la página.</p>;
}

/** Va en lugar del formulario: mientras el banco no decide, la base rechaza lo que se resuelva aqui (contracargo_abierto). */
function DisputaDelBanco({ limite, despues }: { limite: string | null | undefined; despues: string }) {
  return (
    <>
      <p>
        El banco del comprador revisa este cobro y todavía no decide. Las pruebas de la entrega las manda el vendedor desde su panel de Stripe, no VICINO.
      </p>
      <p>
        <strong>Fecha límite para mandarlas:</strong> {limite ? fecha(limite) : "sale en el panel de Stripe del vendedor"}
      </p>
      <p className="text-muted-foreground">{despues}</p>
    </>
  );
}

export default async function AdminPagosPage() {
  // Crea el cliente de servicio: comprueba el rol ella misma (el layout no
  // corre en una navegacion RSC parcial). Sin bandera la pagina sigue abierta a
  // los admins: con el interruptor apagado aun hay ordenes vivas que resolver.
  await requireAdminPage();
  const admin = createAdminClient();

  const [cuentas, alertas, reclamos, fallidas, recientes, disputas, delBanco] = await Promise.all([
    admin
      .from("pagos_cuentas_vendedor")
      .select("id, user_id, habilitado_piloto, estado, puede_cobrar, suspendida_motivo, cuenta_externa_id, ventas_protegidas_ok, vinculaciones, actualizada_at")
      .order("actualizada_at", { ascending: false })
      .limit(200),
    admin
      .from("pagos_alertas")
      .select("id, tipo, orden_id, cuenta_id, detalle, creada_at", { count: "exact" })
      .is("atendida_at", null)
      .order("creada_at", { ascending: true })
      .limit(TOPE_ALERTAS),
    admin
      .from("ordenes_reclamos")
      .select("id, orden_id, motivo, descripcion, evidencia, codigo_en_chat, respuesta, responder_hasta, abierto_at")
      .eq("estado", "abierto")
      .order("abierto_at", { ascending: true })
      .limit(100),
    admin.from("ordenes_pago").select(COLUMNAS_ORDEN).eq("estado", "captura_fallida").order("creada_at", { ascending: true }).limit(100),
    admin.from("ordenes_pago").select(COLUMNAS_ORDEN).order("creada_at", { ascending: false }).limit(50),
    admin.from("ordenes_pago").select(COLUMNAS_ORDEN).eq("estado", "en_disputa").order("creada_at", { ascending: true }).limit(100),
    admin.from("pagos_contracargos").select("orden_id, fecha_limite").eq("estado", "abierto").order("fecha_limite", { ascending: true }).limit(100),
  ]);
  // Las que un banco revisa ahora, con su fecha limite. Al reves: si una orden tiene dos, se queda la mas proxima.
  const limiteDelBanco = new Map([...(delBanco.data ?? [])].reverse().map((c) => [c.orden_id, c.fecha_limite]));
  // En disputa sin reclamo abierto: la revisa un banco, se movio fuera de banda
  // o tiene un reembolso sin terminar. Las de reclamo abierto se resuelven en su
  // reclamo.
  const ordenesConReclamo = new Set((reclamos.data ?? []).map((r) => r.orden_id));
  const disputasSinReclamo = ((disputas.data ?? []) as FilaOrden[]).filter((o) => !ordenesConReclamo.has(o.id));

  // Las ordenes de los reclamos abiertos, por si no estan entre las recientes.
  const idsOrdenesReclamo = [...new Set((reclamos.data ?? []).map((r) => r.orden_id))];
  const ordenesReclamo = idsOrdenesReclamo.length
    ? await admin.from("ordenes_pago").select(COLUMNAS_ORDEN).in("id", idsOrdenesReclamo)
    : { data: [] as FilaOrden[], error: null };
  const ordenPorId = new Map<string, FilaOrden>(
    [...((ordenesReclamo.data ?? []) as FilaOrden[]), ...((recientes.data ?? []) as FilaOrden[])].map((o) => [o.id, o]),
  );

  // Nombres visibles de vendedores y partes.
  const idsPersonas = [
    ...new Set(
      [
        ...(cuentas.data ?? []).map((c) => c.user_id),
        ...[...ordenPorId.values(), ...((fallidas.data ?? []) as FilaOrden[]), ...disputasSinReclamo].flatMap((o) => [o.buyer_id, o.seller_id]),
      ].filter((id): id is string => !!id),
    ),
  ];
  const perfiles = idsPersonas.length
    ? await admin.from("profiles").select("id, nombre, es_vendedor, seller_type, nombre_negocio").in("id", idsPersonas)
    : { data: [] };
  const nombrePorId = new Map((perfiles.data ?? []).map((p) => [p.id, publicProfileName(p)]));
  const nombre = (id: string | null) => (id ? (nombrePorId.get(id) ?? `Cuenta ${corto(id)}`) : "Cuenta eliminada");

  // Fotos de los reclamos: bucket privado, firmadas con el cliente de servicio.
  const rutas = (reclamos.data ?? []).flatMap((r) => r.evidencia ?? []);
  const firmas = new Map<string, string>();
  if (rutas.length > 0) {
    const { data } = await admin.storage.from(CHAT_BUCKET).createSignedUrls(rutas, FIRMA_EVIDENCIA_SEGUNDOS);
    for (const firma of data ?? []) if (firma.path && firma.signedUrl) firmas.set(firma.path, firma.signedUrl);
  }

  const filaOrden = (o: FilaOrden) => (
    <>
      <p>
        <strong>{formatearCentavos(o.monto_autorizado)}</strong> · {estado(o.estado)} · {o.clase_plazo === "comida" ? "comida" : "general"}
      </p>
      <p className="text-muted-foreground">
        Comprador: {nombre(o.buyer_id)} · Vendedor: {nombre(o.seller_id)}
      </p>
      <p className="text-muted-foreground">
        Creada {fecha(o.creada_at)} · Apartada {fecha(o.autorizada_at)} · Cobrada {fecha(o.cobrada_at)}
      </p>
      {(o.monto_capturado > 0 || o.monto_reembolsado > 0) && (
        <p className="text-muted-foreground">
          Capturado {formatearCentavos(o.monto_capturado)} · Reembolsado {formatearCentavos(o.monto_reembolsado)}
        </p>
      )}
      <p className="font-mono text-xs text-muted-foreground">Orden {o.id}</p>
    </>
  );

  return (
    <div className="flex flex-1 flex-col space-y-8">
      <div className="space-y-1">
        <h1 className="text-xl font-bold">Pagos</h1>
        <p className="text-sm text-muted-foreground">
          Pago al recibir: vendedores del piloto, alertas, reclamos y cobros fallidos. Cada movimiento pide una nota y la clave de seguridad.
        </p>
        {delBanco.error && <ErrorDeLectura que="qué pagos revisa un banco" />}
      </div>

      <PausaGeneral />

      <Seccion titulo="Alertas abiertas" vacio={!alertas.error && (alertas.data ?? []).length === 0}>
        {alertas.error ? (
          <ErrorDeLectura que="las alertas" />
        ) : (
          <>
            {(alertas.count ?? 0) > TOPE_ALERTAS && (
              <p role="status" className="text-sm font-semibold">
                {`Hay ${alertas.count} alertas abiertas. Aquí ves las ${TOPE_ALERTAS} más antiguas. Atiende estas para ver las demás.`}
              </p>
            )}
            <ul className="space-y-3">
              {(alertas.data ?? []).map((a) => {
                const texto = textoDeAlerta(a.tipo, a.detalle);
                const limite = a.tipo === "contracargo" && a.orden_id ? limiteDelBanco.get(a.orden_id) : null;
                const datos = [...datosDeAlerta(a.detalle), ...(limite ? [`Fecha límite: ${fecha(limite)}`] : [])];
                return (
                  <li key={a.id} className="space-y-2 rounded-lg border p-4 text-sm break-words">
                    <p>
                      <strong>{texto.titulo}</strong> · {fecha(a.creada_at)}
                    </p>
                    <p>{texto.paso}</p>
                    <p>
                      <strong>Qué hacer:</strong> {texto.hacer}
                    </p>
                    {datos.length > 0 && (
                      <ul className="text-muted-foreground">
                        {datos.map((dato) => (
                          <li key={dato}>{dato}</li>
                        ))}
                      </ul>
                    )}
                    <p className="font-mono text-xs text-muted-foreground">
                      {a.orden_id && `Orden ${a.orden_id}`} {a.cuenta_id && `Cuenta ${a.cuenta_id}`}
                    </p>
                    <FormAtenderAlerta alertaId={a.id} />
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Seccion>

      <Seccion titulo="Reclamos abiertos" vacio={!reclamos.error && (reclamos.data ?? []).length === 0}>
        {reclamos.error ? (
          <ErrorDeLectura que="los reclamos" />
        ) : (
          <ul className="space-y-3">
            {(reclamos.data ?? []).map((r) => {
              const orden = ordenPorId.get(r.orden_id);
              return (
                <li key={r.id} className="space-y-2 rounded-lg border p-4 text-sm break-words">
                  <p>
                    <strong>{MOTIVOS[r.motivo] ?? r.motivo}</strong> · abierto {fecha(r.abierto_at)}
                    {r.codigo_en_chat && <span className="ml-2 rounded-full bg-card-2 px-2 py-0.5 text-xs font-semibold text-danger">Código enviado por chat</span>}
                  </p>
                  {orden ? filaOrden(orden) : <p className="text-muted-foreground">No se pudo leer la orden.</p>}
                  {r.descripcion && <p className="whitespace-pre-wrap">{r.descripcion}</p>}
                  {(r.evidencia ?? []).length > 0 && (
                    <p className="flex flex-wrap gap-3">
                      {(r.evidencia ?? []).map((ruta, i) =>
                        firmas.get(ruta) ? (
                          <a key={ruta} href={firmas.get(ruta)} target="_blank" rel="noopener noreferrer" className="text-brand-texto underline">
                            Foto {i + 1}
                          </a>
                        ) : (
                          <span key={ruta} className="text-muted-foreground">Foto {i + 1} no disponible</span>
                        ),
                      )}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap">
                    <strong>Respuesta del vendedor:</strong> {r.respuesta ?? `sin respuesta (plazo ${fecha(r.responder_hasta)})`}
                  </p>
                  {orden?.estado === "en_disputa" && limiteDelBanco.has(orden.id) ? (
                    <DisputaDelBanco limite={limiteDelBanco.get(orden.id)} despues="Podrás resolver el reclamo cuando el banco decida." />
                  ) : (
                    <FormResolverReclamo reclamoId={r.id} />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Seccion>

      <Seccion titulo="Disputas sin reclamo" vacio={!disputas.error && !reclamos.error && disputasSinReclamo.length === 0}>
        {disputas.error || reclamos.error ? (
          <ErrorDeLectura que="las disputas" />
        ) : (
          <ul className="space-y-3">
            {disputasSinReclamo.map((o) => (
              <li key={o.id} className="space-y-2 rounded-lg border p-4 text-sm">
                {filaOrden(o)}
                {limiteDelBanco.has(o.id) ? (
                  <DisputaDelBanco limite={limiteDelBanco.get(o.id)} despues="La orden se actualiza sola cuando el banco decide." />
                ) : (
                  <>
                    <p className="text-muted-foreground">
                      Esta orden sigue en revisión sin un reclamo abierto: el pago se movió por fuera de VICINO o tiene un reembolso sin terminar. Míralo en el procesador antes de decidir.
                    </p>
                    <FormResolverDisputa ordenId={o.id} />
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Seccion>

      <Seccion titulo="Cobros fallidos" vacio={!fallidas.error && (fallidas.data ?? []).length === 0}>
        {fallidas.error ? (
          <ErrorDeLectura que="los cobros fallidos" />
        ) : (
          <ul className="space-y-3">
            {((fallidas.data ?? []) as FilaOrden[]).map((o) => (
              <li key={o.id} className="space-y-2 rounded-lg border p-4 text-sm">
                {filaOrden(o)}
                <FormCapturaFallida ordenId={o.id} />
              </li>
            ))}
          </ul>
        )}
      </Seccion>

      <Seccion titulo="Vendedores del piloto" vacio={false}>
        <FormHabilitarVendedor />
        {cuentas.error ? (
          <ErrorDeLectura que="las cuentas" />
        ) : (
          <ul className="space-y-3">
            {(cuentas.data ?? []).map((c) => (
              <li key={c.id} className="space-y-2 rounded-lg border p-4 text-sm">
                <p>
                  <strong>{nombre(c.user_id)}</strong> · {c.habilitado_piloto ? "en el piloto" : "fuera del piloto"} · {c.estado}
                  {c.puede_cobrar ? " · puede cobrar" : " · no puede cobrar"}
                </p>
                <p className="text-muted-foreground">
                  Cuenta del procesador {c.cuenta_externa_id ? "vinculada" : "sin vincular"} · ventas con tarjeta {c.ventas_protegidas_ok} ·
                  vinculaciones {c.vinculaciones}
                  {c.suspendida_motivo && ` · motivo: ${textoDeDetencion(c.suspendida_motivo)}`}
                </p>
                {c.user_id && <p className="font-mono text-xs text-muted-foreground">Usuario {c.user_id}</p>}
                <p className="font-mono text-xs text-muted-foreground">Cuenta {c.id}</p>
                {c.user_id && c.estado === "suspendida" && <FormReactivarCuenta userId={c.user_id} />}
                {c.user_id && c.cuenta_externa_id && <FormDesvincularCuenta userId={c.user_id} />}
              </li>
            ))}
          </ul>
        )}
      </Seccion>

      <Seccion titulo="Órdenes recientes" vacio={!recientes.error && (recientes.data ?? []).length === 0}>
        {recientes.error ? (
          <ErrorDeLectura que="las órdenes" />
        ) : (
          <ul className="space-y-3">
            {((recientes.data ?? []) as FilaOrden[]).map((o) => (
              <li key={o.id} className="space-y-1 rounded-lg border p-4 text-sm">
                {filaOrden(o)}
              </li>
            ))}
          </ul>
        )}
      </Seccion>
    </div>
  );
}
