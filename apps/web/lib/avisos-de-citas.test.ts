/**
 * Los avisos de una cita, en los archivos reales:
 *
 *   - quien cancela no deja plantada a la otra persona: le llega un aviso en
 *     la campana y un mensaje en el chat, que es el que suena en el telefono;
 *   - el agendador enseña los horarios que ya aparto otra persona;
 *   - «Confirmar y Agendar» siempre contesta algo, tambien sin sesion o si se pierde la respuesta;
 *   - la cita de madrugada se guarda en su dia, y no se ofrece lo que se cruza con otra.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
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
async function cancelar(
  quien: string, fallan: { cita?: boolean; campana?: boolean; mensaje?: boolean } = {}, chats = [{ id: CHAT }], base: Partial<OpcionesSupabaseFalso> = {},
) {
  const sesion = crearSupabaseFalso({
    ...base,
    usuario: { id: quien },
    tablas: { appointments: [CITA], chats, messages: [{ id: "m1" }], ...base.tablas },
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

test("con la publicacion en pausa, el aviso de la cancelacion tambien dice que cita era", async () => {
  const enPausa = { tablas: { appointments: [{ ...CITA, products_services: null }] } };
  const oculta = { cita_id: CITA.id, titulo: "Corte de pelo", ubicacion: null };
  const { campana, mensajes } = await cancelar(COMPRA, {}, undefined, {
    ...enPausa, rpc: { publicaciones_de_mis_citas: () => ({ status: 200, body: [oculta] }) },
  });
  assert.match(String(campana[0]?.mensaje), /Cancelaron la cita para "Corte de pelo" del 24\/12/);
  assert.match(String(mensajes[0]?.texto), /Cancelé la cita para "Corte de pelo" del 24\/12/);
  // Si no se puede leer, el aviso sale igual.
  const sinTitulo = await cancelar(COMPRA, {}, undefined, enPausa);
  assert.match(String(sinTitulo.campana[0]?.mensaje), /^Cancelaron la cita del 24\/12/);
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

/** Lo que contesta get_booked_ranges: los ratos apartados del dia pedido, el anterior y el siguiente. */
const apartado = (dia: string, inicio: string, fin: string) =>
  ({ appointment_date: dia, appointment_start: `${inicio}:00`, appointment_end: `${fin}:00` });
const elDia = (cuerpo: unknown) => (cuerpo as { p_date: string }).p_date;

/** Lo que contesta la base al guardar la cita y, despues, al buscar si ya es de quien agenda. */
const alGuardar = (guardar: () => RespuestaFalsa | Promise<RespuestaFalsa>, buscar?: () => RespuestaFalsa): Pick<OpcionesSupabaseFalso, "alPedir"> => ({
  alPedir: ({ metodo, recurso }) => (recurso !== "appointments" ? undefined : metodo === "POST" ? guardar() : buscar?.()),
});
const OCUPADO: RespuestaFalsa = { status: 409, body: { code: "23505", message: "ese horario ya esta ocupado" } };
const cortada = (): never => { throw new TypeError("Failed to fetch"); };
const NADA: RespuestaFalsa = { status: 200, body: [] };
const SUYA: RespuestaFalsa = { status: 200, body: [{ id: "c1" }] };
/** Al guardar, ese turno ya es de otra persona. */
const DE_OTRA = alGuardar(() => OCUPADO, () => NADA);

/** Deja que lleguen las respuestas que ya se pidieron. */
const respirar = async () => { for (let i = 0; i < 20; i++) await new Promise((listo) => setImmediate(listo)); };

