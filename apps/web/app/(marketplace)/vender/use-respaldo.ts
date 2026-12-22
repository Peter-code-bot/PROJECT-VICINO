import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  borrarRespaldo, guardarRespaldo, leerRespaldo, SIN_TEXTOS, type RespaldoDePublicar, type TextosDePublicar,
} from "@/lib/publicaciones/respaldo-de-publicar";

type Categorias = RespaldoDePublicar["categories"];
const CAMPOS = ["titulo", "descripcion", "precio"] as const;
const esCampo = (nombre: string): nombre is keyof TextosDePublicar => (CAMPOS as readonly string[]).includes(nombre);
const ESPERA_MS = 800;

/**
 * Respaldo de lo escrito en Publicar: titulo, descripcion, precio y categorias. Ni fotos ni ubicacion.
 *
 * Escribir no vuelve a pintar el formulario ni toca el almacen en cada tecla: los tres textos son campos no
 * controlados, se apuntan en una ref y se guardan juntos cada tanto, al esconder la app y al salir.
 */
export function useRespaldo({ formRef, userId, activo, categories, ponerCategorias }: {
  formRef: RefObject<HTMLFormElement | null>;
  userId: string;
  /** Solo al crear: al editar manda lo que ya esta publicado. */
  activo: boolean;
  categories: Categorias;
  ponerCategorias: (categorias: Categorias) => void;
}) {
  const [recuperado, setRecuperado] = useState<"con duda" | "si" | null>(null);
  const ultimo = useRef<RespaldoDePublicar>({ ...SIN_TEXTOS, categories, conDuda: false });
  const espera = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cerrado = useRef(!activo);

  function guardarYa() {
    if (espera.current === undefined) return;
    clearTimeout(espera.current);
    espera.current = undefined;
    if (!cerrado.current) guardarRespaldo(userId, ultimo.current);
  }
  function programar() {
    if (!cerrado.current) espera.current ??= setTimeout(guardarYa, ESPERA_MS);
  }
  function campo(nombre: string) {
    return formRef.current?.elements.namedItem(nombre) as HTMLInputElement | HTMLTextAreaElement | null | undefined;
  }

  // Al abrir. Va antes que el efecto de las categorias, que si no guardaria el formulario vacio encima.
  useEffect(() => {
    if (!activo) return;
    const alEsconder = () => { if (document.visibilityState === "hidden") guardarYa(); };
    document.addEventListener("visibilitychange", alEsconder);
    window.addEventListener("pagehide", guardarYa);
    const respaldo = leerRespaldo(userId);
    // Lo que ya hay en los campos manda: se escribio antes de que la pagina despertara. Al recargar, el
    // navegador repone a veces los mismos textos, y ahi faltan las categorias.
    const [titulo, descripcion, precio] = CAMPOS.map((nombre) => campo(nombre)?.value ?? "") as [string, string, string];
    const enPantalla: TextosDePublicar = { titulo, descripcion, precio };
    if (respaldo && CAMPOS.every((nombre) => !enPantalla[nombre] || enPantalla[nombre] === respaldo[nombre])) {
      for (const nombre of CAMPOS) {
        const donde = campo(nombre);
        if (donde) donde.value = respaldo[nombre];
      }
      ultimo.current = respaldo;
      ponerCategorias(respaldo.categories);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- el servidor no tiene localStorage: leerlo al pintar daria otro HTML
      setRecuperado(respaldo.conDuda ? "con duda" : "si");
    } else {
      ultimo.current = { ...ultimo.current, ...enPantalla };
    }
    return () => {
      document.removeEventListener("visibilitychange", alEsconder);
      window.removeEventListener("pagehide", guardarYa);
      guardarYa();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- una vez por cuenta; lo demas se lee de refs
  }, [activo, userId]);

  useEffect(() => {
    if (ultimo.current.categories === categories) return;
    ultimo.current = { ...ultimo.current, categories };
    programar();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo cuando cambian las categorias
  }, [categories]);

  return {
    recuperado,
    alEscribir(evento: FormEvent<HTMLFormElement>) {
      const { name, value } = evento.target as HTMLInputElement;
      if (!esCampo(name)) return;
      ultimo.current = { ...ultimo.current, [name]: value };
      programar();
    },
    /** Se mando y no se sabe si quedo: al volver, el aviso lo dice. */
    quedoLaDuda() {
      ultimo.current = { ...ultimo.current, conDuda: true };
      if (!cerrado.current) guardarRespaldo(userId, ultimo.current);
    },
    /** Ya se publico: ni esto ni lo que estuviera por guardarse vuelve a salir. */
    terminar() {
      cerrado.current = true;
      borrarRespaldo(userId);
    },
    empezarDeNuevo() {
      for (const nombre of CAMPOS) {
        const donde = campo(nombre);
        if (donde) donde.value = "";
      }
      const vacias: Categorias = [];
      ultimo.current = { ...SIN_TEXTOS, categories: vacias, conDuda: false };
      ponerCategorias(vacias);
      borrarRespaldo(userId);
      setRecuperado(null);
      campo("titulo")?.focus();
    },
  };
}
