"use client";

import { publicProfileName } from "@vicino/shared";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Camera, Send, Loader2, ImagePlus, X } from "lucide-react";
import { Button, Glass } from "glisse";
import { cn } from "@/lib/utils";
import { COMMUNITY_POST_MAX } from "@vicino/shared";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { UserAvatar } from "@/components/ui/user-avatar";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";
import { cortarTexto } from "@/lib/cortar-texto";
import { descartarFotosDeComunidad } from "@/lib/comunidades/descartar-fotos";
import { mensajeDeSubida, type TextosDeSubida } from "@/lib/comunidades/fallo-de-subida";
import { leerBorradorMuro, recordarBorradorMuro } from "@/lib/comunidades/borrador-muro";
import { nuevoUuid } from "@/lib/nuevo-uuid";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { createClient } from "@/lib/supabase/client";
import {
  admitirImagenes,
  MAX_IMAGENES_POR_PUBLICACION,
  subirImagenesComunidad,
} from "@/lib/comunidades/media";

/** Lo que el composer entrega ya resuelto: texto recortado y rutas subidas. */
export interface EnvioDeMuro {
  texto: string;
  /** Rutas del bucket community-media. Vacio si no se eligio ninguna imagen. */
  imagenes: string[];
  /** La misma mientras se repita el mismo envio: la base no lo publica dos veces. */
  clave: string;
}

interface PostComposerProps {
  placeholder: string;
  /**
   * uuid de la comunidad donde se publica, y uuid de quien escribe. Los dos
   * hacen falta AQUI y no solo en el servidor porque la ruta del bucket es
   * <comunidad>/<autor>/<archivo> y las policies de storage la comparan contra
   * auth.uid() y contra la pertenencia: construirla mal no da un error de
   * validacion, da un 403 al subir.
   */
  communityId: string;
  autorId: string;
  /** La publicación que se comenta. Sin ella se escribe en el muro: es donde queda guardado el borrador. */
  hiloId?: string;
  /** Devuelve un error legible o null si se envio. */
  onEnviar: (envio: EnvioDeMuro) => Promise<string | null>;
  autor?: { nombre: string; foto: string | null } | null;
  /** Compacto: una linea que crece, para el hilo (molde: chat-window). */
  compacto?: boolean;
  etiquetaBoton?: string;
  accionInteraccion: "publicar_post_comunidad" | "comentar_comunidad";
  className?: string;
}

type Fase = "libre" | "subiendo" | "enviando";

/** Como termino un envio: por que no salio, o lo que se publico. */
type Final = { fallo: string } | { publicado: EnvioDeMuro };

/** Lo que se mando desde esta pagina y sigue en camino, por muro o hilo: salir de la pantalla no lo detiene. */
const enCamino = new Map<string, Promise<Final>>();

const SI_NO_SUBEN: TextosDeSubida = {
  noAbre: "Una de las imágenes no se pudo abrir. Puede estar dañada o no ser una imagen; elige otra.",
  sinRed: "No se pudieron subir las imágenes: revisa tu conexión e inténtalo de nuevo.",
  pesa: "Una de las imágenes pesa demasiado para subirse. Elige otra más ligera.",
  otro: "No se pudieron subir las imágenes. Vuelve a intentarlo.",
};

/** La llamada se corto: no se sabe si llego. Repetirla igual no hace daño; cambiarla publicaria otra. */
const SIN_CONFIRMAR =
  "No sabemos si se envió. Revisa tu conexión y vuelve a intentarlo sin cambiar nada: si ya se publicó, no saldrá dos veces.";

/** Lo ya subido para ESTE conjunto de archivos, identificado por referencia. */
interface SubidaHecha {
  files: File[];
  rutas: string[];
  /** Se mandaron y no se sabe si se publicaron: borrarlas romperia una publicacion que quiza ya se ve. */
  quizaPublicadas?: boolean;
}

/**
 * Cuadro de texto + imagenes + boton, comun al muro y al hilo. Mantiene el
 * texto Y las imagenes elegidas si el envio falla, para que reintentar cueste
 * un toque y no volver a escribir ni a buscar las fotos en la galeria.
 */