/** El agendador abierto, con un servicio de 9:00 a 13:00 en turnos de una hora. */
async function agendador(
  { getUser, leer, avisar = async () => ({}), horario = ["09:00", "13:00", 60], ...opciones }: Partial<OpcionesSupabaseFalso> & {
    getUser?: () => Promise<unknown>; avisar?: (cita: object) => Promise<object>;
    /** En lugar de la rpc, para una peticion que se rechaza. */
    leer?: (rpc: string, datos: { p_date: string }) => Promise<unknown>;
    horario?: [abre: string, cierra: string, minutos: number];
  },
  dia?: string,
) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: COMPRA }, rpc: { get_booked_ranges: () => ({ status: 200, body: [] }) }, ...opciones,
  });
  const pintor = pintorDeCliente();
  let efectos: Array<{ hacer: () => unknown; deps: unknown[]; limpiar?: unknown }> = [];
  const pendientes: Array<{ hacer: () => unknown; deps: unknown[] }> = [];
  let turno = 0;
  const relojes = new Map<number, { hacer: () => void; plazo: number }>();
  let puestos = 0;
  const avisos: string[][] = [];
  const { AppointmentScheduler } = await cargarReal<{ AppointmentScheduler: (props: object) => unknown }>("components/product/appointment-scheduler.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (hacer: () => unknown, deps: unknown[]) => { pendientes[turno++] = { hacer, deps }; } },
      "@/hooks/use-body-scroll-lock": { useBodyScrollLock: () => {} },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: () => {} },
      "@/lib/supabase/client": {
        createClient: () => ({ ...cliente, ...(getUser && { auth: { getUser } }), ...(leer && { rpc: leer }) }),
      },
      "@/app/(marketplace)/chat/actions": { avisarCitaEnChat: avisar },
      sonner: { toast: {
        success: (titulo: string, { description }: { description: string }) => { avisos.push([titulo, description]); },
        error: (titulo: string) => { avisos.push([titulo]); },
      } },
    },
    globales: {
      console: { ...console, error: () => {}, warn: () => {} },
      setTimeout: (hacer: () => void, plazo: number) => { relojes.set(++puestos, { hacer, plazo }); return puestos; },
      clearTimeout: (reloj: number) => { relojes.delete(reloj); },
    },
  });
  const props = {
    open: true, onClose: () => { props.open = false; },
    product: {
      id: "p1", titulo: "Corte de pelo", creador_id: VENDE,
      appointment_start_time: horario[0], appointment_end_time: horario[1], appointment_duration_minutes: horario[2],
    },
  };
  const pintado = pintor.montar(AppointmentScheduler, props);
  // Sin dia, el 15 del mes que viene: no ha pasado, corra cuando corra la prueba.
  if (!dia) {
    const flechas = buscarElementos(pintado.arbol(), "button").filter((b) => textoDe(b) === "");
    (flechas.at(-1)?.props?.onClick as () => void)();
  }
  await pintado.tocar(dia ?? "15");
  /** Pinta y corre los efectos como React: si cambian sus dependencias, y antes la limpieza del anterior. */
  const asentar = () => {
    turno = 0;
    pintado.arbol();
    efectos = pendientes.slice(0, turno).map((nuevo, i) => {
      const antes = efectos[i];
      if (antes?.deps.every((dep, j) => Object.is(dep, nuevo.deps[j]))) return antes;
      (antes?.limpiar as (() => void) | undefined)?.();
      return { ...nuevo, limpiar: nuevo.hacer() };
    });
  };
  asentar();
  await respirar();
  const turnos = () => buscarElementos(pintado.arbol(), "button").filter((b) => /Ocupado|^\d+:\d\d (AM|PM) - /.test(textoDe(b)));
  return {
    horarios: () => turnos().map(textoDe),
    /** Los que se ven elegidos. */
    elegidos: () => turnos().filter((b) => String(b.props?.className).includes("bg-primary")).map(textoDe),
    claves: () => turnos().map((b) => b.key),
    notas: () => buscarElementos(pintado.arbol(), "textarea")[0]?.props?.value,
    escribir: (notas: string) => {
      const [campo] = buscarElementos(pintado.arbol(), "textarea");
      (campo?.props?.onChange as (evento: object) => void)({ target: { value: notas } });
    },
    tocar: (nombre: string) => pintado.tocar(nombre),
    alerta: () => buscarElementos(pintado.arbol(), "p").filter((p) => p.props?.role === "alert").map(textoDe).join(""),
    texto: () => textoDe(pintado.arbol()),
    confirmar: () => buscarElementos(pintado.arbol(), "button").find((b) => /Agendar|Agendando/.test(textoDe(b)))?.props?.disabled,
    desactivado: (boton: string) => buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === boton)?.props?.disabled,
    asentar,
    /** Los avisos que salieron fuera de la hoja. */
    avisos: () => avisos,
    /** Se fue a otra pagina: React corre las limpiezas de todos los efectos. */
    desmontar: () => efectos.forEach((efecto) => (efecto.limpiar as (() => void) | undefined)?.()),
    /** El cierre automatico que esta en marcha, si lo hay. */
    cierre: () => [...relojes.values()].find(({ plazo }) => plazo === 2000),
    /** Pasan los 10 segundos que se espera a la base. */
    esperar: async () => {
      for (const [reloj, { hacer, plazo }] of [...relojes]) if (plazo === 10_000 && relojes.delete(reloj)) hacer();
      await respirar();
    },
    abierta: () => props.open,
    abrir: () => { props.open = true; asentar(); },
    // La X es el primer boton sin texto; los otros son las flechas del mes.
    cerrar: () => {
      (buscarElementos(pintado.arbol(), "button").find((b) => textoDe(b) === "")?.props?.onClick as () => void)();
      asentar();
    },
    agendo: () => peticiones.some(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments"),
    citas: () => peticiones.filter(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments").length,
    /** Dia, inicio y fin de la cita que se mando guardar. */
    guardada: () => {
      const cita = peticiones.find(({ metodo, recurso }) => metodo === "POST" && recurso === "appointments")?.cuerpo as Record<string, string>;
      return [cita.appointment_date, cita.appointment_start, cita.appointment_end];
    },
  };
}

