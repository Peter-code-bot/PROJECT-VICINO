import { PANEL_DE_STRIPE } from "@/lib/pagos/acciones";
import { PERECEDEROS, PLAZOS_DE_PAGO as PLAZOS, TOPES_DE_PAGO as TOPES } from "@/lib/pagos/plazos";
import type { TemaDeAyuda } from "./preguntas";

/** Solo sale con el pago con tarjeta encendido. El dinero lo aparta el banco y lo cobra quien vende: VICINO no lo toca. */
export const PAGO_CON_TARJETA: TemaDeAyuda = {
  id: "pago-con-tarjeta",
  titulo: "Pago con tarjeta",
  preguntas: [
    {
      id: "pagar-con-tarjeta",
      pregunta: "¿Cómo pago con tarjeta?",
      pasos: [
        "Acuerda la compra por el chat y deja que quien vende confirme primero la venta. Cuando lo haga, toca «Pagar al recibir».",
        "Escribe los datos de tu tarjeta y toca «Apartar el pago». Tu banco aparta el monto; todavía no se cobra.",
        "Al verse, revisa el producto. Si está bien, toca «Ya estoy con el vendedor» y dale tu código.",
        "Llévatelo cuando diga «Cobrado».",
      ],
      texto: `Solo algunos vendedores aceptan tarjeta, y solo en productos que se entregan en persona, de ${TOPES.minimo} a ${TOPES.maximo}. En las primeras ${TOPES.primerasVentas} ventas con tarjeta de cada vendedor, hasta ${TOPES.maximoPrimerasVentas}. Tienes ${PLAZOS.apartar} para apartar el pago, o ${PLAZOS.apartarPerecedero} si es ${PERECEDEROS}. Si no te sale el botón, esa compra se paga directo a la otra persona.`,
    },
    {
      id: "que-es-el-apartado",
      pregunta: "¿Qué quiere decir que mi banco aparta el monto?",
      texto: "Tu banco reserva ese dinero en tu tarjeta: no lo puedes usar, pero todavía no se cobra. Se cobra cuando das tu código. Si la venta se cancela o no hay entrega, tu banco lo libera, aunque algunos tardan unos días. Con tarjeta de débito, mientras tanto puede verse como un cargo. VICINO nunca recibe ni guarda tu dinero.",
    },
    {
      id: "codigo-de-entrega",
      pregunta: "¿Qué es el código y cuándo lo doy?",
      texto: `Son ${TOPES.digitosDelCodigo} números que te salen en el chat al tocar «Ya estoy con el vendedor». Con ellos se cobra el pago: dalos solo en persona, cuando ya revisaste el producto, y nunca por mensaje. Duran ${PLAZOS.codigo}; si se vencen, toca otra vez el botón y te salen otros.`,
    },
    {
      id: "pago-sin-entrega",
      pregunta: "¿Qué pasa si aparté el pago y no me entregan?",
      texto: `No des tu código: sin él no se cobra. Si pasan ${PLAZOS.entrega} sin entrega, el pago se cancela solo y tu banco libera el monto, aunque algunos tardan unos días. Si no quieres esperar, toca «Cancelar pago»: también se cancela la venta y te resta puntos de confianza. Si ya diste tu código y no te entregaron el producto, toca «Reportar un problema».`,
    },
    {
      id: "reclamar-un-pago",
      pregunta: "¿Cómo reclamo un pago con tarjeta y cuánto tiempo tengo?",
      pasos: [
        "Abre el chat de esa compra y toca «Reportar un problema».",
        `Elige el motivo y cuenta qué pasó. Puedes agregar hasta ${TOPES.fotosDelReclamo} fotos.`,
        "Toca «Enviar reclamo».",
      ],
      texto: `Tienes hasta ${PLAZOS.reclamar} después de que se cobra, o ${PLAZOS.reclamarPerecedero} si es ${PERECEDEROS}. Quien vende tiene el mismo tiempo para contestar. El equipo de VICINO lo revisa y decide si se te devuelve todo, una parte o nada.`,
    },
    {
      id: "devoluciones-con-tarjeta",
      pregunta: "¿Cómo me devuelven un pago con tarjeta?",
      texto: "Pídelo con «Reportar un problema», en el chat de esa compra. Si se aprueba, el dinero regresa a la misma tarjeta con la que pagaste. Tu banco puede tardar varios días en mostrarlo.",
    },
    {
      id: "nombre-en-mi-estado-de-cuenta",
      pregunta: "¿Qué nombre sale en mi estado de cuenta?",
      texto: "El que registró quien te vendió, no VICINO. Puede ser su nombre, el de su negocio o la dirección de su página web, y no siempre es igual al de su perfil. Si no reconoces un cargo, compara el monto y la fecha con los pagos de tus chats.",
    },
    {
      id: "cobrar-con-tarjeta",
      pregunta: "¿Cómo empiezo a cobrar con tarjeta?",
      pasos: [
        "En Configuración, entra a «Cobros con tarjeta». Si no te sale, tu cuenta todavía no puede cobrar con tarjeta.",
        "Toca «Activar Pago al recibir» y llena tus datos en la página de Stripe, el procesador de pagos. Ten a la mano tu RFC, tu CLABE, tu INE vigente y un teléfono que puedan ver tus clientes.",
        "Cuando ya esté activo, confirma tú primero la venta en el chat, antes de entregar: a quien te compra le sale «Pagar al recibir». Si esa persona la confirmó antes que tú, ya no se puede pagar con tarjeta: al confirmarla tú, la venta queda completa.",
        "Al verse, pídele su código, toca «Teclear código» y entrega cuando diga «Cobrado».",
      ],
      texto: `Solo vale para productos que se entregan en persona, no para servicios, rentas ni inmuebles. Puedes cobrar de ${TOPES.minimo} a ${TOPES.maximo} por venta y hasta ${TOPES.semanaDelVendedor} en 7 días. En tus primeras ${TOPES.primerasVentas} ventas con tarjeta, hasta ${TOPES.maximoPrimerasVentas} cada una. Stripe cobra su tarifa por cada pago con tarjeta.`,
      enlace: { href: "/configuracion", texto: "Ir a Configuración" },
    },
    {
      id: "pagina-web-para-stripe",
      pregunta: "¿Qué pongo si Stripe me pide una página web y no tengo?",
      pasos: [
        "Pon el enlace de tu página pública de VICINO. Para copiarlo, abre tu perfil, toca los tres puntos y elige «Compartir perfil».",
        "Antes de darlo, revisa que tengas al menos una publicación activa: Stripe busca ahí lo que vendes.",
      ],
      texto: "También puedes poner el enlace completo de tu página de Facebook o Instagram, si se ve sin contraseña. Stripe decide si la acepta; si te pide otra cosa, sigue lo que diga su página.",
    },
    {
      id: "nombre-que-ve-quien-me-compra",
      pregunta: "¿Qué nombre ve en su estado de cuenta quien me compra?",
      texto: "El que tú registres en Stripe, no el de VICINO. Pon tu nombre o el de tu negocio, como te conocen tus clientes: quien no reconoce un cargo lo reclama a su banco. Si no pones ninguno, puede salir la dirección de la página web que diste.",
    },
    {
      id: "cuando-llega-mi-dinero",
      pregunta: "¿Cuándo me llega el dinero de una venta con tarjeta?",
      texto: "Stripe lo deposita en la CLABE que registraste, ya sin su tarifa. La fecha de cada depósito sale en tu panel de Stripe; el primero suele tardar más. Ese dinero nunca pasa por VICINO.",
      enlace: { href: PANEL_DE_STRIPE, texto: "Abrir mi panel de Stripe" },
    },
    {
      id: "devolver-un-pago",
      pregunta: "¿Cómo devuelvo un pago con tarjeta si yo vendí?",
      texto: "Pídele a quien te compró que toque «Reportar un problema» dentro de su plazo y contesta que estás de acuerdo. El equipo de VICINO lo revisa y el dinero sale de tu saldo de Stripe. Stripe no regresa la tarifa que ya cobró. No lo devuelvas tú desde tu panel de Stripe: esa compra entra en revisión y tus cobros con tarjeta se pausan.",
    },
  ],
};
