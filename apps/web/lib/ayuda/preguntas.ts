import { COMMUNITY_POST_MAX, LIMITES_LEALTAD, TRUST_LEVELS } from "@vicino/shared";
import { MAX_IMAGENES_POR_PUBLICACION } from "@/lib/comunidades/media";
import { MAX_CUENTAS } from "@/lib/cuentas/boveda";
import { MAX_PRODUCT_MEDIA, VIDEO_MAX_SECONDS } from "@/lib/media/product-media-policy";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { PERECEDEROS, PLAZOS_DE_PAGO } from "@/lib/pagos/plazos";
import { PAGO_CON_TARJETA } from "./pago-con-tarjeta";

/**
 * Lo que contesta el Centro de ayuda. Los nombres entre « » son los de la app tal cual: la prueba
 * de al lado busca cada uno en el código, para que la ayuda no mande a un botón que ya no existe.
 */
export interface Pregunta {
  /** Va en la dirección: /centro-de-ayuda#id. */
  id: string;
  pregunta: string;
  pasos?: readonly string[];
  /** Con pasos, se lee después de ellos. */
  texto?: string;
  enlace?: { href: string; texto: string };
  /** Lleva dónde bajar la app. El texto no nombra las tiendas: la ayuda también se lee dentro de la app. */
  tiendas?: true;
}

export interface TemaDeAyuda {
  id: string;
  titulo: string;
  preguntas: readonly Pregunta[];
}

/** Las que contestan otra cosa cuando se puede pagar con tarjeta llevan aquí esa respuesta, junto a la de hoy. */
interface TemaSegunElPago extends TemaDeAyuda {
  preguntas: readonly (Pregunta & { conTarjeta?: Pick<Pregunta, "pasos" | "texto" | "enlace"> })[];
}

export const CORREO_DE_SOPORTE = "admin@vicinomarket.com";

/** Su pestaña del inicio. /comunidades también llega ahí, pero con otro viaje en el que no se ve nada. */
const COMUNIDADES = "/?feed=comunidades";

export const CONSEJOS_DE_SEGURIDAD: readonly string[] = [
  "Véanse de día y en un lugar público. Si vas a una casa o te visitan, que alguien lo sepa.",
  "Revisa el producto o el trabajo antes de pagar.",
  "No mandes dinero por adelantado a quien no conoces, aunque te apure o te ofrezca un descuento.",
  "Habla y acuerda por el chat de VICINO: así queda por escrito.",
  "Nunca compartas tu contraseña ni un código que te llegue por correo. Nadie de VICINO te los va a pedir por mensaje.",
  "Si algo no te da confianza, no sigas: reporta a la persona y bloquéala.",
];

const nivelesConPuntos = Object.values(TRUST_LEVELS)
  .map(({ label, minPoints }) => (minPoints === 0 ? label : `${label} (${minPoints})`))
  .join(", ");

