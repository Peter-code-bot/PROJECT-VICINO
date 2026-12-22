/**
 * Los avisos de una cita, en los archivos reales:
 *
 *   - quien cancela no deja plantada a la otra persona: le llega un aviso en
 *     la campana y un mensaje en el chat, que es el que suena en el telefono;
 *   - el agendador enseña los horarios que ya aparto otra persona;
 *   - «Confirmar y Agendar» siempre contesta algo, tambien sin sesion.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { getNotificationHref } from "./notificaciones/destino";
import { buscarElementos, cargarReal, sentryEspia } from "./pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "./pruebas/pintar-cliente";
import { crearSupabaseFalso, type OpcionesSupabaseFalso, type RespuestaFalsa } from "./pruebas/supabase-falso";

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const CHAT = "00000000-0000-4000-8000-00000000000c";
const CITA = {
  id: "00000000-0000-4000-8000-00000000000d", buyer_id: COMPRA, seller_id: VENDE, status: "confirmed",
  appointment_date: "2099-12-24", appointment_start: "16:00:00", products_services: { titulo: "Corte de pelo" },
};
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo de prueba" } };

/** Cancela la cita como `quien` y junta lo que se escribio, con cada cliente. */
async function cancelar(quien: string, fallan: { cita?: boolean; campana?: boolean; mensaje?: boolean } = {}, chats = [{ id: CHAT }]) {
  const sesion = crearSupabaseFalso({
    usuario: { id: quien },
    tablas: { appointments: [CITA], chats, messages: [{ id: "m1" }] },
    errores: fallan.mensaje ? { messages: FALLO } : {},
  });
  const sinCancelar = crearSupabaseFalso({ usuario: { id: quien }, errores: { appointments: FALLO } }).cliente;
  const servicio = crearSupabaseFalso({ usuario: null, errores: fallan.campana ? { notifications: FALLO } : {} });
  const sentry = sentryEspia();
  const { cancelAppointment } = await cargarReal<{ cancelAppointment: (id: string) => Promise<{ ok: boolean; message?: string }> }>(
    "app/(marketplace)/citas/[id]/actions.ts",
    {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/revalidate-session": { revalidatePath: async () => {} },
        "@/lib/supabase/server": {
          createClient: async () => !fallan.cita ? sesion.cliente : {
            ...sesion.cliente,
            from: (tabla: string) => ({
              select: (columnas: string) => sesion.cliente.from(tabla).select(columnas),
              update: (fila: object) => sinCancelar.from(tabla).update(fila),
            }),
          },
        },
        "@/lib/supabase/admin": { createAdminClient: () => servicio.cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: {} },
      },
    },
  );
  const respuesta = await cancelAppointment(CITA.id);
  const escrito = (peticiones: typeof sesion.peticiones, tabla: string) =>
    peticiones.filter(({ metodo, recurso }) => metodo === "POST" && recurso === tabla).map(({ cuerpo }) => cuerpo as Record<string, unknown>);
  return {
    respuesta, sentry,
    campana: escrito(servicio.peticiones, "notifications"),
    mensajes: escrito(sesion.peticiones, "messages"),
    buscoElChat: sesion.peticiones.find(({ recurso }) => recurso === "chats")?.url ?? "",
  };
}

test("quien cancela una cita le avisa a la otra persona, en la campana y en el chat", async () => {
  for (const [quien, otra] of [[COMPRA, VENDE], [VENDE, COMPRA]] as const) {
    const { respuesta, campana, mensajes, buscoElChat } = await cancelar(quien);
    assert.deepEqual(respuesta, { ok: true });

    assert.equal(campana.length, 1);
    assert.equal(campana[0]?.user_id, otra);
    assert.equal(campana[0]?.tipo, "cita_cancelada");
    assert.match(String(campana[0]?.mensaje), /Corte de pelo.*24\/12.*4:00 PM/);
    assert.equal(getNotificationHref("cita_cancelada", campana[0]?.data as Record<string, unknown>), `/citas/${CITA.id}`);

    assert.equal(mensajes.length, 1);
    assert.deepEqual([mensajes[0]?.chat_id, mensajes[0]?.autor_id], [CHAT, quien]);
    assert.match(String(mensajes[0]?.texto), /Cancelé la cita.*Corte de pelo.*24\/12.*4:00 PM/);
    // El chat de la pareja pudo abrirlo cualquiera de las dos.
    const filtro = decodeURIComponent(buscoElChat);
    assert.ok(filtro.includes(`comprador_id.eq.${COMPRA},vendedor_id.eq.${VENDE}`), filtro);
    assert.ok(filtro.includes(`comprador_id.eq.${VENDE},vendedor_id.eq.${COMPRA}`), filtro);
  }
});