test("los horarios que aparto otra persona salen ocupados", async () => {
  // La tabla solo deja leer las citas propias: los horarios de los demas los da get_booked_ranges.
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo), "10:00", "11:00")] }) } });
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
});

test("si alguien aparta el horario mientras tanto, se dice y deja de ofrecerse", async () => {
  const cal = await agendador(DE_OTRA);
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /Ese horario acaba de ocuparse/);
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
  assert.equal(cal.confirmar(), true, "sin horario elegido no se puede confirmar");
  await cal.tocar("11:00 AM - 12:00 PM");
  assert.equal(cal.confirmar(), false, "con otro horario, si");
});

test("al elegir otro horario se quita el aviso de que el anterior ya no está", async () => {
  const cal = await agendador(DE_OTRA);
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /Ese horario acaba de ocuparse/);
  await cal.tocar("11:00 AM - 12:00 PM");
  assert.equal(cal.alerta(), "");
});

test("si no se sabe si quedó, elegir otro horario u otro día no quita el aviso de repetir el mismo", async () => {
  const cal = await agendador(alGuardar(() => OCUPADO, cortada));
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /vuelve a intentarlo con el mismo horario/);
  await cal.tocar("11:00 AM - 12:00 PM");
  assert.match(cal.alerta(), /vuelve a intentarlo con el mismo horario/, "con otro podrían quedar dos citas");
  await cal.tocar("16");
  assert.match(cal.alerta(), /vuelve a intentarlo con el mismo horario/, "y en otro día también");
});

test("cuando otra persona se adelanta, la lista se vuelve a pedir y el motivo sigue a la vista", async () => {
  // La otra cita es de dos horas: ocupa el turno que se toco y el siguiente.
  let lista: object[] = [];
  const cal = await agendador({
    ...DE_OTRA, rpc: { get_booked_ranges: (cuerpo) => { const body = lista; lista = [apartado(elDia(cuerpo), "10:00", "12:00")]; return { status: 200, body }; } },
  });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  cal.asentar();
  await respirar();
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "Ocupado", "12:00 PM - 1:00 PM"]);
  assert.match(cal.alerta(), /Ese horario acaba de ocuparse/);
  // Al cambiar de dia ya no viene al caso.
  await cal.tocar("16");
  assert.equal(cal.alerta(), "");
});

test("si la cita se guardo y se perdio la respuesta, sale como agendada", async () => {
  const avisos: object[] = [];
  const cal = await agendador({ ...alGuardar(cortada, () => SUYA), avisar: async (cita) => { avisos.push(cita); return {}; } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00 AM/);
  assert.deepEqual([cal.alerta(), cal.citas(), avisos.length], ["", 1, 1]);
});

test("sin red no se sabe si se guardo: pide repetir el mismo horario, y al volver no salen dos citas", async () => {
  const avisos: object[] = [];
  let hayRed = false;
  const cal = await agendador({
    ...alGuardar(() => (hayRed ? OCUPADO : cortada()), () => (hayRed ? SUYA : cortada())),
    avisar: async (cita) => { avisos.push(cita); return {}; },
  });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /No pudimos confirmar tu cita.*con el mismo horario/);
  assert.deepEqual([cal.elegidos(), cal.confirmar(), avisos.length], [["10:00 AM - 11:00 AM"], false, 0]);
  hayRed = true;
  // Antes contestaba «Ese horario acaba de ocuparse. Elige otro», y era su propia cita.
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00 AM/);
  assert.equal(avisos.length, 1);
});

test("si el horario ya esta ocupado y no se puede ver por quien, no manda a elegir otro", async () => {
  // Podria ser su propia cita, de un intento anterior.
  const cal = await agendador(alGuardar(() => OCUPADO, cortada));
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.alerta(), /No pudimos confirmar tu cita.*con el mismo horario/);
  assert.deepEqual([cal.elegidos(), cal.confirmar()], [["10:00 AM - 11:00 AM"], false]);
});

