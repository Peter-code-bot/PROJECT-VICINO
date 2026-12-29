/**
 * Las pantallas del panel cuando la llamada se corta o la accion dice que no.
 *
 * Una accion contesta con su motivo cuando dice que no, pero LANZA si la
 * peticion se corta. Dentro de una transicion ese lanzamiento cambia la pagina
 * por la pantalla de error, y lo escrito se pierde. Con <form action={...}>
 * tambien se perdia sin corte: React vacia los campos al terminar la accion,
 * aunque haya contestado con un error.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_SIN_RESPUESTA } from "../../lib/sin-lanzar";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Componente = (props: object) => unknown;
type Campo = { value: string; onChange: (evento: unknown) => void };

const reposo = () => new Promise((listo) => setImmediate(listo));
const BotonActualizar = () => null;
const cortada = async () => {
  throw new TypeError("Failed to fetch");
};

/** Carga una pantalla del panel con sus acciones cambiadas y apunta lo que avisa. */
async function abrir(archivo: string, componente: string, props: object, acciones: Record<string, unknown>) {
  const avisos: Array<["bien" | "mal", string]> = [];
  const refrescos: true[] = [];
  const pintor = pintorDeCliente();
  const modulo = await cargarReal<Record<string, Componente>>(`app/admin/${archivo}`, {
    aislarEntrada: { reales: ["@/lib/utils", "@/lib/sin-lanzar", "@/hooks/use-formulario-que-conserva", "../whatsapp/conectar-form"] },
    globales: {
      FormData: class {
        constructor(readonly formulario: unknown) {}
      },
    },
    stubs: {
      react: {
        ...pintor.react,
        useId: () => "id",
        // Solo para que, si alguien lo vuelve a poner, el fallo se lea en `enviar`.
        useActionState: (_accion: unknown, inicial: unknown) => [inicial, () => {}, false],
      },
      sonner: {
        toast: {
          success: (texto: string) => avisos.push(["bien", texto]),
          error: (texto: string) => avisos.push(["mal", texto]),
        },
      },
      "next/navigation": { useRouter: () => ({ refresh: () => refrescos.push(true) }) },
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/dialog": {
        Dialog: "dialog", DialogContent: "div", DialogDescription: "p", DialogHeader: "header", DialogTitle: "h2", DialogTrigger: "span",
      },
      "@/components/shared/boton-actualizar": { BotonActualizar },
      "@/components/comunidades/confirmar-dialog": { ConfirmarDialog: () => null },
      "./actions": acciones,
      "../actions": acciones,
    },
  });
  const fuera = pintor.montar(modulo[componente] as Componente, props);
  // Los formularios de pagos solo eligen sus campos: el <form> lo pinta otro componente.
  const raiz = fuera.arbol() as { type: unknown; props: object };
  const pintada = typeof raiz.type === "function" ? pintor.montar(raiz.type as Componente, raiz.props) : fuera;
  const formulario = () => buscarElementos(pintada.arbol(), "form")[0]?.props ?? {};
  return {
    ...pintada,
    avisos,
    refrescos,
    texto: () => textoDe(pintada.arbol()),
    /** Si el boton pregunta antes de hacerlo, dice que si. */
    confirmar: async () => {
      const abiertos = buscarPorProp(pintada.arbol(), "open", true).filter((props) => props.onConfirmar);
      for (const props of abiertos) (props.onConfirmar as () => void)();
      await reposo();
      return abiertos.length;
    },
    campos: () =>
      (["input", "textarea"] as const).flatMap((tipo) =>
        buscarElementos(pintada.arbol(), tipo).map((campo) => campo.props as unknown as Campo),
      ),
    enviar: async (currentTarget: unknown) => {
      const { action, method, onSubmit } = formulario();
      assert.equal(action, undefined, "React vacia un <form action={...}> aunque la accion conteste con un error");
      assert.ok(typeof onSubmit === "function");
      if (currentTarget) assert.equal(method, "post", "sin esto, un envio antes de tiempo pone la clave en la URL");
      onSubmit({ preventDefault: () => {}, currentTarget });
      await reposo();
    },
  };
}

/** El <form> del navegador: cuenta las veces que lo vacian. */
function formularioFalso() {
  const vaciados: true[] = [];
  return { vaciados, reset: () => vaciados.push(true) };
}

