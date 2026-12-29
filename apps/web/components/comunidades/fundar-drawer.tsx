"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { X, Loader2, Lock, Globe, Clock } from "lucide-react";
import { Switch } from "glisse";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { useFocoEnVentana } from "@/hooks/use-foco-en-ventana";
import LocationPicker, { type LocationSelection } from "@/components/map/location-picker";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { cortarTexto } from "@/lib/cortar-texto";
import { readLocation } from "@/lib/geo/location-storage";
import {
  COMMUNITY_NOMBRE_MIN,
  COMMUNITY_NOMBRE_MAX,
  COMMUNITY_DESCRIPCION_MAX,
  COMMUNITY_CATEGORIES,
} from "@vicino/shared";
import { fundarComunidad, editarIdentidad } from "@/app/(marketplace)/comunidades/actions";
import { createClient } from "@/lib/supabase/client";
import { uploadCommunityPhoto, removeCommunityPhoto, cleanupUnreferencedCommunityPhoto } from "@/lib/comunidades/group-photo";
import { CommunityPhotoInput } from "./community-photo-input";
import { creacionYaGuardada, tiempoQueFalta } from "@/lib/comunidades/errores";
import { borrarFundacion, guardarFundacion, leerFundacion } from "@/lib/comunidades/fundacion-en-duda";
import { esAccionDeOtraVersion } from "@/lib/accion-de-otra-version";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import type { EstadoCuotaFundacion } from "@/lib/comunidades/tipos";

const estadoCuotaFundacion = enSegundoPlano("estadoCuotaFundacion");

interface FundarDrawerProps {
  /** La cuenta que funda: un envío sin respuesta solo se le recupera a ella. */
  userId: string;
  onClose: () => void;
  /** Ubicacion que el servidor ya tenia (cookie vicino_location). */
  lat: number | null;
  lng: number | null;
  /** Estado de cuota que trajo el servidor; se refresca al abrir. */
  cuotaInicial: EstadoCuotaFundacion;
}

function avisoDeFaltantes(partes: string[]): string {
  if (partes.length === 1) return `Para fundarla falta ${partes[0]}.`;
  return `Para fundarla faltan ${partes.slice(0, -1).join(", ")} y ${partes[partes.length - 1]}.`;
}

/** Repetir los mismos datos no crea otra comunidad: la base devuelve la que ya guardo. */
const NO_SE_SABE_SI_SE_CREO =
  "No sabemos si tu comunidad se creó. Vuelve a intentarlo sin cambiar nada: no saldrá dos veces.";

/** Al volver a abrir. La foto no se puede guardar; no cuenta como cambio, se sube después de crearla. */
const SE_CORTO_LA_VEZ_PASADA =
  "Tu último intento se cortó y no sabemos si la comunidad se creó. Vuelve a intentarlo sin cambiar los datos: no saldrá dos veces. Si llevaba foto, elígela de nuevo.";

/**
 * La comunidad ya existe con los datos de otro envio: dice como quedo y donde
 * cambiarlo. Quien la pidio privada y la dejo publica tiene que enterarse aqui.
 */
function avisoDeYaCreada(quedoPrivada: boolean | undefined, conFoto: boolean): string {
  const como = quedoPrivada === undefined ? "" : `, y quedó ${quedoPrivada ? "privada" : "pública"}`;
  const perdido = conFoto ? "Ni la foto ni lo que cambiaste después se guardaron" : "Lo que cambiaste después no se guardó";
  const visibilidad =
    quedoPrivada === undefined ? "dice si quedó pública o privada" : `puedes hacerla ${quedoPrivada ? "pública" : "privada"}`;
  return `Tu comunidad ya estaba creada con los datos de un intento anterior${como}. ${perdido}. Revísala en Administrar: en «Visibilidad» ${visibilidad}.`;
}

/**
 * Sheet de fundacion (misma forma que create-request-drawer). Nombre (3-40,
 * inmutable despues), descripcion (<=300), interruptor "Comunidad privada"
 * apagado por defecto (decision 4) y centro = ubicacion actual; la RPC ya lo
 * redondea a la rejilla (decision 7).
 *
 * Decision 10: cuando estado_cuota_fundacion() dice que no, el boton se
 * deshabilita y muestra el tiempo que falta. No hay toast tras el fallo.
 */
