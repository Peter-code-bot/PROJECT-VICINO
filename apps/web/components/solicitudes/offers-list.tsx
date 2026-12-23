"use client";

import { publicProfileName } from "@vicino/shared";

import { useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { enlaceAlChat } from "@/lib/chat/entrada-chat";
import { createClient } from "@/lib/supabase/client";
import { Star, MessageCircle, Send, Loader2, User } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { cn } from "@/lib/utils";

interface OfferData {
  id: string;
  seller_id: string;
  message_offer: string;
  price_offer: number | null;
  linked_product_id: string | null;
  // La columna admite nulo (tiene DEFAULT now(), asi que en la practica
  // nunca lo es, pero el tipo no puede afirmar lo que la base no garantiza).
  created_at: string | null;
  profiles: {
    nombre: string;
    avatar_url: string | null;
    average_rating: number | null;
    reviews_count: number | null;
  };
}

interface OffersListProps {
  requestId: string;
  responses: OfferData[];
  isOwner: boolean;
  isOpen: boolean;
  userHasOffer: boolean;
  userId: string | null;
}

export function OffersList({
  requestId,
  responses,
  isOwner,
  isOpen,
  userHasOffer,
  userId,
}: OffersListProps) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [message, setMessage] = useState("");
  const [price, setPrice] = useState("");
  const precioRef = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // La lista es la del servidor; aqui solo vive lo recien enviado, mientras no venga en ella.
  const [enviada, setEnviada] = useState<OfferData | null>(null);
  const [tieneOferta, setTieneOferta] = useState(false);
  const ofertas = enviada && !responses.some((offer) => offer.id === enviada.id) ? [...responses, enviada] : responses;
  const yaOferto = userHasOffer || tieneOferta;

  const handleSubmitOffer = async () => {
    if (!message.trim()) {
      setError("Escribe un mensaje con tu oferta");
      return;
    }
    const precio = price ? parseFloat(price) : null;
    // Con «50-» el campo entrega un valor vacio: sin badInput saldria como
    // una oferta sin precio, y una oferta enviada ya no se puede corregir.
    const ilegible = precioRef.current?.validity.badInput ?? false;
    if (ilegible || (precio !== null && (!Number.isFinite(precio) || precio < 0))) {
      setError("Escribe un precio válido, desde $0, o déjalo vacío.");
      return;
    }

    setSubmitting(true);
    setError(null);

    const supabase = createClient();
    // Sin conexion tampoco llega el usuario, aunque su sesion siga abierta.
    const user = await supabase.auth.getUser().then(({ data }) => data.user, () => null);

    if (!user) {
      setError("No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar.");
      setSubmitting(false);
      return;
    }

    const { data: newResponse, error: insertError } = await supabase
      .from("request_responses")
      .insert({
        request_id: requestId,
        seller_id: user.id,
        message_offer: message.trim(),
        price_offer: precio,
      })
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
      .single();

    // Ya habia una oferta suya, quiza de un intento que se quedo sin respuesta.
    const yaHabia = insertError?.code === "23505";

    if (insertError && !yaHabia) {
      if (insertError.code === "23514") {
        setError("Revisa tu oferta: el mensaje admite hasta 1,000 caracteres y el precio no puede ser negativo.");
      } else if (insertError.code === "42501") {
        // Vencida, cerrada o de una cuenta que no puede ofertar: la base
        // contesta lo mismo, asi que el aviso no dice cual.
        setError("No puedes ofertar en esta solicitud.");
      } else if (!insertError.code) {
        // Sin codigo no contesto la base (un corte de red, por ejemplo): pudo guardarse.
        setError("No sabemos si tu oferta se envió. Revisa tu conexión y vuelve a tocar «Enviar»: no saldrá repetida.");
      } else {
        setError("Error al enviar la oferta. Intenta de nuevo.");
      }
      setSubmitting(false);
      return;
    }

    if (newResponse) {
      const mapped: OfferData = {
        ...newResponse,
        profiles: newResponse.profiles as unknown as OfferData["profiles"],
      };
      setEnviada(mapped);
    }

    setTieneOferta(true);
    setShowForm(false);
    setMessage("");
    setPrice("");
    setSubmitting(false);
    if (yaHabia) toast.info("La de ahora no se guardó: ya tenías una oferta en esta solicitud y se queda esa. Revísala en la lista.");
    else toast.success("Oferta enviada");
    // El numero de ofertas del titulo lo pinta el servidor.
    router.refresh();
  };

  return (
    <div className="space-y-4">
      {/* Offers list */}
      {ofertas.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-sm text-muted-foreground">
            Aún no hay ofertas. {isOpen ? "¡Sé el primero!" : ""}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {ofertas.map((offer) => (
            <div
              key={offer.id}
              className="rounded-2xl product-card-custom p-4"
            >
              <div className="flex items-start gap-3">
                {/* Avatar */}
                <Link
                  href={`/vendedor/${offer.seller_id}`}
                  className="h-10 w-10 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0"
                >
                  {offer.profiles.avatar_url ? (
                    <Image
                      src={offer.profiles.avatar_url}
                      alt={publicProfileName(offer.profiles)}
                      width={40}
                      height={40}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <User className="h-5 w-5 text-muted-foreground" />
                  )}
                </Link>

                <div className="flex-1 min-w-0">
                  {/* Seller name + rating */}
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/vendedor/${offer.seller_id}`}
                      className="font-medium text-foreground text-sm hover:underline"
                    >
                      {publicProfileName(offer.profiles)}
                    </Link>
                    {offer.profiles.average_rating != null &&
                      offer.profiles.average_rating > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          {offer.profiles.average_rating.toFixed(1)}
                        </span>
                      )}
                    <span suppressHydrationWarning className="text-xs text-muted-foreground ml-auto">
                      {offer.created_at ? formatRelativeTime(offer.created_at) : null}
                    </span>
                  </div>

                  {/* Price offer */}
                  {offer.price_offer != null && (
                    <span className="inline-flex items-center gap-1 rounded-md px-2 py-1 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)] font-heading font-bold text-sm product-card-tab mt-1">
                      ${offer.price_offer.toLocaleString()} MXN
                    </span>
                  )}

                  {/* Message */}
                  <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">
                    {offer.message_offer}
                  </p>

                  {/* Owner action: Accept + Chat */}
                  {isOwner && isOpen && (
                    <Link
                      {...enlaceAlChat({ vendedorId: offer.seller_id })}
                      data-interaccion-control="aceptar_y_chatear"
                      className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Aceptar y Chatear
                    </Link>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add offer button / form */}
      {isOpen && userId && !isOwner && !yaOferto && (
        <>
          {!showForm ? (
            <button
              type="button"
              onClick={() => setShowForm(true)}
              data-interaccion-control="abrir_oferta"
              className="w-full rounded-xl border border-border py-3 text-sm font-semibold text-foreground transition-colors hover:bg-muted flex items-center justify-center gap-2"
            >
              <Send className="h-4 w-4" />
              Agregar mi Oferta
            </button>
          ) : (
            <div className="rounded-2xl bg-card border border-border/50 p-4 space-y-3">
              <h4 className="font-medium text-foreground text-sm">
                Tu oferta
              </h4>

              {/* Price */}
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                  $
                </span>
                <input
                  ref={precioRef}
                  type="number"
                  inputMode="numeric"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="Precio (opcional)"
                  className="w-full rounded-xl bg-background border border-input pl-7 pr-16 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-2 focus:ring-primary/20"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                  MXN
                </span>
              </div>

              {/* Message */}
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Describe tu oferta..."
                maxLength={1000}
                rows={3}
                className="w-full rounded-xl bg-background border border-input px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-2 focus:ring-primary/20 resize-none"
              />

              {error && (
                <p className="text-xs text-destructive font-medium">{error}</p>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowForm(false);
                    setError(null);
                  }}
                  // Ya enviándose no se cancela nada: solo escondía el aviso si fallaba.
                  disabled={submitting}
                  className="flex-1 rounded-xl border border-border py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleSubmitOffer}
                  disabled={submitting}
                  data-interaccion-control="enviar_oferta"
                  className="flex-1 rounded-xl bg-primary py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      Enviar
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Login prompt */}
      {isOpen && !userId && (
        <Link
          // /solicitudes no existe como ruta: la carpeta solo tiene [id]. El
          // enlace anterior mandaba a un 404 justo despues de iniciar sesion.
          // Se vuelve a ESTA solicitud, que ademas es donde el usuario estaba.
          href={`/login?next=${encodeURIComponent(`/solicitudes/${requestId}`)}`}
          className="block w-full rounded-xl border border-border py-3 text-center text-sm font-semibold text-foreground transition-colors hover:bg-muted"
        >
          Inicia sesión para hacer una oferta
        </Link>
      )}
    </div>
  );
}
