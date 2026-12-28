import { publicProfileName } from "@vicino/shared";
import { redirect, notFound } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { PostgrestError } from "@supabase/supabase-js";
import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { PriceDisplay } from "@/components/shared/price-display";
import { priceFallbackLabel } from "@/lib/price-mode";
import Link from "next/link";
import {
  Calendar,
  Clock,
  MapPin,
  ArrowLeft,
  CheckCircle2,
  XCircle,
} from "lucide-react";
import { primaryCategorySlug } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { citaPasada } from "@/lib/citas/pasada";
import { publicacionesDeCitas } from "@/lib/citas/publicaciones";
import { leerUnidadDePrecio } from "@/lib/precio/leer-unidades";
import { partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { posterUrl } from "@/lib/video-thumbnail";
import { UserAvatar } from "@/components/ui/user-avatar";
import { CancelAppointmentButton } from "@/components/appointments/cancel-appointment-button";
import { EscribirButton } from "@/components/appointments/escribir-button";

interface PageProps {
  params: Promise<{ id: string }>;
}

const DIAS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

function fmt12(timeStr: string): string {
  const [hStr, mStr] = timeStr.split(":");
  const h = parseInt(hStr ?? "0", 10);
  const m = mStr ?? "00";
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${ampm}`;
}

export async function generateMetadata() {
  return { title: "Detalle de cita" };
}

export default async function CitaDetailPage({ params }: PageProps) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/citas/${id}`);

  // MP#08 #4 Fase 1B: SELECT del producto incluye product_categories embed
  // (solo slug) para derivar el href via primaryCategorySlug. nombre no
  // necesario porque citas no muestra label de categoria.
  // La resena NO cuelga de la cita, cuelga de una VENTA CONFIRMADA: la pagina
  // /historial/review exige un sale_confirmation en estado completed. Una cita
  // no lo es.
  //
  // Por eso hay que buscar si existe esa venta antes de ofrecer el boton. El
  // enlace anterior iba a /resenar/<producto>, una ruta que NO EXISTE en todo
  // el arbol: 404 seguro para quien terminaba una cita y queria resenar.
  const { data: cita, error } = await supabase
    .from("appointments")
    .select(`
      id, appointment_date, appointment_start, appointment_end,
      status, notes, buyer_id, seller_id, product_id, created_at,
      products_services(id, titulo, imagen_principal, precio, modo_precio, categoria, slug, ubicacion, product_categories(is_primary, categories(slug))),
      buyer:profiles!buyer_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      seller:profiles!seller_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio)
    `)
    .eq("id", id)
    .maybeSingle();

  // 22P02: el id de la direccion no es un uuid. Cualquier otro fallo no quiere
  // decir que la cita no exista.
  if (error && error.code !== "22P02") throw new PostgrestError(error);
  if (!cita) notFound();
  if (cita.buyer_id !== user.id && cita.seller_id !== user.id) notFound();

  const isBuyer = cita.buyer_id === user.id;

  function unwrap<T>(val: T | T[] | null): T | null {
    return Array.isArray(val) ? (val[0] ?? null) : val;
  }

  const otherUser = unwrap(isBuyer ? cita.seller : cita.buyer);
  const product = unwrap(cita.products_services);
  const unidadPromise = product ? leerUnidadDePrecio(supabase, product.id) : null;
  // Si ya no se puede leer, lo que la cita todavia puede decir de ella.
  const oculta = (await publicacionesDeCitas(supabase, [cita])).get(cita.id);
  const ubicacion = product?.ubicacion ?? oculta?.ubicacion;
  const unidad = await unidadPromise;

  const d = new Date(cita.appointment_date + "T12:00:00");
  const fechaCompleta = `${DIAS[d.getDay()]}, ${d.getDate()} de ${MESES[d.getMonth()]} de ${d.getFullYear()}`;
  const horaInicio = fmt12(cita.appointment_start);
  const horaFin = fmt12(cita.appointment_end);

  const [sh, sm] = cita.appointment_start.split(":").map(Number);
  const [eh, em] = cita.appointment_end.split(":").map(Number);
  // La de 23:30 a 00:30 termina al dia siguiente.
  const pasaDeMedianoche = cita.appointment_end <= cita.appointment_start;
  const durationMin = ((eh ?? 0) * 60 + (em ?? 0)) - ((sh ?? 0) * 60 + (sm ?? 0)) + (pasaDeMedianoche ? 24 * 60 : 0);

  const ahora = partesEnPuebla(new Date().toISOString());
  const isPast = citaPasada(cita, ahora);
  const isUpcoming = cita.status === "confirmed" && !isPast;
  // Solo antes de que empiece: despues, cancelAppointment la rechaza.
  const sePuedeCancelar = isUpcoming
    && `${cita.appointment_date} ${cita.appointment_start.slice(0, 5)}` > `${ahora.fecha} ${ahora.hora}`;

  // Con un bloqueo de por medio el chat no acepta mensajes, y una cuenta suspendida
  // no contesta. No se dice cual es: quien bloquea no tiene que quedar expuesto.
  const hayQuePreguntar = isBuyer && isUpcoming && !product && !ubicacion;
  const otraPersona = isBuyer ? cita.seller_id : cita.buyer_id;
  const { data: vetado, error: errorVeto } = await supabase.rpc("autor_vetado_para_mi", { p_autor: otraPersona });
  if (errorVeto) Sentry.captureException(errorVeto, { tags: { surface: "cita", query: "autor_vetado_para_mi" } });
  const sinChat = vetado === true;

  // El destino de "Dejar resena", si es que existe algo que resenar.
  //
  // Se busca cuando la cita ya paso. No se espera a que este «completada»: nada
  // en la app la marca asi, y el boton no salia nunca.
  //
  // Si NO hay venta confirmada, hrefResena queda null y el boton NO se pinta.
  // Es lo honesto: sin venta, /historial/review rebota al historial, asi que
  // ensenar el boton seria prometer algo que no ocurre. El caso normal es real
  // — se agenda una cita y la venta se confirma en el chat despues. Una venta
  // que ya tiene su resena no sirve: se busca la mas nueva que no la tenga.
  let hrefResena: string | null = null;
  if (cita.status === "completed" || (cita.status !== "cancelled" && isPast)) {
    const tipoResena = isBuyer ? "buyer_to_seller" : "seller_to_buyer";
    const { data: ventas, error: errorVentas } = await supabase
      .from("sale_confirmations")
      .select("id, reviews(review_type)")
      .eq("product_id", cita.product_id)
      .eq("buyer_id", cita.buyer_id)
      .eq("seller_id", cita.seller_id)
      .eq("status", "completed")
      .order("completed_at", { ascending: false });
    // El detalle sirve igual sin el boton.
    if (errorVentas) Sentry.captureException(errorVentas, { tags: { surface: "cita", query: "sale_confirmations" } });
    const venta = ventas?.find(({ reviews }) => !reviews.some(({ review_type }) => review_type === tipoResena));
    if (venta) hrefResena = `/historial/review?sale=${venta.id}&type=${tipoResena}`;
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-6">
      <Link
        href="/citas"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground mb-5 transition-colors"
      >
        <ArrowLeft size={16} />
        Volver a mis citas
      </Link>

      <div className="mb-6">
        <h1 className="text-2xl font-heading font-bold text-foreground mb-2">
          Detalle de cita
        </h1>
        <StatusBadge status={cita.status} isPast={isPast} />
      </div>

      <div className="bg-card border border-border rounded-2xl overflow-hidden mb-4">
        {/* Producto — clickeable a su detalle */}
        {product ? (
          <Link
            href={`/${primaryCategorySlug((product as { product_categories?: unknown }).product_categories) ?? product.categoria}/${product.slug}`}
            className="flex items-center gap-3 p-4 hover:bg-muted/40 transition-colors border-b border-border"
          >
            <div className="w-14 h-14 rounded-xl bg-muted overflow-hidden shrink-0 flex items-center justify-center">
              <FotoPublicacion
                src={product.imagen_principal && posterUrl(product.imagen_principal)}
                alt={product.titulo}
                width={56}
                height={56}
                unoptimized
                className="w-full h-full object-cover"
                hueco={<Calendar size={20} className="text-muted-foreground" />}
              />
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-foreground truncate">{product.titulo}</p>
              {/* Antes: si precio era null NO se pintaba nada, y el hueco
                  quedaba mudo justo en la pantalla de una cita, donde el modo
                  suele ser precisamente "reservacion". Ahora se usa el mismo
                  componente que el resto y el fallback lo decide modo_precio.
                  El formateo manual tampoco manejaba un importe invalido. */}
              <PriceDisplay
                amount={product.precio}
                unidad={unidad}
                size="sm"
                className="text-sm font-normal text-muted-foreground"
                fallback={priceFallbackLabel(product.modo_precio)}
              />
              <p className="text-xs text-brand-texto mt-0.5">Ver publicación →</p>
            </div>
          </Link>
        ) : (
          <div className="flex items-center gap-3 p-4 border-b border-border">
            <div className="w-14 h-14 rounded-xl bg-muted flex items-center justify-center shrink-0 opacity-60">
              <Calendar size={20} className="text-muted-foreground" />
            </div>
            <div className="flex-1 min-w-0">
              {oculta && <p className="font-semibold text-foreground truncate">{oculta.titulo}</p>}
              {/* En pausa, oculta o borrada: a quien agendo, la base no le dice cual. */}
              <p className="text-sm text-muted-foreground">
                Esta publicación ya no está visible.
                {hayQuePreguntar && !sinChat && " Escríbele al vendedor para confirmar el lugar."}
                {hayQuePreguntar && sinChat && sePuedeCancelar && " Si no sabes el lugar, puedes cancelar la cita."}
              </p>
            </div>
          </div>
        )}

        {/* Fecha y hora */}
        <div className="p-4 border-b border-border space-y-3">
          <div className="flex items-start gap-3">
            <Calendar size={18} className="text-muted-foreground shrink-0 mt-0.5" />
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Fecha</p>
              <p className="text-foreground font-medium">{fechaCompleta}</p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <Clock size={18} className="text-muted-foreground shrink-0 mt-0.5" />
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Horario</p>
              <p className="text-foreground font-medium">
                {horaInicio} – {horaFin}
                {durationMin > 0 && (
                  <span className="text-xs text-muted-foreground ml-2">
                    ({durationMin} min)
                  </span>
                )}
              </p>
            </div>
          </div>

          {ubicacion && (
            <div className="flex items-start gap-3">
              <MapPin size={18} className="text-muted-foreground shrink-0 mt-0.5" />
              <div>
                <p className="text-xs text-muted-foreground mb-0.5">Ubicación</p>
                <p className="text-foreground font-medium">{ubicacion}</p>
              </div>
            </div>
          )}
        </div>

        {/* Contraparte */}
        {otherUser && (
          <div className="p-4 border-b border-border">
            <p className="text-xs text-muted-foreground mb-2">
              {isBuyer ? "Con" : "Para"}
            </p>
            <Link
              href={`/vendedor/${otherUser.id}`}
              className="flex items-center gap-3 hover:bg-muted/40 -mx-2 px-2 py-1.5 rounded-xl transition-colors"
            >
              <UserAvatar src={otherUser.foto} name={publicProfileName(otherUser)} size="sm" />
              <span className="font-semibold text-foreground">{publicProfileName(otherUser)}</span>
            </Link>
          </div>
        )}

        {/* Notas */}
        {cita.notes && (
          <div className="p-4">
            <p className="text-xs text-muted-foreground mb-1">Notas</p>
            <p className="text-sm text-foreground italic">&ldquo;{cita.notes}&rdquo;</p>
          </div>
        )}
      </div>

      {/* Acciones */}
      <div className="space-y-3">
        {!sinChat && <EscribirButton personaId={otraPersona} />}
        {sePuedeCancelar && <CancelAppointmentButton appointmentId={cita.id} />}

        {hrefResena && (
          <Link
            href={hrefResena}
            className="w-full inline-flex items-center justify-center gap-2 rounded-full py-3 bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition-colors"
          >
            Dejar reseña
          </Link>
        )}
      </div>
    </div>
  );
}

// status admite NULL en la base (tiene DEFAULT, pero el tipo no puede afirmar
// lo que la columna no garantiza). Una cita sin status no esta completada ni
// cancelada: cae sola en el ultimo return, que es "Proxima" o "Pasada" segun
// la fecha — exactamente lo que se pinta hoy para una cita confirmada.
function StatusBadge({ status, isPast }: { status: string | null; isPast: boolean }) {
  if (status === "completed") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-trust/15 text-emerald-trust text-xs font-semibold">
        <CheckCircle2 size={12} />
        Completada
      </span>
    );
  }
  if (status === "cancelled") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-muted text-muted-foreground text-xs font-semibold">
        <XCircle size={12} />
        Cancelada
      </span>
    );
  }
  if (isPast) {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-muted text-muted-foreground text-xs font-semibold">
        <Clock size={12} />
        Pasada
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary/15 text-brand-texto text-xs font-semibold">
      <Calendar size={12} />
      Próxima
    </span>
  );
}
