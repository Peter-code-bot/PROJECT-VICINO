import { cache } from "react";
import { headers } from "next/headers";
import { formatPrice, publicProfileName } from "@vicino/shared";
import { notFound } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import Image from "next/image";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, paginaRateLimit } from "@/lib/rate-limit";
import { Clock, ImageOff, MessageSquare } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { ReportMenuButton } from "@/components/moderation/report-menu-button";
import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { CerrarSolicitud } from "@/components/solicitudes/cerrar-solicitud";
import { OffersList } from "@/components/solicitudes/offers-list";
import { VolverAPedir } from "@/components/solicitudes/volver-a-pedir";
import { leerEstado } from "@/lib/solicitudes/mis-solicitudes";
import { safeRequestReturn } from "@/lib/solicitudes/request-navigation";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { DemasiadasVisitas } from "@/components/shared/demasiadas-visitas";

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}

export const dynamic = "force-dynamic";

/** La visita, contada una vez por peticion con el limite por IP de las demas paginas publicas, en su propio cubo. */
const contarVisita = cache(async () => enforce(paginaRateLimit, `solicitud:${getClientIp(await headers())}`));

export async function generateMetadata({ params }: Props) {
  if (!(await contarVisita()).ok) return { title: "Solicitud" };
  const { id } = await params;
  const supabase = await createClient();
  const { data } = await supabase
    .from("purchase_requests")
    .select("title")
    .eq("id", id)
    .single();

  return {
    title: data ? `${data.title} — Solicitudes` : "Solicitud",
  };
}

/**
 * Etiquetas de categoria de la solicitud.
 *
 * El fondo opaco y la sombra son suyos y no heredados: la etiqueta se apoya
 * sobre la foto que subio el comprador, y una foto clara (un plato en un mantel
 * blanco es el caso tipico aqui) dejaria el texto ilegible si dependiera del
 * contraste de la imagen.
 */
function EtiquetasCategoria({
  categorias,
}: {
  categorias: ReadonlyArray<{ slug: string; nombre: string }>;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      {categorias.map((cat) => (
        <span
          key={cat.slug}
          className="inline-flex px-2.5 py-1 rounded-lg product-card-tab font-heading font-extrabold text-[9.5px] tracking-[1.4px] uppercase shadow-[0_4px_14px_rgba(0,0,0,0.45)]"
        >
          {cat.nombre}
        </span>
      ))}
    </div>
  );
}

function timeLeft(dateStr: string): string {
  const diff = new Date(dateStr).getTime() - Date.now();
  const hrs = Math.floor(diff / (1000 * 60 * 60));
  if (hrs < 1) return "Menos de 1h";
  if (hrs < 24) return `${hrs}h restantes`;
  const days = Math.floor(hrs / 24);
  return `${days}d restantes`;
}

