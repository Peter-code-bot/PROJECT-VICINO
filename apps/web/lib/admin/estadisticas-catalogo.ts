import type { EventoDeInteraccion } from "@/lib/metricas/interacciones-sesion";

export type ResultadoVentaChat = "solicitadas" | "comprador" | "vendedor" | "completadas" | "canceladas";

export type AccionEstadistica =
  | { etiqueta: string; evento: EventoDeInteraccion }
  | { etiqueta: string; resultadoVenta: ResultadoVentaChat }
  | { etiqueta: string };

export type SubseccionEstadistica = {
  id: string;
  titulo: string;
  acciones: readonly (string | AccionEstadistica)[];
};

export type SeccionEstadistica = {
  id: string;
  titulo: string;
  descripcion: string;
  grupos: readonly SubseccionEstadistica[];
};

const medida = (etiqueta: string, evento: EventoDeInteraccion) => ({ etiqueta, evento });
const resultado = (etiqueta: string, resultadoVenta: ResultadoVentaChat) => ({ etiqueta, resultadoVenta });

export const seccionesEstadisticas: readonly SeccionEstadistica[] = [
  {
    id: "inicio", titulo: "Inicio", descripcion: "Tarjetas, mapa, categorías y cabecera",
    grupos: [
      { id: "tarjetas", titulo: "Tarjetas de productos", acciones: [
        medida("Abrir ficha", "inicio_abrir_ficha"), medida("Agregar o quitar de Favoritos", "inicio_guardar"),
      ] },
      { id: "mapa", titulo: "Mapa", acciones: [
        medida("Explorar mapa desde Inicio", "inicio:explorar_mapa"), medida("Abrir el mapa", "mapa:vista"),
        medida("Ver zonas", "mapa:ver_zonas"), medida("Ocultar zonas", "mapa:ocultar_zonas"),
        medida("Elegir una zona", "mapa:seleccionar_zona"), medida("Ver área", "mapa:ver_area"),
        "Abrir un punto o publicación", medida("Ver búsqueda", "mapa:ver_busqueda"),
        medida("Limpiar búsqueda", "mapa:limpiar_busqueda"), "Cambiar ubicación", "Aplicar filtros",
      ] },
      { id: "categorias", titulo: "Categorías y pestañas", acciones: [
        medida("Tocar una categoría", "inicio_categoria"), "Ver todas las categorías", "Quitar un filtro",
        medida("Ir a Siguiendo", "inicio_ir_siguiendo"), "Ir a Solicitudes", "Ir a Comunidades",
      ] },
      { id: "cabecera", titulo: "Cabecera de Inicio", acciones: [
        medida("Abrir menú de cuenta", "inicio:menu"), "Abrir notificaciones", "Abrir rankings", "Cambiar ubicación",
      ] },
    ],
  },
  {
    id: "mi-tienda", titulo: "Mi tienda", descripcion: "Publicaciones, ventas y herramientas del vendedor",
    grupos: [
      { id: "publicaciones", titulo: "Mis publicaciones", acciones: [
        "Abrir Mis publicaciones", "Publicar nuevo", "Editar publicación", "Pausar o reactivar publicación", "Eliminar publicación",
      ] },
      { id: "formulario-publicacion", titulo: "Formulario de publicación", acciones: [
        medida("Pulsar Publicar", "publicar:publicar"), medida("Publicaciones completadas", "publicar:publicacion_creada"),
        medida("Pulsar Guardar", "publicar:guardar"), "Agregar, ordenar o quitar fotos", "Elegir categorías",
        "Configurar precio o cotización", "Configurar entrega o citas", "Editar ubicación",
      ] },
      { id: "ventas", titulo: "Mis ventas y reseñas", acciones: [
        "Abrir Mis ventas", "Abrir Reseñas", "Calificar a compradores", "Cambiar pestaña de reseñas",
      ] },
      { id: "herramientas", titulo: "Herramientas del vendedor", acciones: [
        medida("Abrir el panel del vendedor", "ventas:vista"), "Abrir Estadísticas", "Abrir Verificación",
        "Configurar programa de lealtad", "Publicar, pausar o reanudar programa", "Crear cupón", "Abrir Configuración",
      ] },
    ],
  },
  {
    id: "ficha", titulo: "Ficha de producto", descripcion: "Quiero comprarlo, contacto y favoritos",
    grupos: [
      { id: "botones", titulo: "Botones de la ficha", acciones: [
        medida("Quiero comprarlo", "ficha:comprar"), medida("Contactar al vendedor", "ficha:mensaje"),
        medida("Agregar o quitar de Favoritos", "ficha:guardar"), "Compartir publicación", "Reportar publicación",
      ] },
      { id: "contenido", titulo: "Contenido de la ficha", acciones: [
        medida("Abrir ficha de producto o servicio", "ficha:vista"), "Abrir galería", "Ver vendedor",
        "Ver ubicación", "Elegir o solicitar cita",
      ] },
    ],
  },
  {
    id: "tienda-publica", titulo: "Tienda pública", descripcion: "Perfil, catálogo y contacto de la tienda",
    grupos: [
      { id: "perfil", titulo: "Perfil de tienda", acciones: [
        medida("Abrir tienda pública", "tienda_vista"), medida("Seguir o dejar de seguir", "tienda_seguir"),
        medida("Mensaje o Contactar", "tienda_contactar"), "Abrir enlaces externos", "Compartir o reportar tienda",
      ] },
      { id: "catalogo", titulo: "Tarjetas de la tienda", acciones: [
        medida("Abrir ficha", "tienda_abrir_ficha"), medida("Agregar o quitar de Favoritos", "tienda:guardar"),
        "Cambiar pestaña del perfil",
      ] },
    ],
  },
  {
    id: "siguiendo", titulo: "Siguiendo", descripcion: "Tiendas y publicaciones seguidas",
    grupos: [
      { id: "tiendas", titulo: "Tiendas seguidas", acciones: [
        medida("Abrir tienda", "siguiendo_abrir_tienda"), "Ver vendedor", "Abrir Más opciones", "Dejar de seguir",
      ] },
      { id: "publicaciones", titulo: "Publicaciones de tiendas seguidas", acciones: [
        medida("Abrir publicación", "siguiendo_abrir_ficha"), medida("Agregar o quitar de Favoritos", "siguiendo:guardar"),
        medida("Abrir Siguiendo", "siguiendo_vista"), medida("Volver a Para ti", "siguiendo_ir_inicio"),
      ] },
    ],
  },
  {
    id: "solicitudes", titulo: "Solicitudes", descripcion: "Explorar, publicar y responder solicitudes",
    grupos: [
      { id: "explorar", titulo: "Lista y ficha", acciones: [
        medida("Abrir Solicitudes", "solicitudes:vista"), "Filtrar solicitudes", "Abrir solicitud",
        "Ver categoría o ubicación", "Ver más solicitudes",
      ] },
      { id: "publicar", titulo: "Crear solicitud", acciones: [
        "Abrir Crear solicitud", medida("Pulsar Publicar solicitud", "solicitudes:publicar_solicitud"),
        "Publicaciones de solicitud completadas", "Cambiar categoría o ubicación", "Cerrar formulario",
      ] },
      { id: "ofertas", titulo: "Ofertas y contacto", acciones: [
        "Abrir formulario de oferta", "Pulsar Enviar oferta", "Ofertas enviadas", "Aceptar y Chatear",
      ] },
    ],
  },
  {
    id: "comunidades", titulo: "Comunidades", descripcion: "Muro, membresías, invitaciones y eventos",
    grupos: [
      { id: "muro", titulo: "Muro y publicaciones", acciones: [
        medida("Abrir Comunidades", "comunidades:vista"), medida("Pulsar Publicar", "comunidades:publicar_post_comunidad"),
        medida("Pulsar Comentar", "comunidades:comentar_comunidad"),
        medida("Agregar o quitar Me gusta", "comunidades:reaccion_comunidad"),
        "Abrir publicación o hilo", "Abrir fotografía", "Abrir perfil del autor", "Escribir por chat",
        "Adjuntar foto", "Reportar o borrar publicación o comentario", "Fijar o quitar fijación",
      ] },
      { id: "membresias", titulo: "Mis comunidades y Descubrir", acciones: [
        "Cambiar entre Muro, Mis comunidades y Descubrir", "Ver más", "Cambiar ubicación", "Abrir comunidad",
        "Ver fundador o integrantes", "Fundar comunidad", "Unirse o salir", "Solicitar acceso privado", "Cancelar solicitud propia",
      ] },
      { id: "administracion", titulo: "Administración y solicitudes", acciones: [
        "Abrir Administración", "Aceptar o rechazar solicitud de ingreso", "Ver miembros y vetados",
        "Nombrar o quitar moderador", "Expulsar a un integrante o quitar veto", "Editar foto, descripción o categoría",
        "Cambiar privacidad o centro de la comunidad",
      ] },
      { id: "invitaciones", titulo: "Invitaciones", acciones: [
        "Crear invitación", "Copiar invitación", "Abrir WhatsApp", "Ver o descargar QR",
        "Revocar invitación", "Abrir enlace de invitación", "Canjear invitación",
      ] },
      { id: "eventos", titulo: "Eventos", acciones: [
        "Abrir evento o listado", "Ver eventos pasados", "Asistiré", "Quitar asistencia",
        "Cómo llegar", "Agregar al calendario", "Crear evento", "Editar evento", "Cancelar evento", "Ver asistentes",
      ] },
    ],
  },
  {
    id: "chat", titulo: "Chat", descripcion: "Conversaciones, mensajes y confirmaciones de venta",
    grupos: [
      { id: "bandeja", titulo: "Bandeja", acciones: [
        "Abrir bandeja", "Buscar o filtrar conversaciones", "Abrir conversación",
      ] },
      { id: "mensajes", titulo: "Conversación", acciones: [
        medida("Pulsar Enviar mensaje", "chat:enviar_mensaje"), "Mensajes enviados",
        "Adjuntar, quitar o ver fotografía", "Abrir ficha o perfil", "Ver información del contacto",
        "Bloquear, desbloquear o reportar", "Marcar como leído",
      ] },
      { id: "confirmaciones-de-venta", titulo: "Confirmaciones de venta", acciones: [
        medida("Abrir Confirmar venta", "chat:abrir_confirmacion_venta"),
        medida("Pulsar Confirmar venta en el formulario", "chat:enviar_propuesta_venta"),
        medida("Aceptar intención de compra", "chat:aceptar_intencion_venta"),
        medida("Rechazar intención de compra", "chat:rechazar_intencion_compra"),
        medida("Proponer condiciones de venta", "chat:proponer_condiciones_venta"),
        medida("Pulsar Confirmar recepción o servicio", "chat:confirmar_comprador"),
        medida("Pulsar Confirmar venta como vendedor", "chat:confirmar_vendedor"),
        medida("Pulsar Cancelar operación", "chat:cancelar_operacion"),
        resultado("Propuestas de venta registradas", "solicitadas"),
        resultado("Confirmadas por el comprador", "comprador"),
        resultado("Confirmadas por el vendedor", "vendedor"),
        resultado("Ventas completadas", "completadas"),
        resultado("Operaciones canceladas", "canceladas"),
      ] },
    ],
  },
  {
    id: "buscar", titulo: "Buscar", descripcion: "Filtros y resultados de búsqueda",
    grupos: [{ id: "resultados", titulo: "Búsqueda y resultados", acciones: [
      medida("Abrir Buscar", "buscar:vista"), "Ejecutar búsqueda", "Limpiar búsqueda", "Aplicar filtros",
      "Cambiar orden", "Abrir publicación", "Buscar o abrir un perfil",
    ] }],
  },
  {
    id: "perfil", titulo: "Perfil", descripcion: "Perfil, Favoritos y accesos personales",
    grupos: [
      { id: "perfil", titulo: "Perfil y menú de cuenta", acciones: [
        medida("Abrir Perfil", "perfil:vista"), "Editar perfil", "Abrir Mi tienda", "Compartir perfil",
        medida("Abrir menú de cuenta", "perfil:menu"),
      ] },
      { id: "favoritos", titulo: "Favoritos", acciones: [
        medida("Abrir Favoritos", "favoritos:vista"), "Abrir ficha", medida("Agregar o quitar de Favoritos", "favoritos:guardar"),
      ] },
    ],
  },
  {
    id: "actividad", titulo: "Actividad", descripcion: "Notificaciones, citas e historial",
    grupos: [
      { id: "notificaciones", titulo: "Notificaciones", acciones: ["Abrir notificaciones", "Abrir notificación", "Marcar como leídas"] },
      { id: "citas", titulo: "Citas", acciones: [
        "Abrir citas", "Abrir detalle de cita", "Confirmar o rechazar cita", "Reprogramar cita", "Cancelar cita",
      ] },
      { id: "historial", titulo: "Historial y reseñas", acciones: ["Abrir historial", "Abrir operación", "Enviar reseña"] },
    ],
  },
  {
    id: "configuracion", titulo: "Configuración", descripcion: "Preferencias de la aplicación",
    grupos: [{ id: "preferencias", titulo: "Preferencias", acciones: [
      medida("Abrir Configuración", "configuracion:vista"), "Cambiar apariencia", "Abrir preferencias de notificación",
      "Cambiar notificaciones",
    ] }],
  },
  {
    id: "otros", titulo: "Otros espacios", descripcion: "Rankings, tarjetas y ayuda",
    grupos: [
      { id: "rankings", titulo: "Rankings", acciones: ["Abrir rankings", "Cambiar periodo o categoría", "Abrir tienda del ranking"] },
      { id: "tarjetas", titulo: "Tarjetas", acciones: ["Abrir Tarjetas", "Abrir tarjeta de lealtad", "Agregar pase a Wallet"] },
      { id: "ayuda", titulo: "Ayuda", acciones: ["Abrir Centro de ayuda", "Abrir una pregunta"] },
    ],
  },
];

export function seleccionarEstadisticas(seccion?: string, subseccion?: string) {
  const area = seccionesEstadisticas.find(dato => dato.id === seccion);
  return { area, grupo: area?.grupos.find(dato => dato.id === subseccion) };
}

export function enlaceEstadisticas(seccion?: string, subseccion?: string) {
  if (!seccion) return "/admin/estadisticas";
  const parametros = new URLSearchParams({ seccion });
  if (subseccion) parametros.set("subseccion", subseccion);
  return `/admin/estadisticas?${parametros.toString()}`;
}