for (const { nombre, archivo, componente, accion, rechazo, motivo, exito, hecho } of [
  {
    nombre: "conectar un numero de WhatsApp",
    archivo: "whatsapp/conectar-form.tsx",
    componente: "ConectarCanalForm",
    accion: "conectarCanalWhatsApp",
    rechazo: { ok: false, mensaje: "No hay ningún perfil con el usuario @ana." },
    motivo: "No hay ningún perfil con el usuario @ana.",
    exito: { ok: true, mensaje: "Número conectado a Ana." },
    hecho: "Número conectado a Ana.",
  },
  {
    nombre: "conectar una pagina de Facebook",
    archivo: "redes/conectar-form.tsx",
    componente: "ConectarPaginaForm",
    accion: "conectarPagina",
    rechazo: { ok: false, mensaje: "Meta no dejó leer esa página." },
    motivo: "Meta no dejó leer esa página.",
    exito: { ok: true, mensaje: "Messenger conectado a Ana." },
    hecho: "Messenger conectado a Ana.",
  },
  {
    nombre: "agregar un vendedor al piloto de pagos",
    archivo: "pagos/panel-pagos.tsx",
    componente: "FormHabilitarVendedor",
    accion: "habilitarVendedor",
    rechazo: { error: "La clave no es correcta." },
    motivo: "La clave no es correcta.",
    exito: { ok: true },
    hecho: "Listo: se guardó el cambio del piloto.",
  },
]) {
  test(`${nombre}: un error no borra lo escrito; al salir bien, se vacia`, async () => {
    const respuestas: unknown[] = [rechazo, exito];
    const recibidos: unknown[] = [];
    const pantalla = await abrir(archivo, componente, {}, {
      [accion]: async (_previo: unknown, datos: { formulario: unknown }) => {
        recibidos.push(datos.formulario);
        return respuestas[recibidos.length - 1];
      },
    });
    const formulario = formularioFalso();

    await pantalla.enviar(formulario);
    assert.ok(pantalla.texto().includes(motivo));
    assert.equal(formulario.vaciados.length, 0);

    await pantalla.enviar(formulario);
    assert.ok(pantalla.texto().includes(hecho));
    assert.equal(formulario.vaciados.length, 1);
    assert.deepEqual(recibidos, [formulario, formulario]);
  });

  test(`${nombre}: si la llamada se corta, lo dice y lo escrito sigue ahi`, async () => {
    const pantalla = await abrir(archivo, componente, {}, { [accion]: cortada });
    const formulario = formularioFalso();
    await pantalla.enviar(formulario);
    assert.ok(pantalla.texto().includes(MENSAJE_SIN_RESPUESTA));
    assert.equal(formulario.vaciados.length, 0);
  });
}

const CANAL = { canalId: "canal", activo: true, etiqueta: "Ana" };
const foto = (nombre: string) => ({ ruta: `u/${nombre}`, version: "2026-12-23T18:00:00.123Z" });
const DATOS = { tipo: "INE", universidad: null };
const VERIFICACION = {
  id: "v", userId: "u", falta: null,
  fotos: { selfie: foto("selfie"), frente: foto("frente"), reverso: foto("reverso"), ...DATOS },
};
for (const [boton, archivo, componente, props, accion] of [
  ["Aprobar", "verifications/verification-actions.tsx", "VerificationActions", VERIFICACION, "approveVerification"],
  ["Verificar organizador", "comunidades/verificar-boton.tsx", "VerificarBoton", { communityId: "c", verificada: false }, "verificarComunidad"],
  ["Pausar", "whatsapp/conectar-form.tsx", "AccionesCanal", CANAL, "cambiarEstadoCanalWhatsApp"],
  ["Desconectar Ana", "whatsapp/conectar-form.tsx", "AccionesCanal", CANAL, "eliminarCanalWhatsApp"],
  ["Cerrar sin acción", "disputes/dispute-actions.tsx", "DisputeActions", { id: "d" }, "resolveDispute"],
] as const) {
  test(`«${boton}»: si la llamada se corta, lo dice y el boton sigue vivo`, async () => {
    const llamadas: true[] = [];
    const pantalla = await abrir(archivo, componente, props, {
      [accion]: () => {
        llamadas.push(true);
        return cortada();
      },
    });
    await pantalla.tocar(boton);
    assert.equal(await pantalla.confirmar(), archivo.startsWith("whatsapp/") ? 1 : 0);
    const dicho = [...pantalla.avisos.map(([tipo, texto]) => `${tipo}: ${texto}`), pantalla.texto()];
    assert.ok(dicho.some((texto) => texto.includes(MENSAJE_SIN_RESPUESTA)));
    assert.ok(!dicho.some((texto) => texto.startsWith("bien")), "no se da por hecho");
    assert.deepEqual(pantalla.refrescos, []);

    await pantalla.tocar(boton);
    await pantalla.confirmar();
    assert.equal(llamadas.length, 2);
  });
}