test("la cita propia se busca por publicacion, persona, dia y hora, y solo si sigue en pie", async () => {
  let buscada = "";
  const cal = await agendador({ alPedir: ({ metodo, recurso, url }) => {
    if (recurso !== "appointments") return undefined;
    if (metodo === "GET") buscada = url;
    return metodo === "POST" ? OCUPADO : NADA;
  } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  const filtros = new URL(buscada).searchParams;
  assert.deepEqual(
    ["product_id", "buyer_id", "appointment_date", "appointment_start", "status"].map((campo) => filtros.get(campo)),
    ["eq.p1", `eq.${COMPRA}`, `eq.${cal.guardada()[0]}`, "eq.10:00", "eq.confirmed"],
  );
});

test("si la base rechaza la cita por otro motivo, lo dice y no manda a elegir otra hora", async () => {
  const cal = await agendador(alGuardar(() => ({ status: 403, body: { code: "42501", message: "fallo de prueba" } }), () => NADA));
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.equal(cal.alerta(), "No se pudo agendar la cita. Intenta de nuevo.");
  assert.deepEqual([cal.elegidos(), cal.confirmar()], [["10:00 AM - 11:00 AM"], false]);
});

test("si la base no contesta en 10 segundos, la hoja deja de esperar", { timeout: 20_000 }, async () => {
  const nunca = () => new Promise<never>(() => {});
  // Se cuelga al guardar, con la cita ya guardada o sin poder saberlo.
  for (const [buscar, esperado] of [
    [() => SUYA, /¡Cita agendada!/],
    [cortada, /No pudimos confirmar tu cita/],
  ] as const) {
    const cal = await agendador(alGuardar(nunca, buscar));
    await cal.tocar("10:00 AM - 11:00 AM");
    const guardando = cal.tocar("Confirmar y Agendar");
    await respirar();
    assert.match(cal.texto(), /Agendando/);
    await cal.esperar();
    await guardando;
    assert.match(cal.texto(), esperado);
  }
  // Se cuelga al comprobar la sesion.
  const cal = await agendador({ getUser: nunca });
  await cal.tocar("10:00 AM - 11:00 AM");
  const guardando = cal.tocar("Confirmar y Agendar");
  await cal.esperar();
  await guardando;
  assert.match(cal.alerta(), /No pudimos comprobar tu sesión/);
  assert.equal(cal.agendo(), false);
});

test("sin sesion o sin conexion, «Confirmar y Agendar» lo dice y se puede volver a intentar", async () => {
  const sinConexion = async () => { throw new Error("sin conexion"); };
  for (const [opciones, dice] of [
    [{ usuario: null }, /^Tu sesión se cerró\. Entra otra vez para agendar\.$/],
    [{ getUser: sinConexion }, /No pudimos comprobar tu sesión/],
  ] as const) {
    const cal = await agendador(opciones);
    await cal.tocar("10:00 AM - 11:00 AM");
    await cal.tocar("Confirmar y Agendar");
    assert.match(cal.alerta(), dice);
    assert.equal(cal.confirmar(), false);
    assert.equal(cal.agendo(), false);
  }
});

test("mientras se guarda no se puede confirmar otra vez ni cambiar de dia ni de hora", async () => {
  let entrar = () => {};
  const sesion = new Promise((listo) => { entrar = () => listo({ data: { user: { id: COMPRA } } }); });
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, getUser: () => sesion });
  await cal.tocar("10:00 AM - 11:00 AM");
  const enCurso = cal.tocar("Confirmar y Agendar");
  assert.deepEqual([cal.confirmar(), cal.desactivado("16"), cal.desactivado("11:00 AM - 12:00 PM")], [true, true, true]);
  entrar();
  await enCurso;
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00 AM/);
});

test("el exito sale en cuanto la cita queda guardada, sin esperar al mensaje del chat", async () => {
  // Con mala red esa llamada puede no terminar, y la cita ya existe.
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, avisar: () => new Promise<object>(() => {}) });
  await cal.tocar("10:00 AM - 11:00 AM");
  void cal.tocar("Confirmar y Agendar");
  for (let i = 0; i < 40; i++) await new Promise((listo) => setImmediate(listo));
  assert.equal(cal.agendo(), true);
  assert.match(cal.texto(), /¡Cita agendada!.* a las 10:00 AM/);
});

test("despues de una cita la hoja se cierra sola y queda lista para otra", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  assert.equal(cal.cierre(), undefined);
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  cal.asentar();
  assert.equal(cal.cierre()?.plazo, 2000);
  cal.cierre()?.hacer();
  assert.equal(cal.abierta(), false);
  // Antes, al abrirla de nuevo seguia diciendo «¡Cita agendada!».
  cal.abrir();
  assert.doesNotMatch(cal.texto(), /¡Cita agendada!/);
  assert.deepEqual([cal.horarios(), cal.confirmar()], [[], true], "hay que elegir dia y hora otra vez");
});