export function FundarDrawer({ userId, onClose, lat, lng, cuotaInicial }: FundarDrawerProps) {
  const router = useRouter();
  const [previa] = useState(() => leerFundacion(userId));
  // Hay un envío que no se sabe si quedó. Mientras dure, todo va con su id.
  const [enDuda, setEnDuda] = useState(previa !== null);
  // La ubicacion del servidor manda; si no la hay, la que la app ya conoce
  // (cookie o espejo local, lib/geo/location-storage.ts). Sin este segundo
  // paso, quien ya compartio su zona en el feed tenia que volver a buscarla o
  // pedir un fix de GPS nuevo solo para fundar.
  const [posicion, setPosicion] = useState<LocationSelection | null>(() => {
    if (previa) return { lat: previa.lat, lng: previa.lng, address: "Zona inicial" };
    if (lat !== null && lng !== null) return { lat, lng, address: "Zona inicial" };
    const conocida = readLocation();
    return conocida ? { lat: conocida.lat, lng: conocida.lng, address: conocida.fullName ?? conocida.name ?? "Zona inicial" } : null;
  });
  const [mounted, setMounted] = useState(false);
  const [nombre, setNombre] = useState(previa?.nombre ?? "");
  const [categoria, setCategoria] = useState(previa?.categoria ?? "");
  const [foto, setFoto] = useState<File | null>(null);
  const [creationId] = useState(() => previa?.id ?? crypto.randomUUID());
  const [descripcion, setDescripcion] = useState(previa?.descripcion ?? "");
  const [privada, setPrivada] = useState(previa?.privada ?? false);
  const idPrivada = useId();
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(previa ? SE_CORTO_LA_VEZ_PASADA : null);
  const [cuota, setCuota] = useState<EstadoCuotaFundacion>(cuotaInicial);
  const [ahora, setAhora] = useState(() => Date.now());

  useBodyScrollLock(true);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- portal mount-detection pattern
    setMounted(true);
  }, []);

  // Refresca la cuota al abrir: la del servidor puede tener minutos.
  useEffect(() => {
    let vivo = true;
    estadoCuotaFundacion().then(
      (c) => {
        if (vivo) setCuota(c);
      },
      () => {
        // Refresco oportunista: `cuotaInicial` ya vino del servidor y sigue
        // sirviendo. El brazo solo tiene que existir para que la promesa no
        // quede flotando y acabe en Sentry como "Load failed".
      },
    );
    return () => {
      vivo = false;
    };
  }, []);

  // El contador del boton deshabilitado avanza solo mientras haya espera.
  useEffect(() => {
    if (cuota.puede_fundar || !cuota.siguiente_en) return;
    const t = setInterval(() => setAhora(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [cuota.puede_fundar, cuota.siguiente_en]);

  const ventanaRef = useRef<HTMLDivElement>(null);
  useFocoEnVentana(mounted, ventanaRef);

  useEffect(() => {
    // El recortador de la foto se abre encima. Escape, o el Atrás de Android, es para él: cerrar aquí tiraría lo escrito.
    const hayOtraEncima = () =>
      Array.from(document.querySelectorAll('[role="dialog"]')).some(
        (otra) => ventanaRef.current && ventanaRef.current.compareDocumentPosition(otra) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !enviando && !hayOtraEncima()) onClose();
    };
    // En captura: se mira antes de que la de encima se cierre con esta misma tecla.
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [onClose, enviando]);

  const falta = tiempoQueFalta(cuota.siguiente_en, ahora);
  // Si la espera ya venció y el estado no se refrescó, no bloquear: la base decide.
  // Con la duda tampoco: la que llenó el cupo puede ser esa misma, y repetirla no gasta otro.
  const bloqueadoPorCuota = !enDuda && !cuota.puede_fundar && (cuota.siguiente_en === null || falta !== null);
  // Como char_length en la base: un emoji cuenta una vez, no dos.
  const largo = [...nombre.trim()].length;
  const nombreValido = largo >= COMMUNITY_NOMBRE_MIN && largo <= COMMUNITY_NOMBRE_MAX;
  // Una sola lista para apagar el boton y para decir por que esta apagado.
  const faltantes = [
    ...(nombreValido
      ? []
      : [largo === 0 ? "el nombre" : `un nombre de ${COMMUNITY_NOMBRE_MIN} a ${COMMUNITY_NOMBRE_MAX} caracteres`]),
    ...(categoria === "" ? ["la categoría"] : []),
    ...(posicion === null ? ["el centro"] : []),
  ];
  const puedeEnviar = !enviando && !bloqueadoPorCuota && faltantes.length === 0;

  /** Este no quedó. Si uno anterior se quedó sin respuesta, la duda sigue. */
  function olvidarEsteEnvio() {
    if (!enDuda) borrarFundacion(userId);
  }

  async function handleSubmit() {
    setError(null);
    if (!posicion) {
      setError("Elige el centro de la comunidad en el buscador o usa tu ubicación.");
      return;
    }
    setEnviando(true);
    // Antes de mandar: la app puede cerrarse sin haber recibido la respuesta.
    guardarFundacion(userId, { id: creationId, nombre, categoria, descripcion, privada, lat: posicion.lat, lng: posicion.lng });
    try {
      const r = await fundarComunidad({
        nombre,
        categoria_id: categoria,
        creation_id: creationId,
        descripcion,
        lat: posicion.lat,
        lng: posicion.lng,
        es_privada: privada,
      });
      if ("error" in r) {
        // creation_id es el id de la comunidad. Si un envio anterior se guardo
        // pero la respuesta no llego (red caida) y la persona cambio algun dato
        // antes de reintentar, la base responde "Esta creacion ya no se puede
        // repetir". La comunidad existe: en vez de dejarla trabada se le dice
        // como quedo y se le lleva a donde se cambia.
        if (creacionYaGuardada(r.error)) {
          borrarFundacion(userId);
          toast.warning(avisoDeYaCreada(r.quedoPrivada, foto !== null), { duration: 15_000 });
          onClose();
          router.push(`/comunidades/${creationId}/administrar`);
          return;
        }
        olvidarEsteEnvio();
        setError(r.error);
        return;
      }
      borrarFundacion(userId);
      toast.success(`Fundaste ${r.data.nombre}`);
      // Creation already committed. Photo failures always navigate to the new
      // community; retrying the whole form must never create another group.
      if (foto) {
        const supabase = createClient();
        let path: string | null = null;
        try {
          const { data: { user } } = await supabase.auth.getUser();
          if (!user) throw new Error("Sin sesión");
          path = await uploadCommunityPhoto(supabase, r.data.id, user.id, foto);
          const saved = await editarIdentidad({ community_id: r.data.id, categoria_id: categoria, foto_path: path });
          if ("error" in saved) { await removeCommunityPhoto(supabase, path); throw new Error(saved.error); }
        } catch {
          // A network rejection may follow a successful identity commit: retain
          // the object then, instead of deleting a photo that the group uses.
          if (path) await cleanupUnreferencedCommunityPhoto(supabase, r.data.id, path);
          toast.warning("Tu comunidad está creada. La foto no se pudo confirmar; puedes revisarla en Administrar.");
        }
      }
      onClose();
      router.push(`/comunidades/${r.data.id}`);
    } catch (corte) {
      // De otra versión, la acción no llegó a correr.
      if (esAccionDeOtraVersion(corte)) olvidarEsteEnvio();
      else setEnDuda(true);
      setError(avisoDeCorte(corte, NO_SE_SABE_SI_SE_CREO));
    } finally {
      setEnviando(false);
    }
  }

  if (!mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center" data-modal-open="true">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={enviando ? undefined : onClose} />

      <div
        ref={ventanaRef}
        role="dialog"
        aria-modal="true"
        aria-label="Fundar comunidad"
        className="relative flex h-[100dvh] w-full flex-col rounded-none border-t border-border/50 bg-card shadow-2xl animate-slide-up md:h-auto md:max-h-[90vh] md:max-w-lg md:rounded-3xl"
      >
        <div className="sticky top-0 z-10 shrink-0 rounded-none bg-card pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-3 md:rounded-t-3xl md:pt-2">
          <div className="mx-auto mt-2 mb-3 h-1.5 w-12 rounded-full bg-muted-foreground/30 md:hidden" />
          <div className="flex items-center justify-between px-5">
            <h2 className="font-heading text-lg font-bold text-foreground">Fundar una comunidad</h2>
            <button
              type="button"
              onClick={onClose}
              disabled={enviando}
              aria-label="Cerrar"
              className="relative flex h-8 w-8 items-center justify-center rounded-full bg-muted transition-colors hover:bg-muted/80 after:absolute after:-inset-1.5 after:content-['']"
            >
              <X className="h-4 w-4 text-muted-foreground" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5">
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between">
              <label htmlFor="fundar-nombre" className="text-sm font-medium text-foreground/80">
                Nombre
              </label>
              <span className="text-xs text-muted-foreground">
                {largo}/{COMMUNITY_NOMBRE_MAX}
              </span>
            </div>
            <input
              id="fundar-nombre"
              type="text"
              value={nombre}
              onChange={(e) => setNombre(e.target.value.replace(/[\n\r\t]/g, " "))}
              placeholder="Ej: Vecinos de La Paz"
              maxLength={COMMUNITY_NOMBRE_MAX}
              autoComplete="off"
              className="w-full rounded-xl border border-input bg-background px-4 py-3 text-sm text-foreground outline-none transition-all placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-primary/20"
            />
            <p className="text-xs text-muted-foreground">
              Entre {COMMUNITY_NOMBRE_MIN} y {COMMUNITY_NOMBRE_MAX} caracteres. El nombre no se puede cambiar después.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="fundar-categoria" className="text-sm font-medium text-fg">Categoría</label>
            <select id="fundar-categoria" value={categoria} onChange={event => setCategoria(event.target.value)} required className="min-h-12 w-full rounded-xl border border-input bg-background px-4 text-sm text-foreground">
              <option value="" disabled>Elige una categoría</option>
              {COMMUNITY_CATEGORIES.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </div>

          <CommunityPhotoInput nombre={nombre} foto={foto} onChange={setFoto} disabled={enviando} />

          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between">
              <label htmlFor="fundar-descripcion" className="text-sm font-medium text-foreground/80">
                Descripción <span className="font-normal text-muted-foreground">(opcional)</span>
              </label>
              <span className="text-xs text-muted-foreground">
                {descripcion.length}/{COMMUNITY_DESCRIPCION_MAX}
              </span>
            </div>
            <textarea
              id="fundar-descripcion"
              value={descripcion}
              onChange={(e) => setDescripcion(cortarTexto(e.target.value, COMMUNITY_DESCRIPCION_MAX))}
              placeholder="De qué va esta comunidad y para quién es"
              rows={3}
              maxLength={COMMUNITY_DESCRIPCION_MAX}
              className="w-full resize-none rounded-xl border border-input bg-background px-4 py-3 text-sm text-foreground outline-none transition-all placeholder:text-muted-foreground/50 focus:ring-2 focus:ring-primary/20"
            />
          </div>

          {/* Toda la fila enciende y apaga (es la <label> del interruptor);
              el interruptor es el de glisse, con su gota de vidrio al
              sostenerlo o arrastrarlo (spec Liquid Glass, elemento 8). */}
          <div className="flex w-full items-center gap-3 rounded-2xl bg-[color:var(--card-2)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)]">
            <label htmlFor={idPrivada} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-brand-texto">
                {privada ? <Lock className="h-4 w-4" aria-hidden="true" /> : <Globe className="h-4 w-4" aria-hidden="true" />}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-heading text-sm font-semibold text-[color:var(--fg)]">Comunidad privada</span>
                <span id={`${idPrivada}-ayuda`} className="text-xs text-[color:var(--fg-muted)]">
                  {privada
                    ? "Solo entra quien tú o tus moderadores aprueben."
                    : "Cualquiera puede encontrarla por su nombre, ver el muro y unirse."}
                </span>
              </span>
            </label>
            <Switch
              id={idPrivada}
              checked={privada}
              onCheckedChange={setPrivada}
              aria-label="Comunidad privada"
              aria-describedby={`${idPrivada}-ayuda`}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium text-foreground/80">Centro de la comunidad</label>
            <LocationPicker initialLat={posicion?.lat} initialLng={posicion?.lng}
              onChange={setPosicion} allowGeolocation placeholder="Busca el centro de la comunidad…" />
            <p className="text-xs text-fg-muted">
              Elige una dirección y ajusta el marcador. Se guarda como zona aproximada; podrás mover el centro después.
            </p>
          </div>
        </div>

        <div className="shrink-0 border-t border-border/30 bg-card px-5 pt-3 pb-[calc(env(safe-area-inset-bottom)+1rem)] md:rounded-b-3xl">
          {error && (
            <div className="mb-2 space-y-2">
              <p className="text-sm font-medium text-destructive">{error}</p>
              <BotonActualizar mensaje={error} />
            </div>
          )}
          {bloqueadoPorCuota && cuota.motivo && (
            <p className="mb-2 flex items-start gap-1.5 text-xs text-[color:var(--fg-muted)]">
              <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {cuota.motivo}
            </p>
          )}
          {!enviando && !bloqueadoPorCuota && faltantes.length > 0 && (
            <p className="mb-2 text-xs text-[color:var(--fg-muted)]">{avisoDeFaltantes(faltantes)}</p>
          )}
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!puedeEnviar}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary py-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {enviando ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Fundando...
              </>
            ) : bloqueadoPorCuota ? (
              falta ? `Podrás fundar otra en ${falta}` : "No puedes fundar por ahora"
            ) : (
              "Fundar comunidad"
            )}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
