"use client";

import { formatPrice, publicProfileName } from "@vicino/shared";

import { useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmarDialog } from "@/components/comunidades/confirmar-dialog";
import { conTope } from "@/lib/auth/con-tope";
import { enlaceAlChat } from "@/lib/chat/entrada-chat";
import { cortarTexto } from "@/lib/cortar-texto";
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

const TOPE_MS = 10_000;

const COLUMNAS = `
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
      `;

/** Sin respuesta a tiempo queda como un corte de red: un error sin código, que no dice si se hizo. */
const sinRespuesta = () => ({ data: null, error: { code: "" } });

/** Lo que «Escribirle» deja en la caja del chat: qué solicitud y cuál de sus ofertas. */
function mensajeSobreLaOferta(solicitud: string, { price_offer, message_offer }: OfferData): string {
  const dicho = message_offer.replace(/\s+/g, " ").trim();
  const corto = cortarTexto(dicho, 60);
  const oferta = price_offer != null
    ? `de ${formatPrice(price_offer)} MXN`
    : `«${corto}${corto === dicho ? "" : "…"}»`;
  return `Hola, vi tu oferta ${oferta} en mi solicitud «${solicitud}» y me interesa.`;
}

interface OffersListProps {
  requestId: string;
  requestTitle: string;
  /** Las que puede leer quien la abre: todas si publicó la solicitud; si no, solo la suya. */
  responses: OfferData[];
  /** Cuántas hay en total. Nulo si no se pudo contar. */
  total: number | null;
  isOwner: boolean;
  isOpen: boolean;
  userHasOffer: boolean;
  userId: string | null;
  /** A dónde ir si al quitar la oferta ya no se puede abrir la solicitud. */
  volverA: string;
}