test("cerrarla antes quita el cierre automatico: no cierra la que se abra despues", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  cal.asentar();
  cal.cerrar();
  cal.abrir();
  assert.deepEqual([cal.abierta(), cal.cierre()], [true, undefined]);
});

test("si se cierra mientras se guarda, al volver sigue ahi; ya guardada, la hoja abre lista para otra", async () => {
  let entrar = () => {};
  const sesion = new Promise((listo) => { entrar = () => listo({ data: { user: { id: COMPRA } } }); });
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] }, getUser: () => sesion });
  await cal.tocar("10:00 AM - 11:00 AM");
  cal.escribir("Corto de los lados");
  const enCurso = cal.tocar("Confirmar y Agendar");
  cal.cerrar();
  cal.abrir();
  assert.match(cal.texto(), /Agendando/);
  assert.deepEqual([cal.confirmar(), cal.elegidos(), cal.notas()], [true, ["10:00 AM - 11:00 AM"], "Corto de los lados"]);
  cal.cerrar();
  entrar();
  await enCurso;
  cal.asentar();
  assert.equal(cal.avisos().length, 1, "ya se dijo fuera de la hoja");
  // Antes, al abrirla volvia a decir «¡Cita agendada!» y a los dos segundos se cerraba sola.
  cal.abrir();
  assert.doesNotMatch(cal.texto(), /¡Cita agendada!|Agendando/);
  assert.deepEqual([cal.horarios(), cal.confirmar(), cal.cierre(), cal.citas()], [[], true, undefined, 1]);
  await cal.tocar("Mes siguiente");
  await cal.tocar("16");
  cal.asentar();
  await respirar();
  assert.deepEqual(cal.elegidos(), []);
  await cal.tocar("10:00 AM - 11:00 AM");
  assert.equal(cal.notas(), "", "las notas eran de la otra cita");
});

test("al agendar otra el mismo dia, la que se acaba de guardar ya no se ofrece", async () => {
  let apartadas: object[] = [];
  const cal = await agendador({
    tablas: { appointments: [{ id: "c1" }] }, rpc: { get_booked_ranges: () => ({ status: 200, body: apartadas }) },
  });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  const [dia = "", inicio = "", fin = ""] = cal.guardada();
  apartadas = [apartado(dia, inicio, fin)];
  cal.cerrar();
  cal.abrir();
  await cal.tocar("Mes siguiente");
  await cal.tocar("15");
  cal.asentar();
  assert.deepEqual(cal.horarios(), [], "la lista de antes no trae la cita nueva");
  await respirar();
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
});

test("si la hoja ya no esta a la vista cuando termina de guardar, el resultado se dice fuera de ella", async () => {
  for (const irse of ["cerrar", "desmontar"] as const) {
    for (const { base, sesion, sale } of [
      { base: {}, sesion: { id: COMPRA }, sale: /^¡Cita agendada!\|\S+,? 15 a las 10:00 AM$/ },
      { base: DE_OTRA, sesion: { id: COMPRA }, sale: /^Ese horario acaba de ocuparse/ },
      { base: {}, sesion: null, sale: /^No pudimos comprobar tu sesión/ },
    ]) {
      let contestar = (_: unknown) => {};
      const cal = await agendador({
        tablas: { appointments: [{ id: "c1" }] }, ...base, getUser: () => new Promise((listo) => { contestar = listo; }),
      });
      await cal.tocar("10:00 AM - 11:00 AM");
      const guardando = cal.tocar("Confirmar y Agendar");
      cal[irse]();
      contestar({ data: { user: sesion } });
      await guardando;
      await new Promise((listo) => setTimeout(listo, 20));
      const [aviso, ...otros] = cal.avisos();
      assert.match(aviso?.join("|") ?? "sin aviso", sale, irse);
      assert.deepEqual(otros, []);
    }
  }
});

test("con la hoja a la vista el resultado sale en ella, sin aviso aparte", async () => {
  const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("Confirmar y Agendar");
  assert.match(cal.texto(), /¡Cita agendada!/);
  assert.deepEqual(cal.avisos(), []);
});