export function PostComposer({
  placeholder,
  communityId,
  autorId,
  hiloId,
  onEnviar,
  autor,
  compacto = false,
  etiquetaBoton = "Publicar",
  accionInteraccion,
  className,
}: PostComposerProps) {
  const [texto, setTexto] = useState("");
  const [imagenes, setImagenes] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [fase, setFase] = useState<Fase>("libre");
  const [error, setError] = useState<string | null>(null);
  /** El aviso de lo que paso con un borrador o un envio de antes, hasta que se sigue escribiendo. */
  const [recuperado, setRecuperado] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Lo que se subio en un intento que luego fallo al publicar. Sin esto, cada
  // reintento sube otra copia de las mismas fotos y deja la anterior huerfana.
  const subidaRef = useRef<SubidaHecha | null>(null);
  // El ultimo envio sin confirmar. Repetir el mismo contenido lleva la misma clave.
  const intentoRef = useRef<{ contenido: string; clave: string } | null>(null);
  const enviandoRef = useRef(false);
  const lugar = JSON.stringify([communityId, autorId, hiloId ?? null]);
  const onEnviarRef = useRef(onEnviar);
  useEffect(() => { onEnviarRef.current = onEnviar; });

  /* eslint-disable react-hooks/set-state-in-effect -- sessionStorage solo existe en el navegador: leerlo al pintar descuadraria la hidratacion */
  useEffect(() => {
    /** Pone en el cuadro lo que quedo guardado. */
    const poner = () => {
      const previo = leerBorradorMuro({ communityId, userId: autorId, hiloId: hiloId ?? null });
      if (previo) {
        intentoRef.current = previo.intento;
        setTexto(previo.texto);
      }
      return previo;
    };
    const ofrecer = () => {
      const previo = poner();
      if (previo) setRecuperado(`Recuperamos lo que estabas escribiendo.${previo.fotos ? " Vuelve a elegir las fotos." : ""}`);
    };
    const envio = enCamino.get(lugar);
    if (!envio) return ofrecer();
    // Se mando, se salio de aqui y se regreso antes de que terminara: ofrecerlo ya seria publicarlo dos veces.
    let sigueAqui = true;
    poner();
    setFase("enviando");
    void envio.then(async (final) => {
      if (!sigueAqui) return;
      if ("fallo" in final) {
        ofrecer();
        setError(final.fallo);
      } else {
        intentoRef.current = null;
        setTexto("");
        // Con la misma clave la base contesta con lo que ya guardo: es para que se vea en esta pantalla.
        const seVe = await onEnviarRef.current(final.publicado).then((fallo) => fallo === null, () => false);
        if (!seVe) setRecuperado("Ya se publicó. Actualiza la página para verlo.");
      }
      setFase("libre");
    });
    return () => { sigueAqui = false; };
  }, [communityId, autorId, hiloId, lugar]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function recordar(siguiente: string | null, fotos: boolean) {
    recordarBorradorMuro(
      { communityId, userId: autorId, hiloId: hiloId ?? null },
      siguiente === null ? null : { texto: siguiente, fotos, intento: intentoRef.current },
    );
  }

  useEffect(() => {
    const urls = imagenes.map((f) => URL.createObjectURL(f));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- los object URL exigen el File en mano y revocarse al desmontar
    setPreviews(urls);
    // Cada objectURL retiene el archivo en memoria hasta que se revoca. Eligiendo
    // y descartando fotos varias veces, no revocarlas es una fuga que crece con
    // el uso.
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [imagenes]);

  const ocupado = fase !== "libre";
  const recortado = texto.trim();
  const hayAlgo = recortado.length > 0 || imagenes.length > 0;
  const listo = hayAlgo && recortado.length <= COMMUNITY_POST_MAX && !ocupado;
  const huecoDeImagenes = MAX_IMAGENES_POR_PUBLICACION - imagenes.length;

  /**
   * Cambiar la seleccion invalida lo que ya se hubiera subido en un intento
   * anterior: esas rutas ya no las va a referenciar nadie, asi que se borran en
   * el momento en vez de quedarse en el bucket para siempre. Salvo que quiza se
   * publicaran.
   */
  function fijarImagenes(siguientes: File[], aviso: string) {
    const previa = subidaRef.current;
    subidaRef.current = null;
    setImagenes(siguientes);
    setError(aviso === "" ? null : aviso);
    setRecuperado(null);
    recordar(texto, siguientes.length > 0);
    if (previa && !previa.quizaPublicadas) void descartarFotosDeComunidad(previa.rutas);
  }

  function conservarSubida() {
    if (subidaRef.current) subidaRef.current = { ...subidaRef.current, quizaPublicadas: true };
  }

  function elegir(nuevas: File[]) {
    const { imagenes: siguientes, aviso } = admitirImagenes(imagenes, nuevas);
    fijarImagenes(siguientes, aviso);
  }

  /**
   * Se quita por IDENTIDAD del archivo y no por indice: los object URL se
   * recalculan en un efecto, asi que durante un frame la tira pintada y la
   * lista real pueden no coincidir, y un indice de esa tira borraria otra foto.
   */
  function quitar(file: File) {
    fijarImagenes(
      imagenes.filter((f) => f !== file),
      "",
    );
  }

  async function enviar() {
    // El cerrojo va en una ref y no en `fase`: dos toques seguidos dentro del
    // mismo lote de React leen el mismo `listo` de antes del repintado, y eso
    // son dos publicaciones -- que ademas gastan dos de las diez de 24 horas.
    if (!listo || enviandoRef.current) return;
    enviandoRef.current = true;
    setError(null);
    setRecuperado(null);
    const envio = mandar(imagenes);
    enCamino.set(lugar, envio);
    const final = await envio;
    enCamino.delete(lugar);
    if ("fallo" in final) setError(final.fallo);
    setFase("libre");
    enviandoRef.current = false;
  }

  /** Sube las fotos y publica. Nunca lanza. */
  async function mandar(elegidas: File[]): Promise<Final> {
    try {
      let rutas: string[] = [];
      if (elegidas.length > 0) {
        const previa = subidaRef.current;
        if (previa && previa.files === elegidas) {
          // Mismo conjunto de archivos que el intento anterior: ya estan arriba.
          rutas = previa.rutas;
        } else {
          setFase("subiendo");
          try {
            rutas = await subirImagenesComunidad(createClient(), communityId, autorId, elegidas, descartarFotosDeComunidad);
            subidaRef.current = { files: elegidas, rutas };
          } catch (fallo) {
            return { fallo: await mensajeDeSubida(fallo, SI_NO_SUBEN, { action: "subirFotosDelMuro" }) };
          }
        }
      }

      setFase("enviando");
      const contenido = JSON.stringify([recortado, rutas]);
      if (intentoRef.current?.contenido !== contenido) intentoRef.current = { contenido, clave: nuevoUuid() };
      recordar(texto, elegidas.length > 0);
      const publicado: EnvioDeMuro = { texto: recortado, imagenes: rutas, clave: intentoRef.current.clave };
      const fallo = await onEnviar(publicado);
      if (fallo) {
        // Ni el texto ni las imagenes se pierden: el siguiente toque reintenta
        // con las mismas rutas, sin volver a subir nada.
        // El generico es lo que contesta la accion cuando ella tampoco lo sabe.
        if (fallo === MENSAJE_GENERICO) conservarSubida();
        return { fallo };
      }
      intentoRef.current = null;
      subidaRef.current = null;
      recordar(null, false);
      setTexto("");
      setImagenes([]);
      return { publicado };
    } catch (error) {
      conservarSubida();
      return { fallo: avisoDeCorte(error, SIN_CONFIRMAR) };
    }
  }

  const etiquetaImagenes =
    huecoDeImagenes <= 0
      ? `Máximo ${MAX_IMAGENES_POR_PUBLICACION} imágenes`
      : "Añadir imágenes";

  // El input va apilado detras del boton y no en display:none, para que siga
  // siendo alcanzable por teclado y por los lectores de pantalla.
  const inputImagenes = (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      multiple
      className="sr-only"
      onChange={(e) => {
        const elegidas = Array.from(e.target.files ?? []);
        // Se limpia el valor SIEMPRE: sin esto, volver a elegir exactamente el
        // mismo archivo no dispara onChange y parece que la app se colgo.
        e.target.value = "";
        if (elegidas.length > 0) elegir(elegidas);
      }}
    />
  );

  const botonImagenes = (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={ocupado || huecoDeImagenes <= 0}
        aria-label={etiquetaImagenes}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[color:var(--fg-muted)] transition-colors hover:bg-[color:var(--card-2)] hover:text-[color:var(--fg)] disabled:opacity-40"
      >
        <ImagePlus className="h-[18px] w-[18px]" aria-hidden="true" />
      </button>
      {inputImagenes}
    </>
  );

  const botonEnviar = (icono: React.ReactNode) =>
    ocupado ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : icono;

  const areaDeTexto = (
    <textarea
      value={texto}
      onChange={(e) => {
        const siguiente = cortarTexto(e.target.value, COMMUNITY_POST_MAX);
        setTexto(siguiente);
        setRecuperado(null);
        recordar(siguiente, imagenes.length > 0);
      }}
      onKeyDown={(e) => {
        // Enter con Ctrl/Cmd envia; Enter solo hace salto de linea, como
        // en cualquier muro. En el hilo compacto, Enter envia y Shift+Enter
        // hace el salto, como en el chat.
        const enviaConEnter = compacto ? !e.shiftKey : e.ctrlKey || e.metaKey;
        if (e.key === "Enter" && enviaConEnter) {
          e.preventDefault();
          void enviar();
        }
      }}
      placeholder={placeholder}
      rows={compacto ? 1 : 3}
      maxLength={COMMUNITY_POST_MAX}
      disabled={ocupado}
      aria-label={placeholder}
      className={cn(
        "min-w-0 flex-1 resize-none bg-transparent text-sm text-[color:var(--fg)] outline-none placeholder:text-[color:var(--fg-dim)] disabled:opacity-60",
        compacto ? "max-h-32 py-2" : "min-h-[72px]",
      )}
    />
  );

  const miniaturas = imagenes.length > 0 && (
    <ul className={cn("flex gap-2 overflow-x-auto", !compacto && "mt-3")}>
      {imagenes.map((file, i) => {
        // El hueco se pinta gris hasta que el efecto crea el object URL:
        // asi la tira no cambia de alto al aparecer la miniatura.
        const url = previews[i];
        return (
          <li
            key={`${file.name}-${file.size}-${file.lastModified}-${i}`}
            className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-[color:var(--card-2)]"
          >
            {/* <img> y no next/image: es un object URL local del navegador,
                que el optimizador del servidor no puede ni pedir. */}
            {url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={url}
                alt={`Imagen ${i + 1} por publicar`}
                className="h-full w-full object-cover"
              />
            )}
            <button
              type="button"
              onClick={() => quitar(file)}
              disabled={ocupado}
              aria-label={`Quitar la imagen ${i + 1}`}
              className="absolute right-0 top-0 rounded-bl-lg bg-[color:var(--fg)]/80 p-1 text-[color:var(--bg)] disabled:opacity-40"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );

  // Las dos esperas se dicen por separado: "subiendo" puede tardar en un
  // dato movil y sin decirlo parece que el boton no hizo nada. En el hilo
  // compacto flotan sobre el contenido: van en una pastilla para leerse.
  const pastilla = compacto
    ? "w-fit rounded-xl bg-[color:var(--card)] px-3 py-1.5 shadow-[var(--shadow-sm)]"
    : undefined;
  const avisos = (
    <>
      {recuperado && (
        <p role="status" className={cn("text-xs text-[color:var(--fg-muted)]", pastilla)}>
          {recuperado}
        </p>
      )}
      {ocupado && (
        <p role="status" aria-live="polite" className={cn("text-xs text-[color:var(--fg-muted)]", pastilla)}>
          {fase === "subiendo" ? "Subiendo imágenes…" : "Publicando…"}
        </p>
      )}
      {error && (
        <div className={cn("space-y-2", pastilla)}>
          <p role="status" aria-live="polite" className="text-xs font-medium text-destructive">
            {error}
          </p>
          <BotonActualizar mensaje={error} />
        </div>
      )}
    </>
  );

  if (compacto) {
    // «iOS 26 Flotante» (spec Liquid Glass de Javier, elemento 9), la misma
    // receta que el composer del chat: el boton de imagenes en su circulo de
    // vidrio y, aparte, la capsula de escribir con el enviar (flecha arriba)
    // dentro. Sin fondo propio: entre los dos se ve el hilo.
    return (
      <div className={cn("space-y-2", className)}>
        {miniaturas}
        <div className="flex items-end gap-2">
          <Button
            onClick={() => inputRef.current?.click()}
            disabled={ocupado || huecoDeImagenes <= 0}
            aria-label={etiquetaImagenes}
            icon={<Camera aria-hidden="true" strokeWidth={2.2} />}
            className="boton-vidrio-44 shrink-0"
          />
          {inputImagenes}
          <Glass className="flex min-h-11 min-w-0 flex-1 items-end gap-1 rounded-[22px] py-1 pl-4 pr-1">
            {areaDeTexto}
            <button
              type="button"
              onClick={() => void enviar()}
              data-interaccion-control={accionInteraccion}
              disabled={!listo}
              aria-label={etiquetaBoton}
              // Tinta del vidrio, no el verde de marca: nada de verde dentro
              // de la capsula (guardrail de la spec).
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--vidrio-tinta)] text-[color:var(--bg)] transition-opacity active:opacity-80 disabled:opacity-30"
            >
              {botonEnviar(<ArrowUp className="h-[18px] w-[18px]" strokeWidth={2.6} aria-hidden="true" />)}
            </button>
          </Glass>
        </div>
        {avisos}
      </div>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      <div className="rounded-2xl bg-[color:var(--card)] p-3 shadow-[inset_0_0_0_1px_var(--border)] transition-shadow focus-within:shadow-[inset_0_0_0_1px_var(--brand-hi)]">
        <div className="flex items-start gap-3">
          {autor && <UserAvatar src={autor.foto} name={publicProfileName(autor)} size="sm" />}
          {areaDeTexto}
        </div>
        {miniaturas}
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1">
          {botonImagenes}
          <span className="text-xs text-[color:var(--fg-dim)]">
            {texto.length}/{COMMUNITY_POST_MAX}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void enviar()}
          data-interaccion-control={accionInteraccion}
          disabled={!listo}
          className="inline-flex h-9 items-center gap-2 rounded-full bg-[color:var(--brand)] px-4 text-[13px] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)] active:scale-[0.97] disabled:opacity-40 disabled:shadow-none"
        >
          {botonEnviar(<Send className="h-4 w-4" aria-hidden="true" />)}
          {etiquetaBoton}
        </button>
      </div>

      {avisos}
    </div>
  );
}
