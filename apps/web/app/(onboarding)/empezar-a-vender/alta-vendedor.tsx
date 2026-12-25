"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { NEGOCIO_CON_CORREO, nombreSinCorreo } from "@vicino/shared";
import { conTope } from "@/lib/auth/con-tope";
import { seCerroLaSesion } from "@/lib/auth/sesion-cerrada";
import { avisarSesionCerrada } from "@/lib/avisar-error";
import { borrarAvance, guardarAvance, leerAvance, olvidarFotos, type AvanceDelAlta, type DatosDelAlta } from "@/lib/onboarding/avance-del-alta";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";
import { activarModoVendedor } from "./actions";
import { AvatarInlineUpload } from "@/components/profile/avatar-inline-upload";
import { Activar, Categoria, Pagos, Tipo, type SellerType } from "@/components/onboarding/seller-steps";
import { OnboardingActions, OnboardingShell, onboardingInputClassName } from "@/components/onboarding/onboarding-shell";

type Paso = "categoria" | "tipo" | "nombre" | "foto" | "descripcion" | "pagos" | "listo";

const TITULOS: Record<Paso, { title: string; description: string }> = {
  categoria: { title: "¿Qué vendes?", description: "Elige la categoría que mejor describa lo que ofreces." },
  tipo: { title: "¿Cómo vas a vender?", description: "Elige cómo quieres presentarte a tus compradores." },
  nombre: { title: "¿Cómo se llama tu negocio?", description: "Este será el nombre que verán tus compradores." },
  foto: { title: "Agrega una foto", description: "Puedes usar el logo o una imagen de tu negocio. Es opcional." },
  descripcion: { title: "Describe tu negocio", description: "Cuenta qué ofreces. Puedes completar esto después." },
  pagos: { title: "¿Cómo aceptas pagos?", description: "Tus compradores podrán ver las opciones que elijas. Es opcional." },
  listo: { title: "Tu perfil para vender", description: "Revisa lo que se mostrará antes de entrar." },
};

/** Los que le tocan a cada quien. */
const pasosDe = (tipo: SellerType): Paso[] =>
  tipo === "business" ? ["categoria", "tipo", "nombre", "foto", "descripcion", "pagos", "listo"] : ["categoria", "tipo", "listo"];

/** El paso que dice la dirección; sin él, el primero. */
const pasoEnDireccion = () => (new URLSearchParams(window.location.search).get("paso") ?? "categoria") as Paso;

interface FotoSubida {
  url: string;
  descartar: () => void;
}

/** Borra del almacén las fotos de la lista, menos la que sigue elegida. */
function soltarFotos(subidas: RefObject<FotoSubida[]>, elegida?: string) {
  const sobran = subidas.current.filter((foto) => foto.url !== elegida);
  subidas.current = subidas.current.filter((foto) => foto.url === elegida);
  for (const foto of sobran) foto.descartar();
}