const TEMAS: readonly TemaSegunElPago[] = [
  {
    id: "comprar",
    titulo: "Comprar",
    preguntas: [
      {
        id: "como-comprar",
        pregunta: "¿Cómo compro algo?",
        pasos: [
          "Abre la publicación y toca «Quiero comprarlo» (en servicios, «Me interesa»). Se abre el chat y se le avisa a quien vende.",
          "Acuerden por el chat el precio, cómo vas a pagar y dónde se ven.",
          "Revisa que todo esté bien y paga directo a la otra persona.",
          "Quien vende confirma la venta en el chat. Después toca tú «Confirmar recepción» o «Confirmar servicio recibido»: la venta queda completa y ya pueden calificarse.",
        ],
        texto: "Si solo quieres preguntar, toca el botón del globo de mensaje; en computadora dice «Contactar Vendedor».",
        enlace: { href: "/buscar", texto: "Buscar algo" },
        conTarjeta: {
          pasos: [
            "Abre la publicación y toca «Quiero comprarlo» (en servicios, «Me interesa»). Se abre el chat y se le avisa a quien vende.",
            "Acuerden por el chat el precio, cómo vas a pagar y dónde se ven.",
            "Revisa que todo esté bien y paga directo a la otra persona. Algunos vendedores también aceptan tarjeta: si confirman ellos primero la venta, te sale «Pagar al recibir» en el chat.",
            "Quien vende confirma la venta en el chat. Después toca tú «Confirmar recepción» o «Confirmar servicio recibido»: la venta queda completa y ya pueden calificarse. Si pagaste con tarjeta, se completa sola al cobrarse.",
          ],
        },
      },
      {
        id: "como-se-paga",
        pregunta: "¿Cómo se paga?",
        texto: "Directo a la otra persona, como lo acuerden en el chat. VICINO no procesa pagos ni cobra comisión por las ventas. Las formas de pago que ves en un perfil son solo información.",
        conTarjeta: {
          texto: "Directo a la otra persona, como lo acuerden en el chat. Algunos vendedores también aceptan tarjeta con «Pagar al recibir»: tu banco aparta el monto y se cobra cuando revisas el producto y das tu código. VICINO nunca recibe tu dinero ni cobra comisión por las ventas. Las formas de pago que ves en un perfil son solo información.",
          enlace: { href: "#pago-con-tarjeta", texto: "Más sobre el pago con tarjeta" },
        },
      },
      {
        id: "buscar-y-filtrar",
        pregunta: "¿Cómo busco y filtro?",
        pasos: [
          "Toca «Buscar» y escribe lo que quieres.",
          "Toca «Filtros» para elegir productos o servicios, categorías, precio y orden.",
          "Para cambiar la zona o la distancia, toca «Ubicación» ahí mismo.",
          "Toca «Aplicar».",
        ],
        enlace: { href: "/buscar", texto: "Ir a Buscar" },
      },
      {
        id: "no-encuentro",
        pregunta: "¿Qué hago si no encuentro lo que busco?",
        texto: "Prueba con otras palabras o quita filtros. Si aun así no hay resultados, toca «Pedirlo»: publicas lo que buscas y quienes venden cerca pueden mandarte su oferta.",
        enlace: { href: "/?feed=solicitudes", texto: "Ver Solicitudes" },
      },
      {
        id: "publicar-una-solicitud",
        pregunta: "¿Cómo publico una solicitud y cuánto dura?",
        pasos: [
          "En el inicio, entra a «Solicitudes» y toca el botón de más.",
          "Escribe qué buscas y elige de 1 a 3 categorías. La descripción, el presupuesto y la foto son opcionales.",
          "Elige la ubicación y cuánto dura: 24 horas, 3 días o 1 semana.",
          "Toca «Publicar solicitud».",
        ],
        enlace: { href: "/?feed=solicitudes", texto: "Ir a Solicitudes" },
      },
      {
        id: "quien-ve-mi-solicitud",
        pregunta: "¿Quién ve mi solicitud y las ofertas que recibo?",
        texto: "Tu solicitud la puede ver cualquiera, incluso sin cuenta: no pongas ahí tu teléfono ni tu dirección. Tu ubicación exacta no se muestra. Cada oferta solo la ven tú y quien te la hizo. Para contestarla, toca «Escribirle».",
      },
      {
        id: "cerrar-una-solicitud",
        pregunta: "¿Cómo cierro una solicitud?",
        texto: "En «Solicitudes», elige «Mis solicitudes», abre la tuya y toca «Cerrar solicitud». Deja de recibir ofertas, les avisamos a quienes te hicieron una, y ya no se puede volver a abrir. Si no la cierras, termina sola cuando se acaba el tiempo que elegiste. Si después quieres pedir lo mismo, toca «Volver a pedir» en «Mis solicitudes».",
      },
      {
        id: "agendar-una-cita",
        pregunta: "¿Cómo agendo, cambio o cancelo una cita?",
        texto: "En los servicios que aceptan citas, toca «Agendar cita», elige día y hora y confirma: queda confirmada en ese momento. Para cancelarla, ábrela en «Mis citas» y toca «Cancelar cita» antes de la hora en que empieza. Para cambiarla, cancélala y agenda otra.",
        enlace: { href: "/citas", texto: "Ver mis citas" },
      },
      {
        id: "usar-un-cupon",
        pregunta: "¿Cómo uso un cupón?",
        texto: "El descuento no se aplica solo. Dile a quien vende que quieres usarlo y acuerden el precio en el chat antes de confirmar la venta.",
      },
    ],
  },
  {
    id: "vender",
    titulo: "Vender",
    preguntas: [
      {
        id: "como-publicar",
        pregunta: "¿Cómo publico algo?",
        pasos: [
          "Toca «Vender». La primera vez te pide activar tu perfil de vendedor.",
          "Elige «Producto físico», «Servicio local» o «Renta o inmueble».",
          "Pon título, precio, de 1 a 3 categorías, tu zona en el mapa y cómo lo entregas.",
          "Agrega fotos o videos y toca «Publicar». Puedes publicar sin foto y agregarla después.",
        ],
        enlace: { href: "/vender", texto: "Publicar algo" },
      },
      {
        id: "fotos-y-videos",
        pregunta: "¿Cuántas fotos y videos puedo subir?",
        texto: `Puedes subir hasta ${MAX_PRODUCT_MEDIA} archivos entre fotos y videos. Cada video dura ${VIDEO_MAX_SECONDS} segundos como máximo. Las fotos pueden ser JPG, PNG o WebP; los videos, MP4, MOV o WebM.`,
      },
      {
        id: "tipos-de-precio",
        pregunta: "¿Qué diferencia hay entre precio fijo, cotización y reservación?",
        texto: "Con «Precio fijo» tu publicación enseña el precio, y puedes decir si es por hora, día, noche, mes, pieza o kilo; si aceptas ofertas, marca «Precio negociable». Con «Cotización» no se ve precio y te preguntan por el chat. «Reservación» es para servicios: tampoco enseña precio y deja agendar citas.",
      },
      {
        id: "editar-una-publicacion",
        pregunta: "¿Cómo edito, escondo o borro una publicación?",
        pasos: [
          "Entra a «Mis publicaciones».",
          "Toca el lápiz para editarla, el ojo para esconderla o volver a mostrarla, o el bote de basura para borrarla. Borrar no se puede deshacer.",
          "Si se te acabó un producto, toca «Marcar agotada»; cuando tengas otra vez, «Volver a vender».",
        ],
        enlace: { href: "/seller/listings", texto: "Ir a Mis publicaciones" },
      },
      {
        id: "compartir-y-qr",
        pregunta: "¿Cómo comparto mi publicación o saco su código QR?",
        texto: "En el celular, abre tu publicación y en su menú toca «Enlace y QR». En computadora, el botón está en «Mis publicaciones». Quien abra el enlace necesita entrar a VICINO para verla.",
        enlace: { href: "/seller/listings", texto: "Ir a Mis publicaciones" },
      },
      {
        id: "registrar-una-venta",
        pregunta: "¿Cómo registro una venta?",
        pasos: [
          "En el chat con esa persona, toca «Confirmar venta».",
          "Revisa el producto, la cantidad y el precio, y envíalo.",
          "La otra persona confirma en el mismo chat y queda como «Venta completada».",
        ],
        texto: "Si no contesta en 72 horas, la venta vence.",
        enlace: { href: "/chat", texto: "Ir a mis chats" },
      },
      {
        id: "cancelar-una-venta",
        pregunta: "¿Qué pasa si cancelo una venta?",
        texto: "Antes de completarse puedes tocar «Cancelar confirmación», si tú la iniciaste, o «Rechazar venta». Se le avisa a la otra persona, salvo que haya un bloqueo entre ustedes o su conversación ya no esté disponible. No se puede deshacer y, si la venta ya estaba registrada, te resta puntos de confianza. Una venta completada ya no se cancela.",
        conTarjeta: {
          texto: "Antes de completarse puedes tocar «Cancelar confirmación», si tú la iniciaste, o «Rechazar venta». Se le avisa a la otra persona, salvo que haya un bloqueo entre ustedes o su conversación ya no esté disponible. No se puede deshacer y, si la venta ya estaba registrada, te resta puntos de confianza. Una venta completada ya no se cancela. Si ya se empezó a pagar con tarjeta, en lugar de esos botones sale «Cancelar pago».",
        },
      },
      {
        id: "tarjeta-de-lealtad",
        pregunta: "¿Cómo funciona la tarjeta de lealtad?",
        pasos: [
          `En tu panel de vendedor entra a «Lealtad» y toca «Crear mi programa». Escribe el premio, la meta (de ${LIMITES_LEALTAD.metaMin} a ${LIMITES_LEALTAD.metaMax} sellos) y las condiciones.`,
          "Guárdalo y toca «Publicar programa». Tus clientes se unen desde tu perfil.",
          "Desde que se unen, cada compra confirmada en VICINO les suma un sello.",
          "Al llegar a la meta, tu cliente te enseña un código de 6 dígitos. Escríbelo en «Confirmar un canje» y entrega el premio.",
        ],
        enlace: { href: "/seller/lealtad", texto: "Ir a Lealtad" },
      },
      {
        id: "verificar-mi-identidad",
        pregunta: "¿Qué documentos pide la verificación de identidad?",
        texto: "Tu INE o tu credencial universitaria, por los dos lados, y una selfie. El nombre de tu perfil debe ser el del documento. Cuando el equipo de VICINO la aprueba, tu cuenta lleva el sello «Verificado». En el Aviso de Privacidad puedes leer para qué se usan y cómo pedir que se borren.",
        enlace: { href: "/seller/verificacion", texto: "Verificar mi identidad" },
      },
    ],
  },
  {
    id: "resenas-y-confianza",
    titulo: "Reseñas y confianza",
    preguntas: [
      {
        id: "dejar-una-resena",
        pregunta: "¿Cómo dejo una reseña?",
        texto: "Cuando una venta se completa, las dos personas pueden calificarse desde el chat con «Escribir reseña verificada». Es una por venta y ya enviada no se puede cambiar: revísala antes.",
      },
      {
        id: "responder-una-resena",
        pregunta: "¿Puedo responder una reseña que me dejaron?",
        texto: "Sí. En las reseñas de tu panel de vendedor, toca «Responder». Después puedes cambiar tu respuesta con «Editar».",
        enlace: { href: "/seller/reviews", texto: "Ver mis reseñas" },
      },
      {
        id: "niveles-de-confianza",
        pregunta: "¿Qué son los niveles de confianza?",
        texto: `Los puntos se ganan al completar ventas, recibir buenas reseñas, calificar a la otra persona y verificar tu identidad. Se pierden al cancelar ventas o con reseñas de 1 estrella. Los niveles son: ${nivelesConPuntos}. Un nivel habla de actividad, no de identidad. Quien mostró su identificación y el equipo de VICINO la aprobó lleva además el sello morado «Verificado».`,
      },
    ],
  },
  {
    id: "ubicacion",
    titulo: "Tu zona",
    preguntas: [
      {
        id: "elegir-mi-zona",
        pregunta: "¿Cómo elijo o cambio mi zona?",
        pasos: [
          "En el inicio, toca el nombre de tu zona o «Activar ubicación».",
          "Busca tu colonia o dirección, o toca «Usar mi ubicación actual».",
          "En «Radio de búsqueda general», elige de 1 a 50 km.",
          "Toca la palomita para guardar.",
        ],
        texto: "Si no quieres dar permiso de ubicación, basta con escribir tu colonia. Para quitar la que guardaste, toca «Quitar mi ubicación» ahí mismo.",
        enlace: { href: "/", texto: "Ir al inicio" },
      },
      {
        id: "quien-ve-mi-ubicacion",
        pregunta: "¿Los demás ven mi ubicación exacta?",
        texto: "No. En tus publicaciones se ve una zona aproximada, y en las solicitudes, una distancia aproximada. El punto exacto solo se muestra en locales que VICINO ya revisó. Lo que escribas en «Zona» en tu perfil sí lo ve cualquiera: no pongas tu dirección.",
      },
    ],
  },
  {
    id: "comunidades",
    titulo: "Comunidades",
    preguntas: [
      {
        id: "unirme-a-una-comunidad",
        pregunta: "¿Qué es una comunidad y cómo me uno?",
        texto: "Es un grupo de gente de una zona, con su muro y sus eventos. En «Descubrir» ves las que te quedan cerca, y arriba puedes buscar una por su nombre. Si es pública, toca «Únete» y ya estás dentro. Si es privada, toca «Solicitar unirse» y espera a que te acepten.",
        enlace: { href: COMUNIDADES, texto: "Ver comunidades" },
      },
      {
        id: "crear-una-comunidad",
        pregunta: "¿Cómo creo una comunidad?",
        pasos: [
          "En Comunidades, toca «Fundar comunidad».",
          "Escribe el nombre (después no se puede cambiar) y elige la categoría.",
          "Decide si será «Comunidad privada» y marca su centro en el mapa.",
          "Toca «Fundar comunidad».",
        ],
        texto: "Puedes fundar hasta 3, con al menos 1 km entre una y otra.",
        enlace: { href: COMUNIDADES, texto: "Ir a Comunidades" },
      },
      {
        id: "administrar-una-comunidad",
        pregunta: "¿Cómo invito gente y administro mi comunidad?",
        texto: "Dentro de la comunidad, toca «Administrar». En «Invitar» creas un enlace o un código QR que puedes apagar cuando quieras. Ahí también aceptas solicitudes, creas eventos y nombras hasta 5 moderadores para que te ayuden.",
      },
      {
        id: "publicar-en-el-muro",
        pregunta: "¿Cómo publico o borro algo en el muro?",
        texto: `Únete, escribe en «Comparte algo con…» y toca «Publicar». Caben hasta ${COMMUNITY_POST_MAX} letras y ${MAX_IMAGENES_POR_PUBLICACION} fotos. Para borrar algo tuyo, abre las opciones de tu publicación y toca «Borrar publicación»; en un comentario, toca «Borrar».`,
      },
      {
        id: "ir-a-un-evento",
        pregunta: "¿Cómo aviso que voy a un evento?",
        texto: "Únete a la comunidad, abre el evento y toca «Asistiré». Te lo recordamos un día antes y dos horas antes. Si cambias de opinión, tócalo otra vez. Algunos eventos tienen cupo.",
      },
      {
        id: "salir-de-una-comunidad",
        pregunta: "¿Cómo me salgo de una comunidad, se la paso a alguien o la elimino?",
        texto: `Dentro de la comunidad, toca el icono de salir y confirma. Si tú la administras, le toca a quien lleve más tiempo entre los moderadores o, si no hay, entre los miembros; si no hay nadie más, la comunidad se archiva. Para elegir tú a quién, toca antes «Administrar» y ve a «Pasar la comunidad». Para eliminarla, ve ahí mismo a «Eliminar comunidad»: desaparece para todos y se cancelan sus eventos. Si fue un error, escribe a ${CORREO_DE_SOPORTE}.`,
      },
    ],
  },
  {
    id: "cuenta",
    titulo: "Tu cuenta y tus avisos",
    preguntas: [
      {
        id: "app-para-el-telefono",
        pregunta: "¿Hay app para el teléfono?",
        texto: "Sí, se llama VICINO. También puedes usarlo desde el navegador, con la misma cuenta.",
        tiendas: true,
      },
      {
        id: "cambiar-mi-contrasena",
        pregunta: "¿Cómo cambio o recupero mi contraseña?",
        pasos: [
          "Escribe el correo de tu cuenta y toca «Enviar enlace de recuperación».",
          "Abre el correo más reciente y toca el enlace.",
          "Escribe tu contraseña nueva.",
        ],
        texto: `Si ya no puedes abrir ese correo, escribe a ${CORREO_DE_SOPORTE}.`,
        enlace: { href: "/forgot-password", texto: "Pedir el enlace" },
      },
      {
        id: "no-me-llega-el-correo",
        pregunta: "No me llega el correo de VICINO, ¿qué hago?",
        texto: `Espera unos minutos y revisa la carpeta de spam o no deseados. Si estás creando tu cuenta, toca «Enviar otro código» cuando aparezca. También puedes entrar con Google o con Apple. Si sigue sin llegar, escribe a ${CORREO_DE_SOPORTE}.`,
      },
      {
        id: "editar-mi-perfil",
        pregunta: "¿Cómo cambio mi foto, mi nombre o los enlaces de mi negocio?",
        texto: "En Configuración, entra a «Editar perfil», elige el dato, cámbialo y toca «Listo». La foto, el «Modo Vendedor» y los métodos de pago se guardan con «Guardar cambios». El WhatsApp, Google Maps y las redes de tu negocio aparecen con el «Modo Vendedor» encendido. El correo de la cuenta no se puede cambiar.",
        enlace: { href: "/perfil/editar", texto: "Editar mi perfil" },
      },
      {
        id: "varias-cuentas",
        pregunta: "¿Puedo tener varias cuentas en el mismo teléfono?",
        texto: `Sí, hasta ${MAX_CUENTAS}. Abre el menú «Mi cuenta», toca tu nombre y luego «Agregar cuenta». Ahí mismo cambias de una a otra.`,
      },
      {
        id: "no-suenan-los-avisos",
        pregunta: "¿Por qué no me suenan los avisos?",
        pasos: [
          "Usa la app instalada: desde el navegador los avisos no suenan.",
          "En los ajustes de tu teléfono, busca VICINO y permite las notificaciones.",
          "En Configuración, «Notificaciones», enciende «Mensajes de chat», «Ventas y citas» y «Comunidades».",
        ],
        texto: "De tus comunidades solo suenan los recordatorios de los eventos a los que vas; lo demás lo ves en la campana.",
        enlace: { href: "/configuracion/notificaciones", texto: "Revisar mis avisos" },
        tiendas: true,
      },
      {
        id: "perdi-mi-telefono",
        pregunta: "¿Cómo cierro sesión si perdí mi teléfono?",
        texto: "Entra a tu cuenta desde otro teléfono o computadora y, en Configuración, toca «Cerrar sesión»: se cierra también en tus otros dispositivos. Después cambia tu contraseña.",
        enlace: { href: "/configuracion", texto: "Ir a Configuración" },
      },
      {
        id: "eliminar-mi-cuenta",
        pregunta: "¿Cómo elimino mi cuenta?",
        texto: "En Configuración, toca «Eliminar mi cuenta», escribe ELIMINAR y confirma. No se puede deshacer: si necesitas algo de tus chats o tus ventas, guárdalo antes.",
        enlace: { href: "/eliminar-cuenta", texto: "Ver qué se borra" },
        conTarjeta: {
          texto: `En Configuración, toca «Eliminar mi cuenta», escribe ELIMINAR y confirma. No se puede deshacer: si necesitas algo de tus chats o tus ventas, guárdalo antes. Si compraste o vendiste con tarjeta, podrás eliminarla ${PLAZOS_DE_PAGO.borrarMiCuenta} después del último pago, aunque se haya cancelado.`,
        },
      },
    ],
  },
  {
    id: "problemas",
    titulo: "Si algo sale mal",
    preguntas: [
      {
        id: "problema-con-una-compra",
        pregunta: "¿Qué hago si tuve un problema con una compra o una venta?",
        texto: `Primero háblalo por el chat. Si hubo engaño o malos tratos, reporta a la persona y escribe a ${CORREO_DE_SOPORTE} contando qué pasó. VICINO no participa en el pago ni garantiza la compra.`,
        conTarjeta: {
          texto: `Primero háblalo por el chat. Si pagaste con tarjeta, toca ahí «Reportar un problema»: puedes hasta ${PLAZOS_DE_PAGO.reclamar} después de que se cobra, o ${PLAZOS_DE_PAGO.reclamarPerecedero} si es ${PERECEDEROS}. Si hubo engaño o malos tratos, reporta a la persona y escribe a ${CORREO_DE_SOPORTE} contando qué pasó. VICINO no recibe el dinero ni garantiza la compra.`,
        },
      },
      {
        id: "reportar",
        pregunta: "¿Cómo reporto a alguien, una publicación o un mensaje?",
        pasos: [
          "Abre las opciones de la publicación, el perfil o el mensaje y toca la que empieza con «Reportar».",
          "Elige el motivo y, si quieres, cuenta qué pasó.",
          "Toca «Enviar reporte».",
        ],
        texto: "La otra persona no sabe quién la reportó. Si alguien está en peligro, llama al 911.",
      },
      {
        id: "bloquear-y-desbloquear",
        pregunta: "¿Cómo bloqueo o desbloqueo a alguien?",
        texto: "En el perfil de la persona, toca los tres puntos y elige «Bloquear usuario». Ya no podrán escribirse, y ninguno verá el perfil ni las publicaciones del otro. Si tenían una venta por confirmar, la puedes cancelar en el chat que tenían. Para deshacer el bloqueo, entra a Configuración, «Personas bloqueadas», y toca «Desbloquear».",
      },
      {
        id: "falla-de-seguridad",
        pregunta: "¿A quién le aviso si encontré una falla de seguridad?",
        texto: `Escribe a ${CORREO_DE_SOPORTE} y cuéntanos qué viste y cómo llegaste ahí. Si puedes, manda una captura. No entres a cuentas de otras personas para probarla.`,
      },
    ],
  },
];

/** La ayuda con el pago con tarjeta encendido o apagado. Apagado no lo nombra: nadie lo encontraría en la app. */
export function temasDeAyuda(hayTarjeta: boolean): readonly TemaDeAyuda[] {
  const temas = TEMAS.map((tema) => ({
    ...tema,
    preguntas: tema.preguntas.map(({ conTarjeta, ...pregunta }) => (hayTarjeta ? { ...pregunta, ...conTarjeta } : pregunta)),
  }));
  return hayTarjeta ? temas.flatMap((tema) => (tema.id === "vender" ? [tema, PAGO_CON_TARJETA] : [tema])) : temas;
}

export const TEMAS_DE_AYUDA = temasDeAyuda(pagosHabilitado());