export function OffersList({
  requestId,
  requestTitle,
  responses,
  total,
  isOwner,
  isOpen,
  userHasOffer,
  userId,
  volverA,
}: OffersListProps) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [message, setMessage] = useState("");
  const [price, setPrice] = useState("");
  const precioRef = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [porEditar, setPorEditar] = useState<string | null>(null);
  const [porQuitar, setPorQuitar] = useState<string | null>(null);
  const [quitando, setQuitando] = useState(false);
  // La lista es la del servidor; aqui solo vive lo recien enviado, guardado o quitado, mientras
  // no venga en ella. `sobre` es la lista que habia al guardar: con otra, manda el servidor.
  const [guardada, setGuardada] = useState<{ oferta: OfferData; sobre: OfferData[] } | null>(null);
  const [quitada, setQuitada] = useState<string | null>(null);
  const [tieneOferta, setTieneOferta] = useState(false);
  const enLista = responses.some((offer) => offer.id === guardada?.oferta.id);
  const ofertas = (guardada && !enLista ? [...responses, guardada.oferta] : responses)
    .map((offer) => (guardada?.sobre === responses && offer.id === guardada.oferta.id ? guardada.oferta : offer))
    .filter((offer) => offer.id !== quitada);
  // Si al actualizar la página la oferta ya no viene, el formulario vuelve a ser el de una nueva.
  const editando = ofertas.some((offer) => offer.id === porEditar) ? porEditar : null;
  const yaOferto = tieneOferta || (userHasOffer && !responses.some((offer) => offer.id === quitada));

  const cerrarFormulario = () => {
    setShowForm(false);
    setPorEditar(null);
    setError(null);
  };

  const editar = (offer: OfferData) => {
    setPorEditar(offer.id);
    setMessage(offer.message_offer);
    setPrice(offer.price_offer?.toString() ?? "");
    setError(null);
  };

  const quitar = async () => {
    if (!porQuitar) return;
    setQuitando(true);
    const { data, error: fallo } = await conTope(
      Promise.resolve(createClient().from("request_responses").delete().eq("id", porQuitar).select("id")),
      TOPE_MS,
    ).catch(sinRespuesta);
    setQuitando(false);
    setPorQuitar(null);
    if (fallo) {
      toast.error(fallo.code
        ? "No pudimos quitar tu oferta. Intenta de nuevo."
        : "No sabemos si tu oferta se quitó. Revisa tu conexión y vuelve a intentarlo.");
      return;
    }
    // Tambien si la base ya no la tenia: la recien enviada seguiria en la lista sin existir.
    setGuardada(null);
    setTieneOferta(false);
    if (data?.length) {
      setQuitada(porQuitar);
      toast.success("Oferta quitada");
    } else {
      toast.info(isOpen ? "No encontramos tu oferta. Actualizamos la lista." : "No encontramos tu oferta.");
    }
    // Ya cerrada, solo la abren su dueño y quien tiene una oferta en ella: actualizarla sin la suya diría que no existe.
    if (isOpen) router.refresh();
    else router.replace(volverA);
  };

  const handleSubmitOffer = async () => {
    if (!message.trim()) {
      setError("Escribe un mensaje con tu oferta");
      return;
    }
    const precio = price ? parseFloat(price) : null;
    // Con «50-» el campo entrega un valor vacio: sin badInput saldria como
    // una oferta sin precio.
    const ilegible = precioRef.current?.validity.badInput ?? false;
    if (ilegible || (precio !== null && (!Number.isFinite(precio) || precio < 0))) {
      setError("Escribe un precio válido, desde $0, o déjalo vacío.");
      return;
    }

    setSubmitting(true);
    setError(null);

    const supabase = createClient();
    // Sin conexion tampoco llega el usuario, aunque su sesion siga abierta.
    const user = await conTope(supabase.auth.getUser(), TOPE_MS).then(({ data }) => data.user, () => null);

    if (!user) {
      setError("No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar.");
      setSubmitting(false);
      return;
    }

    const oferta = { message_offer: message.trim(), price_offer: precio };
    const tabla = supabase.from("request_responses");
    const escritura = editando
      ? tabla.update(oferta).eq("id", editando)
      : tabla.insert({ request_id: requestId, seller_id: user.id, ...oferta });
    const { data: newResponse, error: insertError } = await conTope(
      Promise.resolve(escritura.select(COLUMNAS).single()),
      TOPE_MS,
    ).catch(sinRespuesta);

    // Ya habia una oferta suya, quiza de un intento que se quedo sin respuesta.
    const yaHabia = insertError?.code === "23505";

    if (insertError && !yaHabia) {
      if (insertError.code === "23514") {
        setError("Revisa tu oferta: el mensaje admite hasta 1,000 caracteres y el precio no puede ser negativo.");
      } else if (insertError.code === "42501") {
        // Vencida, cerrada o de una cuenta que no puede ofertar: la base
        // contesta lo mismo, asi que el aviso no dice cual.
        setError(editando ? "Ya no puedes cambiar tu oferta en esta solicitud." : "No puedes ofertar en esta solicitud.");
      } else if (insertError.code === "PGRST116") {
        setError("Tu oferta ya no está en esta solicitud.");
      } else if (!insertError.code) {
        // Sin codigo no contesto la base (un corte de red, por ejemplo): pudo guardarse.
        setError(editando
          ? "No sabemos si tu oferta se guardó. Revisa tu conexión y vuelve a tocar «Guardar»."
          : "No sabemos si tu oferta se envió. Revisa tu conexión y vuelve a tocar «Enviar»: no saldrá repetida.");
      } else {
        setError(editando ? "No pudimos guardar tu oferta. Intenta de nuevo." : "Error al enviar la oferta. Intenta de nuevo.");
      }
      setSubmitting(false);
      return;
    }

    if (newResponse) {
      const mapped: OfferData = {
        ...newResponse,
        profiles: newResponse.profiles as unknown as OfferData["profiles"],
      };
      setGuardada({ oferta: mapped, sobre: responses });
    }

    setTieneOferta(true);
    cerrarFormulario();
    setMessage("");
    setPrice("");
    setSubmitting(false);
    if (yaHabia) toast.info("La de ahora no se guardó: ya tenías una oferta en esta solicitud y se queda esa. Revísala en la lista.");
    else toast.success(editando ? "Oferta actualizada" : "Oferta enviada");
    // El numero de ofertas del titulo lo pinta el servidor.
    router.refresh();
  };

  const formulario = (
    <div className="rounded-2xl bg-card border border-border/50 p-4 space-y-3">
      <h4 className="font-medium text-foreground text-sm">
        {editando ? "Edita tu oferta" : "Tu oferta"}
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
        // Al editar, el formulario se lleva la tarjeta con el boton que tenia el foco.
        autoFocus={editando !== null}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder="Describe tu oferta..."
        maxLength={1000}
        rows={3}
        className="w-full rounded-xl bg-background border border-input px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/50 outline-none focus:ring-2 focus:ring-primary/20 resize-none"
      />

      {error && (
        <p role="alert" className="text-xs text-destructive font-medium">{error}</p>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => {
            cerrarFormulario();
            // Lo que decía la oferta editada no es el borrador de otra.
            if (editando) {
              setMessage("");
              setPrice("");
            }
          }}
          // Ya enviándose no se cancela nada: solo escondía el aviso si fallaba.
          disabled={submitting}
          className="min-h-11 flex-1 rounded-xl border border-border py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={handleSubmitOffer}
          disabled={submitting}
          data-interaccion-control={editando ? undefined : "enviar_oferta"}
          className="min-h-11 flex-1 rounded-xl bg-primary py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-1.5"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {editando ? "Guardando…" : "Enviando…"}
            </>
          ) : (
            <>
              <Send className="h-3.5 w-3.5" />
              {editando ? "Guardar" : "Enviar"}
            </>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Offers list */}
      {ofertas.length === 0 ? total === 0 && (
        <div className="py-10 text-center">
          <p className="text-sm text-muted-foreground">
            Aún no hay ofertas. {isOpen && !isOwner ? "¡Sé el primero!" : ""}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {ofertas.map((offer) => isOpen && offer.id === editando ? <div key={offer.id}>{formulario}</div> : (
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
                      {formatPrice(offer.price_offer)} MXN
                    </span>
                  )}

                  {/* Message */}
                  <p className="text-sm text-muted-foreground mt-1.5 leading-relaxed">
                    {offer.message_offer}
                  </p>

                  {/* Owner action: chat con el mensaje ya escrito. También cerrada: cerrarla no se deshace. */}
                  {isOwner && (
                    <Link
                      {...enlaceAlChat({ vendedorId: offer.seller_id, texto: mensajeSobreLaOferta(requestTitle, offer) })}
                      data-interaccion-control="aceptar_y_chatear"
                      className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      Escribirle
                    </Link>
                  )}

                  {/* Mi oferta. Cerrada la solicitud, la base ya no deja cambiarla, solo quitarla. */}
                  {offer.seller_id === userId && (
                    <div className="mt-2 flex gap-2">
                      {isOpen && (
                        <button
                          type="button"
                          onClick={() => editar(offer)}
                          className="min-h-11 rounded-xl border border-border px-4 text-xs font-semibold text-foreground transition-colors hover:bg-muted"
                        >
                          Editar
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setPorQuitar(offer.id)}
                        className="min-h-11 rounded-xl border border-border px-4 text-xs font-semibold text-destructive transition-colors hover:bg-muted"
                      >
                        Quitar
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {!isOwner && (
        <p className="text-center text-sm text-muted-foreground">
          Cada oferta solo la ven quien la hizo y quien publicó la solicitud.
        </p>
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
            formulario
          )}
        </>
      )}

      <ConfirmarDialog
        open={porQuitar !== null}
        onOpenChange={(abierto) => { if (!abierto) setPorQuitar(null); }}
        titulo="¿Quitar tu oferta?"
        cuerpo={isOpen ? "Quien publicó la solicitud ya no la verá." : "Quien publicó la solicitud ya no la verá, y tú ya no podrás abrir esta solicitud."}
        confirmar="Quitar"
        peligroso
        pendiente={quitando}
        onConfirmar={quitar}
      />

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