/** Existing accounts convert here; new accounts use the shared onboarding. */
export function AltaVendedor({
  userId,
  nombre,
  categoriaInicial = null,
  tipoInicial = "casual",
  nombreNegocioInicial = "",
  descripcionNegocioInicial = "",
  metodosPagoIniciales = [],
  fotoInicial = "",
  yaEsVendedor = false,
}: {
  userId: string;
  nombre: string | null;
  categoriaInicial?: string | null;
  tipoInicial?: SellerType;
  nombreNegocioInicial?: string;
  descripcionNegocioInicial?: string;
  metodosPagoIniciales?: string[];
  fotoInicial?: string;
  yaEsVendedor?: boolean;
}) {
  const router = useRouter();
  const [pedido, setPaso] = useState<Paso>("categoria");
  const [categoria, setCategoria] = useState(categoriaInicial);
  const [tipo, setTipo] = useState<SellerType>(tipoInicial);
  const [nombreNegocio, setNombreNegocio] = useState(nombreNegocioInicial);
  const [descripcionNegocio, setDescripcionNegocio] = useState(descripcionNegocioInicial);
  const [metodosPago, setMetodosPago] = useState(metodosPagoIniciales);
  const [fotoUrl, setFotoUrl] = useState(fotoInicial);
  const [fotoBusy, setFotoBusy] = useState(false);
  const [error, setError] = useState("");
  const [enviando, startTransition] = useTransition();
  const activating = useRef(false);
  const saliendo = useRef<Promise<unknown>>(undefined);
  // Solo las que se suben aquí y no se han mandado a guardar: la del perfil nunca entra.
  const subidas = useRef<FotoSubida[]>([]);
  const seFue = useRef(false);
  const regreso = useRef(false);
  const [accepted, setAccepted] = useState<DatosDelAlta>({ categoria: categoriaInicial, tipo: tipoInicial, nombre: nombreNegocioInicial,
    descripcion: descripcionNegocioInicial, pagos: metodosPagoIniciales, foto: fotoInicial });
  const ocupado = enviando || fotoBusy;

  const pasos = pasosDe(accepted.tipo);
  // Tras recargar, la dirección puede pedir un paso que ya no toca: vale el primero.
  const indice = Math.max(0, pasos.indexOf(pedido));
  // Quien ya vende solo tiene el último: los demás ya los contestó.
  const paso = yaEsVendedor ? "listo" : pasos[indice]!;
  const nombreValido = nombreNegocio.trim().length >= 2 && nombreNegocio.trim().length <= 100;
  const canContinue = paso === "categoria" ? Boolean(categoria)
    : paso === "nombre" ? nombreValido
      : paso === "foto" ? !!fotoUrl : paso === "descripcion" ? descripcionNegocio.trim().length > 0
        : paso === "pagos" ? metodosPago.length > 0
          : paso === "listo" ? yaEsVendedor || Boolean(accepted.categoria) && (accepted.tipo !== "business" || accepted.nombre.trim().length >= 2)
        : true;

  // Atrás, del teléfono o del navegador, cambia de paso sin perder lo escrito.
  useEffect(() => {
    const alMoverse = () => {
      // Si la dirección ya es de otra pantalla, esta se queda como está mientras aquella carga.
      if (saliendo.current || window.location.pathname !== "/empezar-a-vender") return;
      setError("");
      setFotoBusy(false);
      setPaso(pasoEnDireccion());
    };
    window.addEventListener("popstate", alMoverse);
    return () => window.removeEventListener("popstate", alMoverse);
  }, []);

  // La foto del perfil no es de este avance: puede cambiarla antes de regresar.
  const sinLaDelPerfil = (datos: DatosDelAlta): DatosDelAlta => (datos.foto === fotoInicial ? { ...datos, foto: "" } : datos);
  const conLaDelPerfil = (datos: DatosDelAlta): DatosDelAlta => (datos.foto ? datos : { ...datos, foto: fotoInicial });

  // En el teléfono, abrir la cámara o cambiar de app puede cerrar la página: lo que se lleva se guarda en cada cambio.
  const escrito: DatosDelAlta = { categoria, tipo, nombre: nombreNegocio, descripcion: descripcionNegocio, pagos: metodosPago, foto: fotoUrl };
  const avance = JSON.stringify({ paso: pedido, escrito: sinLaDelPerfil(escrito), aceptado: sinLaDelPerfil(accepted) } satisfies AvanceDelAlta);
  const guardado = useRef(avance);
  useEffect(() => {
    if (yaEsVendedor || avance === guardado.current) return;
    guardado.current = avance;
    guardarAvance(userId, JSON.parse(avance) as AvanceDelAlta);
  }, [userId, yaEsVendedor, avance]);

  function retomar(anterior: AvanceDelAlta) {
    const campos = conLaDelPerfil(anterior.escrito);
    const aceptado = conLaDelPerfil(anterior.aceptado);
    // Al recargar sigue la dirección con sus pasos detrás. Si se abrió de nuevo, se ponen: Atrás regresa uno por uno.
    const siguePuesto = new URLSearchParams(window.location.search).has("paso");
    const suyos = pasosDe(aceptado.tipo);
    const hasta = siguePuesto ? pasoEnDireccion() : suyos[Math.max(0, suyos.indexOf(anterior.paso as Paso))]!;
    if (!siguePuesto) {
      suyos.slice(1, suyos.indexOf(hasta) + 1).forEach((uno, i) => window.history.pushState({ pasosDelAlta: i + 1 }, "", `?paso=${uno}`));
    }
    // Abrir no es cambiar nada: volver a guardarlo alargaría las 24 horas.
    guardado.current = JSON.stringify({ paso: hasta, escrito: sinLaDelPerfil(campos), aceptado: sinLaDelPerfil(aceptado) } satisfies AvanceDelAlta);
    setAccepted(aceptado);
    setCategoria(campos.categoria);
    setTipo(campos.tipo);
    setNombreNegocio(campos.nombre);
    setDescripcionNegocio(campos.descripcion);
    setMetodosPago(campos.pagos);
    setFotoUrl(campos.foto);
    setPaso(hasta);
  }

  useEffect(() => {
    if (yaEsVendedor) borrarAvance(userId);
    const anterior = yaEsVendedor ? null : leerAvance(userId);
    if (anterior) {
      // Un momento después: Next todavía no lleva la cuenta del historial cuando corre este efecto.
      const espera = setTimeout(() => retomar(anterior), 0);
      return () => clearTimeout(espera);
    }
    // Sin nada guardado se empieza de nuevo, pero los pasos de antes seguían detrás:
    // Atrás los iba sacando uno por uno, vacíos. Se regresa a la entrada del primero.
    const dados: unknown = window.history.state?.pasosDelAlta;
    if (regreso.current || typeof dados !== "number" || dados < 1) return;
    regreso.current = true;
    window.history.go(-dados);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo al abrir
  }, []);

  // Al salir sin activar, por donde sea, lo que se subió sobra.
  useEffect(() => {
    seFue.current = false;
    return () => {
      seFue.current = true;
      olvidarFotos(userId, subidas.current.map(({ url }) => url));
      soltarFotos(subidas);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo al salir
  }, []);

  function alSubirFoto(url: string, descartar: () => void) {
    // Terminó de subirse cuando la persona ya no estaba aquí.
    if (seFue.current) return descartar();
    subidas.current = [...subidas.current, { url, descartar }];
    setFotoUrl(url);
  }

  function irAPaso(next: Paso) {
    setError("");
    setPaso(next);
    // Cuántos pasos hay detrás de esta entrada. Sobrevive a una recarga.
    window.history.pushState({ pasosDelAlta: indice + 1 }, "", `?paso=${next}`);
  }

  /** Regresa antes al primer paso: así Atrás, desde la siguiente pantalla, no vuelve a entrar aquí. */
  async function irA(ruta: string) {
    const avances = pasos.indexOf(pasoEnDireccion());
    // Abierta con un paso en la dirección puede no haber nada detrás: regresar no avisaría nunca.
    if (avances > 0 && avances < window.history.length) {
      saliendo.current ??= new Promise((llegar) => {
        window.addEventListener("popstate", llegar, { once: true });
        setTimeout(llegar, 1000);
        window.history.go(-avances);
      });
    }
    await saliendo.current;
    router.replace(ruta);
  }

  function salir() {
    // Choosing to postpone never calls the activation action.
    void irA("/");
  }

  function atras() {
    if (ocupado) return;
    if (indice > 0) window.history.back();
    else salir();
  }

  function activar() {
    if (activating.current) return;
    activating.current = true;
    setError("");
    // Desde aquí ya puede ser la del perfil, aunque la respuesta se pierda: no se borra.
    subidas.current = subidas.current.filter((foto) => foto.url !== accepted.foto);
    startTransition(async () => {
      try {
        const result = await conTope(activarModoVendedor({
          categoria: accepted.categoria,
          tipo: accepted.tipo,
          nombreNegocio: accepted.tipo === "business" ? accepted.nombre : undefined,
          descripcionNegocio: accepted.tipo === "business" ? accepted.descripcion : undefined,
          metodosPago: accepted.tipo === "business" ? accepted.pagos.join(", ") : undefined,
          // Sin otra, la base deja la que tenga el perfil ahora.
          foto: sinLaDelPerfil(accepted).foto,
        }));
        if (result.error === "No autenticado") return avisarSesionCerrada();
        if (result.error) return setError(result.error);
        borrarAvance(userId);
        await irA("/vender");
      } catch {
        setError("No pudimos activar el Modo Vendedor. Tus datos siguen aquí; intenta de nuevo.");
        // Sin sesión, repetir no sirve. Al entrar se regresa a este paso, con lo escrito.
        if (await seCerroLaSesion()) {
          setError("");
          avisarSesionCerrada();
        }
      } finally { activating.current = false; }
    });
  }

  function continuar() {
    if (ocupado || !canContinue) return;
    if (paso === "listo") {
      if (yaEsVendedor) void irA("/vender");
      else activar();
      return;
    }
    if (paso === "nombre" && !nombreSinCorreo(nombreNegocio)) {
      setError(NEGOCIO_CON_CORREO);
      return;
    }
    // La que llegó después de esta pintada todavía no está en fotoUrl, y es la elegida.
    const foto = subidas.current.at(-1)?.url ?? fotoUrl;
    if (paso === "foto") soltarFotos(subidas, foto);
    const nextAccepted = { ...accepted };
    if (paso === "categoria") nextAccepted.categoria = categoria;
    if (paso === "tipo") nextAccepted.tipo = tipo;
    if (paso === "nombre") nextAccepted.nombre = nombreNegocio.trim();
    if (paso === "foto") nextAccepted.foto = foto;
    if (paso === "descripcion") nextAccepted.descripcion = descripcionNegocio.trim();
    if (paso === "pagos") nextAccepted.pagos = [...metodosPago];
    setAccepted(nextAccepted);
    const nextSteps = pasosDe(nextAccepted.tipo);
    irAPaso(nextSteps[nextSteps.indexOf(paso) + 1]!);
  }

  function omitir() {
    if (ocupado) return;
    if (paso === "categoria") {
      setCategoria(accepted.categoria); irAPaso("tipo");
    } else if (paso === "tipo") {
      setTipo(accepted.tipo); irAPaso(accepted.tipo === "business" ? "nombre" : "listo");
    } else if (paso === "nombre") {
      setNombreNegocio(accepted.nombre); irAPaso("foto");
    } else if (paso === "foto") {
      // Skip keeps the photo accepted before and discards the one just uploaded.
      setFotoUrl(accepted.foto);
      soltarFotos(subidas, accepted.foto);
      irAPaso("descripcion");
    } else if (paso === "descripcion") {
      setDescripcionNegocio(accepted.descripcion);
      irAPaso("pagos");
    } else if (paso === "pagos") {
      setMetodosPago(accepted.pagos);
      irAPaso("listo");
    } else {
      salir();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    continuar();
  }

  return (
    <OnboardingShell
      {...TITULOS[paso]}
      onBack={yaEsVendedor ? undefined : atras}
      step={yaEsVendedor ? undefined : indice + 1}
      totalSteps={yaEsVendedor ? undefined : pasos.length}
      error={error}
      busy={ocupado}
      footer={
        <OnboardingActions
          continueLabel={paso === "listo" ? yaEsVendedor ? "Crear publicación" : "Activar y entrar" : "Continuar"}
          type="submit"
          form="alta-vendedor-paso"
          onSkip={omitir}
          disabled={!canContinue}
          busy={ocupado}
        />
      }
    >
      <form id="alta-vendedor-paso" onSubmit={submit} className="space-y-4">
        {paso === "categoria" && <Categoria value={categoria} onChange={setCategoria} />}
        {paso === "tipo" && <Tipo value={tipo} onChange={setTipo} />}
        {paso === "nombre" && (
          <div className="space-y-2">
            <label htmlFor="nombre-negocio" className="block text-sm font-medium">Nombre del negocio</label>
            <input
              id="nombre-negocio"
              name="nombre_negocio"
              type="text"
              autoComplete="organization"
              value={nombreNegocio}
              onChange={(event) => setNombreNegocio(event.target.value)}
              minLength={2}
              maxLength={100}
              placeholder="El nombre de tu tienda"
              className={onboardingInputClassName}
              disabled={enviando}
            />
            <p className="text-sm text-muted-foreground">Si lo completas después, puedes seguir explorando por ahora.</p>
          </div>
        )}
        {paso === "foto" && (
          <div className="flex justify-center py-4">
            <AvatarInlineUpload
              conRecorte
              initial={inicialDeNombre(nombreNegocio.trim() || nombre)}
              avatarUrl={fotoUrl}
              onUploadSuccess={alSubirFoto}
              onError={setError}
              onBusyChange={setFotoBusy}
            />
          </div>
        )}
        {paso === "descripcion" && (
          <div className="space-y-2">
            <label htmlFor="descripcion-negocio" className="block text-sm font-medium">Descripción del negocio</label>
            <textarea
              id="descripcion-negocio"
              name="descripcion_negocio"
              value={descripcionNegocio}
              onChange={(event) => setDescripcionNegocio(event.target.value)}
              maxLength={1000}
              rows={5}
              placeholder="Qué ofreces y qué hace especial a tu negocio"
              className={onboardingInputClassName + " resize-none"}
              disabled={enviando}
              aria-describedby="descripcion-negocio-contador"
            />
            <p id="descripcion-negocio-contador" className="text-right text-sm text-muted-foreground">{descripcionNegocio.length}/1000</p>
          </div>
        )}
        {paso === "pagos" && <Pagos value={metodosPago} onChange={setMetodosPago} />}
        {paso === "listo" && <div className="space-y-4">
          <Activar nombre={accepted.tipo === "business" ? accepted.nombre : nombre ?? ""} categoria={accepted.categoria} tipo={accepted.tipo}
            foto={accepted.foto} descripcion={accepted.descripcion} pagos={accepted.pagos.join(", ")} activo={yaEsVendedor} />
          {!canContinue && <p className="text-sm text-fg-muted">Completa tu categoría{accepted.tipo === "business" ? " y el nombre del negocio" : ""} para activar. También puedes entrar por ahora y explorar.</p>}
          <p className="text-sm text-fg-muted">La ubicación de cada publicación la eliges al publicar.</p>
        </div>}
      </form>
    </OnboardingShell>
  );
}