test("una hora que paso con la hoja abierta ya no se agenda", async () => {
  // Elegida a las 9:59 y confirmada a las 10:05, en Puebla.
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T09:59:00-06:00") });
  try {
    const cal = await agendador({ tablas: { appointments: [{ id: "c1" }] } }, "22");
    await cal.tocar("10:00 AM - 11:00 AM");
    mock.timers.setTime(Date.parse("2026-12-22T10:05:00-06:00"));
    await cal.tocar("Confirmar y Agendar");
    assert.equal(cal.agendo(), false);
    assert.match(cal.alerta(), /Ese horario ya pasó/);
    assert.deepEqual(cal.horarios(), ["11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
    assert.equal(cal.confirmar(), true, "hay que elegir otro");
  } finally {
    mock.timers.reset();
  }
});

/** De 8:30 PM a 2:00 AM: el ultimo turno ya es del dia siguiente. */
const NOCHE: [string, string, number] = ["20:30", "02:00", 60];

test("la cita de madrugada se guarda en su dia y con horas que existen", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T09:00:00-06:00") });
  try {
    const avisos: object[] = [];
    const abrir = () => agendador({
      horario: NOCHE, tablas: { appointments: [{ id: "c1" }] }, avisar: async (cita) => { avisos.push(cita); return {}; },
    }, "31");

    // Termina a las 12:30 AM: antes mandaba «24:30» y la base no la aceptaba nunca.
    const antes = await abrir();
    await antes.tocar("11:30 PM - 12:30 AM");
    await antes.tocar("Confirmar y Agendar");
    assert.deepEqual(antes.guardada(), ["2026-12-31", "23:30", "00:30"]);

    // Empieza a las 12:30 AM: ya es viernes 1, y antes quedaba guardada el jueves 31.
    const despues = await abrir();
    const madrugada = despues.horarios().at(-1) ?? "";
    assert.match(madrugada, /^12:30 AM - 1:30 AM \(viernes,? 1\)$/);
    await despues.tocar(madrugada);
    await despues.tocar("Confirmar y Agendar");
    assert.deepEqual(despues.guardada(), ["2027-01-01", "00:30", "01:30"]);
    assert.match(despues.texto(), /¡Cita agendada!viernes,? 1 a las 12:30 AM/);
    assert.deepEqual(
      avisos.map((cita) => { const { fecha, hora } = cita as { fecha: string; hora: string }; return [fecha, hora]; }),
      [["2026-12-31", "23:30"], ["2027-01-01", "00:30"]],
    );
  } finally {
    mock.timers.reset();
  }
});

test("de esta noche se ofrecen tambien las horas de despues de medianoche", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T22:00:00-06:00") });
  try {
    const cal = await agendador({ horario: NOCHE, tablas: { appointments: [{ id: "c1" }] } }, "22");
    assert.deepEqual(cal.horarios().map((nombre) => nombre.split(" - ")[0]), ["10:30 PM", "11:30 PM", "12:30 AM"]);
    await cal.tocar(cal.horarios().at(-1) ?? "");
    await cal.tocar("Confirmar y Agendar");
    assert.deepEqual(cal.guardada(), ["2026-12-23", "00:30", "01:30"]);
  } finally {
    mock.timers.reset();
  }
});

/** Corre `hacer` con el reloj puesto en esa fecha y hora de Puebla. */
async function aLas(momento: string, hacer: () => Promise<void>): Promise<void> {
  mock.timers.enable({ apis: ["Date"], now: new Date(`${momento.replace(" ", "T")}:00-06:00`) });
  try {
    await hacer();
  } finally {
    mock.timers.reset();
  }
}

test("pasada la medianoche, los turnos que quedan de la noche se agendan en el dia de hoy", async () => {
  // Salen del horario de ayer, que ya no se puede elegir en el calendario.
  await aLas("2026-12-23 00:10", async () => {
    const cal = await agendador({ horario: NOCHE, tablas: { appointments: [{ id: "c1" }] } }, "23");
    const [primero = "", ...otros] = cal.horarios();
    assert.equal(primero, "12:30 AM - 1:30 AM", "va primero y sin aclarar el dia");
    assert.deepEqual(otros.slice(0, 4), ["8:30 PM - 9:30 PM", "9:30 PM - 10:30 PM", "10:30 PM - 11:30 PM", "11:30 PM - 12:30 AM"]);
    assert.match(otros.slice(4).join("|"), /^12:30 AM - 1:30 AM \(jueves,? 24\)$/);
    await cal.tocar(primero);
    await cal.tocar("Confirmar y Agendar");
    assert.deepEqual(cal.guardada(), ["2026-12-23", "00:30", "01:30"]);
  });
  await aLas("2026-12-23 00:30", async () => {
    const cal = await agendador({ horario: NOCHE }, "23");
    assert.equal(cal.horarios()[0], "8:30 PM - 9:30 PM", "la que ya empezo no se ofrece");
  });
});

/** De 8:00 PM a 2:00 AM. Al elegir un dia: 12 y 1 AM, de 8 a 11 PM, y 12 y 1 AM del dia siguiente. */
const ANTRO: [string, string, number] = ["20:00", "02:00", 60];
const ocupados = (horarios: string[]) => horarios.flatMap((nombre, i) => (nombre === "Ocupado" ? [i] : []));