test("rechazar una verificacion: si la llamada se corta, el motivo escrito sigue ahi", async () => {
  const pantalla = await abrir("verifications/verification-actions.tsx", "VerificationActions", VERIFICACION, {
    rejectVerification: cortada,
  });
  await pantalla.tocar("Rechazar");
  pantalla.campos()[0]?.onChange({ target: { value: "La foto no se lee" } });
  await pantalla.tocar("Confirmar rechazo");
  assert.ok(pantalla.texto().includes(MENSAJE_SIN_RESPUESTA));
  assert.deepEqual(pantalla.campos().map((campo) => campo.value), ["La foto no se lee"]);
});

test("decidir una verificacion: va lo que ensena la tarjeta y, si ya es otra cosa, lo dice ahi con que recargar", async () => {
  const motivo = "Los datos de esta solicitud cambiaron. Recarga la página para ver los nuevos.";
  const pedidas: unknown[][] = [];
  const respuestas: object[] = [{ error: motivo }, { error: motivo }, { success: true }];
  const decidir = async (...datos: unknown[]) => respuestas[pedidas.push(datos) - 1];
  const pantalla = await abrir("verifications/verification-actions.tsx", "VerificationActions", VERIFICACION, {
    approveVerification: decidir, rejectVerification: decidir,
  });
  const boton = () => buscarElementos(pantalla.arbol(), BotonActualizar)[0]?.props?.mensaje;

  await pantalla.tocar("Aprobar");
  assert.ok(pantalla.texto().includes(motivo));
  assert.equal(boton(), motivo, "trae con qué recargar");

  await pantalla.tocar("Rechazar");
  pantalla.campos()[0]?.onChange({ target: { value: "La foto no se lee" } });
  await pantalla.tocar("Confirmar rechazo");
  assert.ok(pantalla.texto().includes(motivo));
  assert.deepEqual(pantalla.campos().map((campo) => campo.value), ["La foto no se lee"]);
  assert.deepEqual([pantalla.avisos, pantalla.refrescos], [[], []], "nada se da por hecho");

  await pantalla.tocar("Confirmar rechazo");
  assert.deepEqual(pedidas, [
    ["v", "u", VERIFICACION.fotos],
    ["v", "La foto no se lee", VERIFICACION.fotos],
    ["v", "La foto no se lee", VERIFICACION.fotos],
  ]);
  assert.deepEqual([pantalla.avisos, pantalla.refrescos], [[["bien", "Verificación rechazada"]], [true]]);
  assert.ok(!pantalla.texto().includes(motivo), "el aviso de antes se quita");
});

test("decidir una verificacion: si la pagina se refresca con otros datos, van los que la tarjeta enseno al abrirse", async () => {
  const pedidas: unknown[][] = [];
  const decidir = async (...datos: unknown[]) => {
    pedidas.push(datos);
    return { error: "Los datos de esta solicitud cambiaron. Recarga la página para ver los nuevos." };
  };
  const props = { ...VERIFICACION };
  const pantalla = await abrir("verifications/verification-actions.tsx", "VerificationActions", props, {
    approveVerification: decidir, rejectVerification: decidir,
  });
  props.fotos = { selfie: foto("otra-selfie"), frente: foto("otro-frente"), reverso: foto("otro-reverso"), ...DATOS };

  await pantalla.tocar("Aprobar");
  await pantalla.tocar("Rechazar");
  await pantalla.tocar("Confirmar rechazo");
  assert.deepEqual(pedidas, [["v", "u", VERIFICACION.fotos], ["v", "", VERIFICACION.fotos]]);
});

test("decidir una verificacion: mientras se guarda, un segundo toque no manda otra", async () => {
  let llamadas = 0;
  let contestar: (respuesta: object) => void = () => {};
  const pantalla = await abrir("verifications/verification-actions.tsx", "VerificationActions", VERIFICACION, {
    approveVerification: () => {
      llamadas += 1;
      return new Promise<object>((listo) => { contestar = listo; });
    },
  });
  const primero = pantalla.tocar("Aprobar");
  await assert.rejects(pantalla.tocar("Aprobar"), /desactivado/);
  await assert.rejects(pantalla.tocar("Rechazar"), /desactivado/);
  contestar({ success: true });
  await primero;
  assert.equal(llamadas, 1);
  assert.deepEqual(pantalla.avisos, [["bien", "Verificación aprobada"]]);
});