export default async function SolicitudDetailPage({ params, searchParams }: Props) {
  if (!(await contarVisita()).ok) return <DemasiadasVisitas />;
  const { id } = await params;
  const returnTo = safeRequestReturn((await searchParams).returnTo);
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Fetch the request with buyer profile
  const { data: request, error } = await supabase
    .from("purchase_requests")
    .select(
      `
      id,
      buyer_id,
      title,
      description,
      budget_estimated,
      image_url,
      status,
      expires_at,
      created_at,
      profiles!purchase_requests_buyer_id_fkey (
        nombre,
        avatar_url:foto, es_vendedor, seller_type, nombre_negocio)
    `
    )
    .eq("id", id)
    .single();

  // Solo «no hay tal fila» es un 404: PGRST116 (no existe, o la RLS no la deja
  // ver) y 22P02 (el id de la URL no es un uuid). Cualquier otro error es un
  // fallo de carga: antes acababa tambien en notFound() y, con la red cortada,
  // la persona veia «no existe» una solicitud que sigue ahi.
  if (error && error.code !== "PGRST116" && error.code !== "22P02") {
    throw new Error("No se pudo cargar la solicitud. Intenta de nuevo.");
  }
  if (!request) {
    notFound();
  }

  // Fetch categories for this request
  const { data: categories, error: errorCategorias } = await supabase
    .from("purchase_request_categories")
    .select(
      `
      categories (
        slug,
        nombre
      )
    `
    )
    .eq("request_id", id);
  // Sin ellas pareceria que no tiene, y «Volver a pedir» la publicaria asi.
  if (errorCategorias) throw new Error("No se pudo cargar la solicitud. Intenta de nuevo.");

  // Las ofertas y cuántas son. La base le entrega todas a quien publicó la solicitud, y a
  // los demás solo la suya: ellos ven el número.
  const [{ data: allResponses, error: responsesError }, conteo] = await Promise.all([
    supabase
      .from("request_responses")
      .select(
        `
      id,
      seller_id,
      message_offer,
      price_offer,
      linked_product_id,
      created_at,
      profiles!request_responses_seller_id_fkey (
        nombre,
        avatar_url:foto,
        average_rating,
        reviews_count, es_vendedor, seller_type, nombre_negocio)
    `
      )
      .eq("request_id", id)
      .order("created_at", { ascending: true }),
    supabase.rpc("contar_ofertas", { p_solicitud: id }),
  ]);

  // Si las ofertas no cargan, la solicitud se sigue viendo; lo que no se hace es
  // contar el fallo como «Ofertas (0)».
  if (responsesError) {
    Sentry.captureException(responsesError, { tags: { surface: "solicitud", query: "ofertas" } });
  }
  const responsesFailure = responsesError ? catalogFailure(responsesError) : null;
  if (conteo.error) {
    Sentry.captureException(conteo.error, { tags: { surface: "solicitud", query: "cuantas_ofertas" } });
  }

  const isOwner = user?.id === request.buyer_id;
  // La oferta de una cuenta que ya no se puede ver llega con el perfil vacío, aunque el
  // tipo diga que no. No se enseña, igual que lo suyo en el inicio y en la búsqueda.
  const responses = allResponses?.filter((r) => r.profiles && (isOwner || r.seller_id === user?.id));

  // Check if current user already has an offer
  const userHasOffer =
    user && responses?.some((r) => r.seller_id === user.id);

  // Nulo si no se pudo contar: el título se queda sin número y no se dice que no hay.
  const total = isOwner ? (responses?.length ?? 0) : conteo.data;
  const { abierta: isOpen, comoEsta } = leerEstado(request.status, request.expires_at, new Date());

  const buyerProfile = request.profiles as unknown as {
    nombre: string;
    avatar_url: string | null;
  };

  const catList = (categories ?? [])
    .map((c) => c.categories)
    .filter(Boolean) as Array<{ slug: string; nombre: string }>;

  return (
    <div className="w-full min-h-screen pb-32">
      {/* ─── Top bar ──────────────────────────────────── */}
      <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] md:top-0 z-30 bg-background/80 backdrop-blur-lg border-b border-border/50">
        <div className="flex items-center gap-3 px-4 py-3">
          <BotonRegresar href={returnTo} aria-label="Volver a solicitudes" />
          <h1 className="font-heading text-base font-bold text-foreground truncate">
            Solicitud
          </h1>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {!isOpen && (
              <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">
                {comoEsta}
              </span>
            )}
            {user && !isOwner && (
              <ReportMenuButton
                targetType="purchase_request"
                targetId={request.id}
                targetLabel={request.title}
                ariaLabel="Reportar solicitud"
                className="flex min-h-11 min-w-11 items-center justify-center"
              />
            )}
          </div>
        </div>
      </div>

      {/* ─── Request detail ───────────────────────────── */}
      <div className="px-4 pt-5 max-w-2xl mx-auto">
        {/* Buyer info */}
        <div className="flex items-center gap-3 mb-4">
          <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0">
            {buyerProfile.avatar_url ? (
              <Image
                src={buyerProfile.avatar_url}
                alt={publicProfileName(buyerProfile)}
                width={40}
                height={40}
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="font-semibold text-foreground">
                {inicialDeNombre(publicProfileName(buyerProfile))}
              </span>
            )}
          </div>
          <div>
            <p className="font-medium text-foreground text-sm">
              {publicProfileName(buyerProfile)}
            </p>
            {/* created_at admite NULL en la base. Sin fecha no se pinta la
                linea: formatRelativeTime sobre un nulo daria "Invalid Date"
                justo debajo del nombre del comprador. */}
            {request.created_at && (
              <p className="text-xs text-muted-foreground">
                {formatRelativeTime(request.created_at)}
              </p>
            )}
          </div>
          {isOpen && (
            <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Clock className="h-3 w-3" />
              {timeLeft(request.expires_at)}
            </span>
          )}
        </div>

        {/* Title */}
        <h2 className="font-heading text-2xl font-bold text-foreground mb-2">
          {request.title}
        </h2>

        {/* Description */}
        {request.description && (
          <p className="text-sm text-muted-foreground leading-relaxed mb-4">
            {request.description}
          </p>
        )}

        {/* Imagen con la categoria montada en su esquina inferior derecha.
            El recorte (overflow-hidden) vive en la caja de la imagen y no en
            este contenedor: si este recortara, se comeria justo el trozo de
            etiqueta que sobresale por abajo. */}
        {request.image_url ? (
          <div className="relative mb-6">
            <div className="relative w-full aspect-video rounded-2xl overflow-hidden">
              <FotoPublicacion
                src={request.image_url}
                alt={request.title}
                fill
                className="object-cover"
                sizes="(max-width: 768px) 100vw, 672px"
                hueco={
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-muted text-muted-foreground">
                    <ImageOff className="h-8 w-8 opacity-60" aria-hidden />
                    <span className="text-sm">Foto no disponible</span>
                  </div>
                }
              />
            </div>
            {catList.length > 0 && (
              <div className="absolute -bottom-2.5 right-3 max-w-[calc(100%-1.5rem)]">
                <EtiquetasCategoria categorias={catList} />
              </div>
            )}
          </div>
        ) : (
          catList.length > 0 && (
            // Sin foto no hay esquina sobre la que apoyarse: la etiqueta se
            // queda alineada a la derecha en el mismo sitio del flujo, en vez
            // de posicionarse sobre una caja que no existe.
            <div className="mb-4">
              <EtiquetasCategoria categorias={catList} />
            </div>
          )
        )}

        {/* Presupuesto como texto y en el color principal, no como chip. Un
            cero no es un presupuesto: se pintaria "$0 MXN" cuando lo que pasa
            es que el comprador no puso cifra. El locale va explicito porque
            sin el lo elige el ICU del servidor, que no tiene por que agrupar
            los miles como se espera en Mexico. */}
        {typeof request.budget_estimated === "number" &&
          request.budget_estimated > 0 && (
            <p className="mb-6 font-heading text-base font-semibold text-foreground">
              Presupuesto:{" "}
              <span className="font-bold">
                {formatPrice(request.budget_estimated)} MXN
              </span>
            </p>
          )}

        {/* Divider */}
        <div className="border-t border-border mb-6" />

        {/* ─── Offers section ─────────────────────────── */}
        <div className="mb-4 flex items-center justify-between">
          <h3 id="ofertas-titulo" tabIndex={-1} className="font-heading text-lg font-bold text-foreground inline-flex items-center gap-2">
            <MessageSquare className="h-5 w-5" />
            {responsesFailure || total === null ? "Ofertas" : `Ofertas (${total})`}
          </h3>
          {isOwner && (isOpen
            ? <CerrarSolicitud requestId={request.id} />
            : <VolverAPedir userId={request.buyer_id} solicitud={{ id: request.id, title: request.title, description: request.description, budget_estimated: request.budget_estimated, categories: catList }} />)}
        </div>

        {/* Ya cerrada o vencida la sigue abriendo quien ofertó en ella. */}
        {!isOwner && !isOpen && (
          <p className="mb-4 text-sm text-foreground">
            {request.status === "closed" ? "Esta solicitud ya se cerró." : "Esta solicitud ya venció."}
            {userHasOffer && " Ya no puedes cambiar tu oferta."}
          </p>
        )}

        {responsesFailure ? (
          <CatalogQueryState failure={responsesFailure} section="las ofertas" />
        ) : <OffersList
          requestId={id}
          requestTitle={request.title}
          responses={
            (responses ?? []).map((r) => ({
              ...r,
              profiles: r.profiles as unknown as {
                nombre: string;
                avatar_url: string | null;
                average_rating: number | null;
                reviews_count: number | null;
              },
            }))
          }
          total={total}
          isOwner={isOwner}
          isOpen={isOpen}
          userHasOffer={!!userHasOffer}
          userId={user?.id ?? null}
          volverA={returnTo}
        />}
      </div>
    </div>
  );
}