test("un turno de madrugada ya apartado sale ocupado en su dia, y solo el", async () => {
  await aLas("2026-12-22 09:00", async () => {
    for (const [cita, cual] of [
      [apartado("2026-12-23", "01:00", "02:00"), 1],
      [apartado("2026-12-24", "01:00", "02:00"), 7],
      // La de anoche que termina a las 12:30.
      [apartado("2026-12-22", "23:30", "00:30"), 0],
    ] as const) {
      const cal = await agendador({ horario: ANTRO, rpc: { get_booked_ranges: () => ({ status: 200, body: [cita] }) } }, "23");
      assert.deepEqual([cal.horarios().length, ocupados(cal.horarios())], [8, [cual]], cita.appointment_date);
    }
  });
});

test("con dos turnos de la 1:00 en dias distintos, solo cuenta el que se toco", async () => {
  await aLas("2026-12-22 09:00", async () => {
    const abrir = (base = {}) => agendador({ horario: ANTRO, tablas: { appointments: [{ id: "c1" }] }, ...base }, "23");
    const cal = await abrir();
    const [delDia, delSiguiente = ""] = cal.horarios().filter((nombre) => nombre.startsWith("1:00 AM"));
    assert.equal(delDia, "1:00 AM - 2:00 AM");
    assert.match(delSiguiente, /^1:00 AM - 2:00 AM \(jueves,? 24\)$/);
    assert.equal(new Set(cal.claves()).size, cal.horarios().length, "cada turno, su clave de React");
    await cal.tocar("1:00 AM - 2:00 AM");
    assert.deepEqual(cal.elegidos(), ["1:00 AM - 2:00 AM"]);
    await cal.tocar(delSiguiente);
    assert.deepEqual(cal.elegidos(), [delSiguiente]);
    await cal.tocar("Confirmar y Agendar");
    assert.deepEqual(cal.guardada(), ["2026-12-24", "01:00", "02:00"]);

    // Alguien aparto antes el primero: el otro sigue libre.
    const otra = await abrir(DE_OTRA);
    await otra.tocar("1:00 AM - 2:00 AM");
    await otra.tocar("Confirmar y Agendar");
    assert.match(otra.alerta(), /Ese horario acaba de ocuparse/);
    assert.deepEqual(ocupados(otra.horarios()), [1]);
  });
});

test("un horario que se cruza con una cita sale ocupado, aunque no empiecen igual", async () => {
  // Quedo una cita de 10:30 a 11:00 y quien vende cambio la duracion: ahora los turnos son de 10:00 y de 11:00.
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo), "10:30", "11:00")] }) } });
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
});

test("los turnos que caen dentro de una cita mas larga salen ocupados", async () => {
  // La cita es de 9:30 a 11:30, de cuando los turnos eran de dos horas.
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo), "09:30", "11:30")] }) } });
  assert.deepEqual(cal.horarios(), ["Ocupado", "Ocupado", "Ocupado", "12:00 PM - 1:00 PM"]);
});

test("una cita de anoche que termina hoy ocupa la primera hora de hoy", async () => {
  const cal = await agendador({
    horario: ["00:00", "03:00", 60],
    // De 11:30 PM del 14 a 12:30 AM del 15.
    rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo).replace(/15$/, "14"), "23:30", "00:30")] }) },
  });
  assert.deepEqual(cal.horarios(), ["Ocupado", "1:00 AM - 2:00 AM", "2:00 AM - 3:00 AM"]);
});

test("al cambiar de dia no se ofrece ni se confirma nada hasta que llega la lista de ese dia", async () => {
  const cal = await agendador({ rpc: { get_booked_ranges: (cuerpo) => ({
    status: 200, body: elDia(cuerpo).endsWith("-16") ? [apartado(elDia(cuerpo), "10:30", "11:00")] : [],
  }) } });
  await cal.tocar("10:00 AM - 11:00 AM");
  await cal.tocar("16");
  cal.asentar();
  // La lista del 16 todavia no llega, y la del 15 no sirve: ahi las 10:00 estaban libres.
  assert.deepEqual(cal.horarios(), []);
  assert.match(cal.texto(), /Revisando los horarios/);
  assert.equal(cal.confirmar(), true);
  await respirar();
  assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
  assert.doesNotMatch(cal.texto(), /Revisando los horarios/);
  assert.equal(cal.confirmar(), true, "falta elegir la hora");
});

