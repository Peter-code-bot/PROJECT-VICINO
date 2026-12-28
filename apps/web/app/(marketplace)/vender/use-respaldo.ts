import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { quedoPublicada } from "@/lib/publicaciones/quedo-publicada";
import {
  borrarRespaldo, borrarVencidos, guardarRespaldo, leerRespaldo, salidasHastaAhora, SIN_DETALLES, SIN_TEXTOS,
  type RespaldoDePublicar, type TextosDePublicar,
} from "@/lib/publicaciones/respaldo-de-publicar";

/**
 * `buscando`: se pregunta si lo ultimo que se mando quedo. `publicada`: si quedo, y el formulario sale en blanco.
 * `repuesto`: volvio lo escrito. `con duda`: volvio, y no se pudo saber si ya se publico.
 */
type Recuperado = "buscando" | "publicada" | "repuesto" | "con duda";
type Elegido = Pick<RespaldoDePublicar, "categories" | "tipo" | "modoPrecio" | "unidad" | "detalles">;
const CAMPOS = ["titulo", "descripcion", "precio"] as const;
const esCampo = (nombre: string): nombre is keyof TextosDePublicar => (CAMPOS as readonly string[]).includes(nombre);
const ESPERA_MS = 800;
/** Por contenido: al reponerlas, el formulario arma otra lista con las mismas categorias. */
const esLoMismo = (uno: Elegido, otro: Elegido) =>
  uno.tipo === otro.tipo && uno.modoPrecio === otro.modoPrecio && uno.unidad === otro.unidad
  && JSON.stringify(uno.categories) === JSON.stringify(otro.categories) && JSON.stringify(uno.detalles) === JSON.stringify(otro.detalles);

/**
 * Respaldo de lo que se llena en Publicar, menos las fotos y la ubicacion.
 *
 * Escribir no vuelve a pintar el formulario ni toca el almacen en cada tecla: los tres textos son campos no
 * controlados, se apuntan en una ref y se guardan juntos cada tanto, al esconder la app y al salir.
 */