test("un aviso que falla no deshace la cancelacion ni se lleva al otro aviso", async () => {
  const sinCampana = await cancelar(COMPRA, { campana: true });
  assert.deepEqual(sinCampana.respuesta, { ok: true });
  assert.equal(sinCampana.mensajes.length, 1);
  assert.equal(sinCampana.sentry.captureException.llamadas.length, 1, "alguien tiene que enterarse de que no se aviso");

  const sinMensaje = await cancelar(COMPRA, { mensaje: true });
  assert.deepEqual(sinMensaje.respuesta, { ok: true });
  assert.equal(sinMensaje.campana.length, 1);

  const sinChat = await cancelar(COMPRA, {}, []);
  assert.deepEqual(sinChat.respuesta, { ok: true });
  assert.deepEqual([sinChat.campana.length, sinChat.mensajes.length], [1, 0]);
});

test("si la cita no se cancelo, no se avisa", async () => {
  const { respuesta, campana, mensajes } = await cancelar(COMPRA, { cita: true });
  assert.equal(respuesta.ok, false);
  assert.deepEqual([campana.length, mensajes.length], [0, 0]);
});

/** El agendador abierto, con un servicio de 9:00 a 13:00 en turnos de una hora. */
async function agendador(
  { getUser, avisar = async () => ({}), ...opciones }: Partial<OpcionesSupabaseFalso> & {
    getUser?: () => Promise<unknown>; avisar?: () => Promise<object>;
  },
) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: COMPRA }, rpc: { get_booked_slots: () => ({ status: 200, body: [] }) }, ...opciones,
  });
  const pintor = pintorDeCliente();
  let efecto: (() => void) | undefined;
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (hacer: () => void) => { efecto = hacer; } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": {
        createClient: () => (getUser ? { ...cliente, auth: { getUser } } : cliente),
      },
      "@/app/(marketplace)/chat/actions": { avisarCitaEnChat: avisar },
    },
    globales: { console: { ...console, error: () => {}, warn: () => {} }, setTimeout: () => 0 },
  });
  const pintado = pintor.montar(AppointmentScheduler, {
    open: true, onClose: () => {},
    product: {
      id: "p1", titulo: "Corte de pelo", creador_id: VENDE,
      appointment_start_time: "09:00", appointment_end_time: "13:00", appointment_duration_minutes: 60,
    },
  });
  // El mes que viene: ningun dia ha pasado, corra cuando corra la prueba.
  const flechas = buscarElementos(pintado.arbol(), "button").filter((b) => textoDe(b) === "");
  (flechas.at(-1)?.props?.onClick as () => void)();
  await pintado.tocar("15");
  pintado.arbol();
  efecto?.();
  for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo));
  return {
    horarios: () => pintado.botones().filter((nombre) => /Ocupado|^\d+:\d\d (AM|PM) - /.test(nombre)),
    tocar: (nombre: string) => pintado.tocar(nombre),
    alerta: () => buscarElementos(pintado.arbol(), "p").filter((p) => p.props?.role === "alert").map(textoDe).join(""),
    texto: () => textoDe(pintado.arbol()),
    confirmar: () => buscarElementos(pintado.arbol(), "button").find((b) => /Agendar|Agendando/.test(textoDe(b)))?.props?.disabled,
    diaDesactivado: (dia: string) => buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === dia)?.props?.disabled,
    agendo: () => peticiones.some(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments"),
  };
}

test("los horarios que aparto otra persona salen ocupados", async () => {
  // La tabla solo deja leer las citas propias: los horarios de los demas los da get_booked_slots.
  const cal = await agendador({ rpc: { get_booked_slots: () => ({ status: 200, body: [{ appointment_start: "10:00:00" }] }) } });
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
});

test("si alguien aparta el horario mientras tanto, se dice y deja de ofrecerse", async () => {
  const cal = await agendador({ errores: { appointments: { status: 409, body: { code: "23505", message: "duplicate key" } } } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /Ese horario acaba de ocuparse/);
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
  assert.equal(cal.confirmar(), true, "sin horario elegido no se puede confirmar");
});

test("sin sesion o sin conexion, «Confirmar y Agendar» lo dice y se puede volver a intentar", async () => {
  const sinConexion = async () => { throw new Error("sin conexion"); };
  for (const opciones of [{ usuario: null }, { getUser: sinConexion }]) {
    const cal = await agendador(opciones);
    await cal.tocar("10:00 AM - 11:00 AM");
    await cal.tocar("Confirmar y Agendar");
    assert.match(cal.alerta(), /No pudimos comprobar tu sesión/);
    assert.equal(cal.confirmar(), false);
    assert.equal(cal.agendo(), false);
  }
});

test("mientras se agenda no se puede confirmar otra vez ni cambiar de dia", async () => {
  // La cita ya esta guardada y falta el mensaje del chat: un segundo toque
  // chocaria con la cita propia y diria que el horario se ocupo.
  let terminarAviso = () => {};
  const aviso = new Promise<object>((listo) => { terminarAviso = () => listo({}); });
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, avisar: () => aviso });
  await cal.tocar("10:00 AM - 11:00 AM");
  const enCurso = cal.tocar("Confirmar y Agendar");
  while (!cal.agendo()) await new Promise((listo) => setImmediate(listo));
  for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo));
  assert.deepEqual([cal.confirmar(), cal.diaDesactivado("16")], [true, true]);

  terminarAviso();
  await enCurso;
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00/);
});