test("la lista de un dia que ya no se ve, si llega tarde, no toca la del dia elegido", async () => {
  for (const tarde of [{ data: [], error: null }, { data: null, error: { message: "fallo de prueba" } }]) {
    const contestar = new Map<string, (lista: object) => void>();
    const cal = await agendador({ leer: (_rpc, { p_date }) => new Promise((listo) => { contestar.set(p_date.slice(-2), listo); }) });
    await cal.tocar("16");
    cal.asentar();
    contestar.get("16")?.({ data: [], error: null });
    await respirar();
    contestar.get("15")?.(tarde);
    await respirar();
    assert.deepEqual([cal.horarios().length, cal.alerta()], [4, ""]);
  }
});

test("si falla la lista de ocupados no se ofrece ninguna hora, y al reintentar aparecen", async () => {
  // Una respuesta con error y una peticion que ni siquiera contesta.
  for (const fallo of [{ data: null, error: { message: "fallo de prueba" } }, new Error("sin conexion")]) {
    let falla = true;
    const cal = await agendador({ leer: async (_rpc, { p_date }) => {
      if (!falla) return { data: [apartado(p_date, "10:00", "11:00")], error: null };
      if (fallo instanceof Error) throw fallo;
      return fallo;
    } });
    assert.deepEqual([cal.horarios(), cal.confirmar()], [[], true]);
    assert.match(cal.alerta(), /^No pudimos revisar los horarios ocupados\.$/);
    assert.doesNotMatch(cal.texto(), /Recarga|Revisando/);

    // Vuelve a fallar: el boton sigue ahi.
    await cal.tocar("Reintentar");
    cal.asentar();
    await respirar();
    assert.deepEqual(cal.horarios(), []);

    falla = false;
    await cal.tocar("Reintentar");
    cal.asentar();
    assert.deepEqual([cal.horarios(), cal.alerta()], [[], ""]);
    assert.match(cal.texto(), /Revisando los horarios/);
    await respirar();
    assert.deepEqual(cal.horarios(), ["9:00 AM - 10:00 AM", "Ocupado", "11:00 AM - 12:00 PM", "12:00 PM - 1:00 PM"]);
  }
});

test("si la lista de ocupados no llega en 10 segundos se puede reintentar, y si llega tarde sirve igual", { timeout: 20_000 }, async () => {
  let contestar = (_: object) => {};
  const cal = await agendador({ leer: () => new Promise((listo) => { contestar = listo; }) });
  assert.match(cal.texto(), /Revisando los horarios/);
  await cal.esperar();
  assert.match(cal.alerta(), /^No pudimos revisar los horarios ocupados\.$/);
  assert.doesNotMatch(cal.texto(), /Revisando/);
  contestar({ data: [], error: null });
  await respirar();
  assert.deepEqual([cal.horarios().length, cal.alerta()], [4, ""]);
});

test("con la lista ya en pantalla, pasar los 10 segundos no la quita", async () => {
  const cal = await agendador({});
  await cal.esperar();
  assert.deepEqual([cal.horarios().length, cal.alerta()], [4, ""]);
});

test("un servicio sin horario lo dice aunque falle la lista: no hay nada que reintentar", async () => {
  const cal = await agendador({ horario: ["09:00", "09:00", 60], rpc: { get_booked_ranges: () => FALLO } });
  assert.match(cal.texto(), /todavía no tiene horarios configurados/);
  assert.doesNotMatch(cal.texto(), /No pudimos revisar|Reintentar/);
});

test("la que termina pasada la medianoche mira tambien las citas del dia siguiente", async () => {
  const cal = await agendador({
    horario: ["20:30", "00:30", 60],
    rpc: { get_booked_ranges: (cuerpo) => ({ status: 200, body: [apartado(elDia(cuerpo).replace(/15$/, "16"), "00:00", "01:00")] }) },
  });
  assert.deepEqual(cal.horarios(), ["8:30 PM - 9:30 PM", "9:30 PM - 10:30 PM", "10:30 PM - 11:30 PM", "Ocupado"]);
});

test("las horas de madrugada se revisan en el dia que les toca", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-22T09:00:00-06:00") });
  try {
    const cal = await agendador({
      horario: NOCHE,
      rpc: { get_booked_ranges: () => ({
        status: 200, body: [apartado("2026-12-31", "21:30", "22:30"), apartado("2027-01-01", "00:30", "01:30")],
      }) },
    }, "31");
    // La primera es de la noche del 30.
    assert.deepEqual(cal.horarios(), ["12:30 AM - 1:30 AM", "8:30 PM - 9:30 PM", "Ocupado", "10:30 PM - 11:30 PM", "11:30 PM - 12:30 AM", "Ocupado"]);
  } finally {
    mock.timers.reset();
  }
});