export function useRespaldo({ formRef, userId, activo, categories, tipo, modoPrecio, unidad, detalles, poner }: Elegido & {
  formRef: RefObject<HTMLFormElement | null>;
  userId: string;
  /** Solo al crear: al editar manda lo que ya esta publicado. */
  activo: boolean;
  /** Lo recuperado que no es texto, o todo vacio al empezar de nuevo. `conDuda`: puede que ya este publicado. */
  poner: (respaldo: Elegido & Pick<RespaldoDePublicar, "enDuda">, conDuda: boolean) => void;
}) {
  const [recuperado, setRecuperado] = useState<Recuperado | null>(null);
  const ultimo = useRef<RespaldoDePublicar>({ ...SIN_TEXTOS, categories, tipo, modoPrecio, unidad, detalles, enDuda: null });
  const pintado = useRef<Elegido>({ categories, tipo, modoPrecio, unidad, detalles });
  const espera = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cerrado = useRef(!activo);
  const salidas = useRef(salidasHastaAhora());

  function guardar() {
    if (!cerrado.current && salidas.current === salidasHastaAhora()) guardarRespaldo(userId, ultimo.current);
  }
  function guardarYa() {
    if (espera.current === undefined) return;
    clearTimeout(espera.current);
    espera.current = undefined;
    guardar();
  }
  function programar() {
    if (!cerrado.current) espera.current ??= setTimeout(guardarYa, ESPERA_MS);
  }
  function apuntarDuda(enDuda: string | null) {
    ultimo.current = { ...ultimo.current, enDuda };
    guardar();
  }
  function campo(nombre: string) {
    return formRef.current?.elements.namedItem(nombre) as HTMLInputElement | HTMLTextAreaElement | null | undefined;
  }
  function enPantalla(): TextosDePublicar {
    const [titulo, descripcion, precio] = CAMPOS.map((nombre) => campo(nombre)?.value ?? "") as [string, string, string];
    return { titulo, descripcion, precio };
  }
  function escribir(textos: TextosDePublicar) {
    for (const nombre of CAMPOS) {
      const donde = campo(nombre);
      if (donde) donde.value = textos[nombre];
    }
  }
  /**
   * Lo que ya hay en los campos manda: se escribio antes de que la pagina despertara, o mientras se preguntaba.
   * Al recargar, el navegador repone a veces los mismos textos, y ahi faltan las categorias.
   */
  function sinEscribirOtraCosa(respaldo: RespaldoDePublicar) {
    const ahora = enPantalla();
    return CAMPOS.every((nombre) => !ahora[nombre] || ahora[nombre] === respaldo[nombre]);
  }
  function reponer(respaldo: RespaldoDePublicar, conDuda: boolean) {
    if (!sinEscribirOtraCosa(respaldo)) {
      setRecuperado(null);
      return;
    }
    escribir(respaldo);
    ultimo.current = respaldo;
    poner(respaldo, conDuda);
    setRecuperado(conDuda ? "con duda" : "repuesto");
  }
  /** En vez de mandar a la persona a revisar sus publicaciones, se pregunta aqui. */
  async function resolverDuda(respaldo: RespaldoDePublicar, id: string, vigente: () => boolean) {
    const quedo = await quedoPublicada(id);
    if (!vigente()) return;
    if (quedo !== "si") {
      reponer(quedo === "eliminada" ? { ...respaldo, enDuda: null } : respaldo, quedo === null);
      return;
    }
    if (sinEscribirOtraCosa(respaldo)) {
      escribir(SIN_TEXTOS);
      ultimo.current = { ...ultimo.current, ...SIN_TEXTOS };
    }
    guardar();
    setRecuperado("publicada");
  }

  // Al abrir. Va antes que el efecto de las categorias, que si no guardaria el formulario vacio encima.
  useEffect(() => {
    if (!activo) return;
    let abierto = true;
    salidas.current = salidasHastaAhora();
    const alEsconder = () => { if (document.visibilityState === "hidden") guardarYa(); };
    document.addEventListener("visibilitychange", alEsconder);
    window.addEventListener("pagehide", guardarYa);
    borrarVencidos();
    const respaldo = leerRespaldo(userId);
    ultimo.current = { ...ultimo.current, ...enPantalla() };
    if (respaldo?.enDuda) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- el servidor no tiene localStorage: leerlo al pintar daria otro HTML
      setRecuperado("buscando");
      void resolverDuda(respaldo, respaldo.enDuda, () => abierto && !cerrado.current);
    } else if (respaldo) {
      reponer(respaldo, false);
    }
    return () => {
      abierto = false;
      document.removeEventListener("visibilitychange", alEsconder);
      window.removeEventListener("pagehide", guardarYa);
      guardarYa();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- una vez por cuenta; lo demas se lee de refs
  }, [activo, userId]);

  // El formulario arma otro objeto en cada pintada: se compara lo que dice.
  const loDemas = JSON.stringify(detalles);
  useEffect(() => {
    const ahora = { categories, tipo, modoPrecio, unidad, detalles };
    const antes = pintado.current;
    pintado.current = ahora;
    // Ni abrir el formulario ni reponer lo guardado es elegir algo: guardarlo otra vez alargaria las 24 horas.
    if (esLoMismo(antes, ahora) || esLoMismo(ultimo.current, ahora)) return;
    ultimo.current = { ...ultimo.current, ...ahora };
    programar();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando cambia lo elegido
  }, [categories, tipo, modoPrecio, unidad, loDemas]);

  return {
    recuperado,
    alEscribir(evento: FormEvent<HTMLFormElement>) {
      const { name, value } = evento.target as HTMLInputElement;
      if (!esCampo(name)) return;
      ultimo.current = { ...ultimo.current, [name]: value };
      programar();
    },
    /** Justo antes de mandar, y sin esperar a nada: el telefono puede cerrar la app antes de la respuesta. */
    apuntarEnvio(id: string) {
      apuntarDuda(id);
      // «Lo ultimo que mandaste» ya es otra cosa.
      setRecuperado((antes) => (antes === "publicada" ? null : antes));
    },
    /** El servidor contesto que no quedo. */
    olvidarEnvio: () => apuntarDuda(null),
    /** Ya se publico: ni esto ni lo que estuviera por guardarse vuelve a salir. */
    terminar() {
      if (cerrado.current) return;
      cerrado.current = true;
      borrarRespaldo(userId);
    },
    empezarDeNuevo() {
      escribir(SIN_TEXTOS);
      ultimo.current = { ...SIN_TEXTOS, categories: [], tipo: null, modoPrecio: null, unidad: null, detalles: SIN_DETALLES, enDuda: null };
      poner(ultimo.current, false);
      borrarRespaldo(userId);
      setRecuperado(null);
      campo("titulo")?.focus();
    },
  };
}