test("resolver una disputa: si se pierde la respuesta, la nota sigue ahi y repetirlo dice que ya se resolvio", async () => {
  const yaResuelta = { error: { code: "P0001", message: "dispute not found or already resolved" } };
  const rpc = async (cual: string) => (cual === "segundo_factor_exigido" ? { data: false, error: null } : yaResuelta);
  const { resolveDispute } = await cargarReal<{ resolveDispute: (datos: object) => Promise<object> }>("app/admin/disputes/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/auth/require-admin": { requireAdmin: async () => ({ user: { id: "admin" }, supabase: { rpc } }) },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
    },
  });
  let intentos = 0;
  const pantalla = await abrir("disputes/dispute-actions.tsx", "DisputeActions", { id: "00000000-0000-4000-8000-000000000001" }, {
    resolveDispute: (datos: object) => (++intentos === 1 ? cortada() : resolveDispute(datos)),
  });
  const nota = "Llego roto y hay fotos";
  pantalla.campos()[0]?.onChange({ target: { value: nota } });
  await pantalla.tocar("A favor del comprador");
  assert.ok(pantalla.texto().includes(MENSAJE_SIN_RESPUESTA));
  assert.deepEqual(pantalla.campos().map((campo) => campo.value), [nota]);

  await pantalla.tocar("A favor del comprador");
  const motivo = "Esta disputa ya se resolvió o ya no existe. Recarga la página.";
  assert.ok(pantalla.texto().includes(motivo));
  assert.equal(buscarElementos(pantalla.arbol(), BotonActualizar)[0]?.props?.mensaje, motivo, "trae con qué recargar");
});

test("agregar o quitar una tienda en las redes, o abrirlas a todas: si la llamada se corta, lo dice, la clave sigue ahi y no se da por hecho", async () => {
  const pregunta = { boton: "Quitar", titulo: "¿Quitar a Ana?", cuerpo: "Ya no podrá conectar sus redes.", confirmar: "Quitar" };
  const pantalla = await abrir("redes/confirmar-con-clave.tsx", "ConfirmarConClave", { ...pregunta, hacer: cortada }, {});
  pantalla.campos()[0]?.onChange({ target: { value: "lo que escribio" } });
  await pantalla.enviar(null);
  assert.ok(pantalla.texto().includes(MENSAJE_SIN_RESPUESTA));
  assert.deepEqual([pantalla.campos().map((campo) => campo.value), pantalla.avisos], [["lo que escribio"], []]);
});

test("denuncia a la autoridad: si la llamada se corta, folio y notas siguen ahi y no se da por presentada", async () => {
  const pantalla = await abrir("moderation/critical/critical-report-form.tsx", "CriticalReportForm", { criticalReportId: "r" }, {
    markAuthorityNotified: cortada,
  });
  const escrito = ["FGR-123", "clave", "Hable con la fiscalia"];
  escrito.forEach((value, i) => pantalla.campos()[i]?.onChange({ target: { value } }));
  await pantalla.enviar(null);
  assert.ok(pantalla.texto().includes(MENSAJE_SIN_RESPUESTA));
  assert.deepEqual(pantalla.campos().map((campo) => campo.value), escrito);
  assert.deepEqual([pantalla.avisos, pantalla.refrescos], [[["mal", MENSAJE_SIN_RESPUESTA]], []]);
});

test("denuncia a la autoridad: si otra persona ya la registro, se dice y la lista se actualiza", async () => {
  for (const [respuesta, refrescos] of [
    [{ error: "Esta denuncia ya estaba registrada. No se cambió nada.", yaResuelto: true }, [true]],
    [{ error: "El folio es obligatorio." }, []],
  ] as const) {
    const pantalla = await abrir("moderation/critical/critical-report-form.tsx", "CriticalReportForm", { criticalReportId: "r" }, {
      markAuthorityNotified: async () => respuesta,
    });
    ["FGR-123", "clave"].forEach((value, i) => pantalla.campos()[i]?.onChange({ target: { value } }));
    await pantalla.enviar(null);
    assert.ok(pantalla.texto().includes(respuesta.error));
    assert.deepEqual([pantalla.avisos, pantalla.refrescos], [[["mal", respuesta.error]], refrescos]);
  }
});
