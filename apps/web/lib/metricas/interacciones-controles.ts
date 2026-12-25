export const seccionesDeInteraccion = {
  inicio: "Inicio",
  siguiendo: "Siguiendo",
  tienda: "Tienda",
  ficha: "Ficha de producto o servicio",
  buscar: "Buscar",
  solicitudes: "Solicitudes",
  comunidades: "Comunidades",
  chat: "Chat",
  publicar: "Publicar y editar",
  ventas: "Panel del vendedor",
  perfil: "Perfil",
  mapa: "Mapa",
  favoritos: "Favoritos",
  actividad: "Actividad y notificaciones",
  configuracion: "Configuración",
  otras: "Otras secciones",
} as const;

export type SeccionDeInteraccion = keyof typeof seccionesDeInteraccion;

const acciones = {
  vista: "Abrieron esta sección",
  menu: "Abrieron el menú de cuenta",
  publicar: "Tocaron Publicar",
  publicacion_creada: "Crearon una publicación",
  comprar: "Tocaron Quiero comprarlo",
  mensaje: "Tocaron Mensaje o Contactar",
  enviar_mensaje: "Tocaron Enviar mensaje",
  publicar_solicitud: "Tocaron Publicar solicitud",
  publicar_comunidad: "Tocaron Publicar en la comunidad",
  guardar: "Tocaron Guardar",
  compartir: "Tocaron Compartir",
  cerrar: "Tocaron Cerrar",
  filtro: "Tocaron un filtro",
  seguir: "Tocaron Seguir o Siguiendo",
} as const;

type Accion = keyof typeof acciones;
const accionesLocales = {
  inicio: ["explorar_mapa", "ir_solicitudes", "ir_comunidades", "ver_todas_categorias", "quitar_filtro_categoria"],
  tienda: ["abrir_enlace_externo"],
  buscar: ["ejecutar_busqueda", "aplicar_filtros", "abrir_publicacion"],
  mapa: ["limpiar_busqueda", "ver_busqueda", "ver_zonas", "ocultar_zonas", "seleccionar_zona", "ver_area"],
  solicitudes: ["abrir_crear_solicitud", "abrir_oferta", "enviar_oferta", "aceptar_y_chatear"],
  chat: [
    "abrir_confirmacion_venta", "enviar_propuesta_venta", "aceptar_intencion_venta", "rechazar_intencion_compra",
    "confirmar_comprador", "confirmar_vendedor", "cancelar_operacion", "proponer_condiciones_venta",
  ],
  comunidades: [
    "comentar_comunidad", "reaccion_comunidad", "publicar_post_comunidad",
    "crear_invitacion", "copiar_invitacion", "whatsapp_invitacion", "qr_invitacion", "revocar_invitacion",
    "asistir_evento", "quitar_asistencia_evento", "como_llegar_evento", "calendario_evento",
    "crear_evento", "editar_evento", "cancelar_evento", "ver_asistentes_evento",
  ],
} as const;
type SeccionConAcciones = keyof typeof accionesLocales;
type EventoLocal = {
  [Seccion in SeccionConAcciones]: `${Seccion}:${(typeof accionesLocales)[Seccion][number]}`;
}[SeccionConAcciones];

function accionNombrada(seccion: string, accion: string) {
  if (Object.hasOwn(acciones, accion)) return true;
  if (!Object.hasOwn(accionesLocales, seccion)) return false;
  const locales: readonly string[] = accionesLocales[seccion as SeccionConAcciones];
  return locales.includes(accion);
}

type TipoDeControl = "boton" | "enlace" | "control";
export type EventoDeControl = `${SeccionDeInteraccion}:${Accion | `${TipoDeControl}_${string}`}` | EventoLocal;
const controlesGenericos = /^(boton|enlace|control)_[0-9a-f]{8}$/;
export const uuidDeInteraccion = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

const rutas: Record<string, SeccionDeInteraccion> = {
  vendedor: "tienda", buscar: "buscar", solicitudes: "solicitudes",
  comunidades: "comunidades", chat: "chat", vender: "publicar", seller: "ventas",
  perfil: "perfil", mapa: "mapa", favoritos: "favoritos", historial: "actividad",
  notificaciones: "actividad", citas: "actividad", configuracion: "configuracion",
  settings: "configuracion", rankings: "otras", tarjetas: "otras",
  "centro-de-ayuda": "otras", "acerca-de": "otras", proximamente: "otras",
};
const rutasPrivadas = new Set([
  "admin", "api", "auth", "callback", "login", "register", "forgot-password",
  "reset-password", "confirmar-cuenta", "eliminar-cuenta", "cuenta-eliminada",
  "completar-perfil", "bienvenida", "activar-notificaciones", "empezar-a-vender",
  "privacidad", "terminos", "borrado-de-datos",
]);

export function seccionDeInteraccion(pathname: string, feed: string | null): SeccionDeInteraccion | null {
  const [primero, segundo, tercero] = pathname.split("/").filter(Boolean);
  if (!primero) {
    if (feed === "following") return "siguiendo";
    if (feed === "solicitudes" || feed === "comunidades") return feed;
    return "inicio";
  }
  if (rutasPrivadas.has(primero)) return null;
  if (Object.hasOwn(rutas, primero)) return rutas[primero] ?? null;
  return segundo && !tercero ? "ficha" : null;
}

export function esEventoDeControl(value: unknown): value is EventoDeControl {
  if (typeof value !== "string") return false;
  const [seccion, accion, extra] = value.split(":");
  return extra === undefined && seccion !== undefined && accion !== undefined
    && Object.hasOwn(seccionesDeInteraccion, seccion)
    && (accionNombrada(seccion, accion) || controlesGenericos.test(accion));
}

// Sólo usa estructura y posiciones de elementos. Los textos, destinos y valores
// del formulario no son identificadores de métricas.
function firmaControl(control: Element) {
  const alcance = control.closest<HTMLElement>("[data-ambito-interaccion='tarjeta']");
  let nodo: Element | null = control;
  let firma = alcance ? "tarjeta/" : "";
  while (nodo && nodo !== alcance && nodo !== document.body) {
    let indice = 0;
    for (let vecino = nodo.previousElementSibling; vecino; vecino = vecino.previousElementSibling) {
      if (vecino.localName === nodo.localName) indice++;
    }
    firma += `${nodo.localName}:${indice}/`;
    nodo = nodo.parentElement;
  }
  let hash = 2166136261;
  for (let i = 0; i < firma.length; i++) hash = Math.imul(hash ^ firma.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function eventoDeControl(seccion: SeccionDeInteraccion, control: Element): EventoDeControl {
  const accion = control.getAttribute("data-interaccion-control");
  const evento = accion ? `${seccion}:${accion}` : null;
  if (accion !== "vista" && accion !== "publicacion_creada" && esEventoDeControl(evento)) {
    return evento;
  }
  const tipo = control.matches("a[href], [role='link']") ? "enlace"
    : control.matches("button, input[type='button'], input[type='submit'], [role='button']") ? "boton" : "control";
  return `${seccion}:${tipo}_${firmaControl(control)}`;
}

export function eventoDeFormulario(seccion: SeccionDeInteraccion, form: Element): EventoDeControl | null {
  const accion = form.getAttribute("data-interaccion-submit");
  if (!accion || accion === "vista" || accion === "publicacion_creada") return null;
  const evento = `${seccion}:${accion}`;
  return esEventoDeControl(evento) ? evento : null;
}
