/**
 * Los interruptores de /configuracion/notificaciones cuando el guardado no
 * contesta.
 *
 * Una accion del servidor devuelve `{ error }` cuando dice que no, pero LANZA
 * si la peticion se corta. Sin atrapar eso, lo que venia despues de la llamada
 * no corria: el interruptor se quedaba movido, apagado y girando, sin aviso y
 * sin forma de reintentar, diciendo algo que la cuenta no tenia guardado.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, buscarPorProp, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../../../../lib/sin-lanzar";

type Formulario = (props: { preferenciasIniciales: Record<string, boolean> }) => unknown;
type Guardar = (clave: string, activa: boolean) => Promise<{ success?: true; error?: string }>;
interface Aviso {
  mensaje: string;
  boton: string | null;
  alTocar: (() => void) | null;
}

/** Deja correr lo que el toque puso en marcha: el onClick no devuelve su promesa. */
const asentar = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolver) => setImmediate(resolver));
};

async function montar(guardar: Guardar, iniciales: Record<string, boolean> = {}, conectarRedes = false, sesionCerrada = false, pagos = false) {
  const pintor = pintorDeCliente();
  const avisos: Aviso[] = [];
  const guardados: Array<[string, boolean]> = [];
  let recargas = 0;
  let entradas = 0;
  const anotar = (mensaje: string, opciones?: { id?: number; action?: { label: string; onClick: () => void } }) => {
    const aviso = { mensaje, boton: opciones?.action?.label ?? null, alTocar: opciones?.action?.onClick ?? null };
    // Con el id de otro, lo reemplaza.
    if (opciones?.id) avisos[opciones.id - 1] = aviso;
    else avisos.push(aviso);
    return opciones?.id ?? avisos.length;
  };
  const { PreferenciasForm } = await cargarReal<{ PreferenciasForm: Formulario }>(
    "app/(marketplace)/configuracion/notificaciones/preferencias-form.tsx",
    {
      stubs: {
        react: pintor.react,
        sonner: { toast: Object.assign(anotar, { error: anotar, success: () => 0, dismiss: () => undefined }) },
        "@/lib/redes/bandera-conectar": { CONECTAR_REDES_ACTIVO: conectarRedes },
        "@/lib/pagos/flag": { pagosHabilitado: () => pagos },
        "@/lib/auth/sesion-cerrada": { seCerroLaSesion: async () => sesionCerrada, irAEntrar: () => { entradas += 1; } },
        "@/hooks/usePushNotifications": {
          leerPermisoPush: async () => "no-nativo",
          pedirPermisoPush: async () => "no-nativo",
        },
        "./actions": {
          guardarPreferenciaNotificacion: (clave: string, activa: boolean) => {
            guardados.push([clave, activa]);
            return guardar(clave, activa);
          },
        },
      },
      globales: { window: { location: { reload: () => { recargas += 1; } } } },
    },
  );
  const pantalla = pintor.montar(PreferenciasForm, { preferenciasIniciales: iniciales });
  const interruptor = (titulo: string) => {
    const props = buscarPorProp(pantalla.arbol(), "role", "switch").find((candidato) => textoDe(candidato.children).startsWith(titulo));
    assert.ok(props, `no hay interruptor «${titulo}»`);
    return {
      texto: textoDe(props.children),
      encendido: props["aria-checked"] === true,
      guardando: props.disabled === true,
      tocar: async () => {
        (props.onClick as () => void)();
        await asentar();
      },
    };
  };
  return { interruptor, avisos, guardados, entradas: () => entradas, recargas: () => recargas, texto: () => textoDe(pantalla.arbol()) };
}

test("si la petición se corta al guardar, el interruptor vuelve a su sitio, deja de girar y ofrece reintentar", async () => {
  let cortes = 1;
  const pantalla = await montar(async () => {
    if (cortes > 0) {
      cortes -= 1;
      throw new TypeError("Failed to fetch");
    }
    return { success: true };
  });
  await pantalla.interruptor("Mensajes de chat").tocar();

  const chat = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual(
    { encendido: chat.encendido, guardando: chat.guardando },
    { encendido: true, guardando: false },
    "la pantalla tiene que decir lo que la cuenta tiene guardado, y dejar tocar otra vez",
  );
  assert.equal(pantalla.avisos.length, 1);
  assert.equal(pantalla.avisos[0]?.boton, "Reintentar");
  assert.doesNotMatch(pantalla.avisos[0]?.mensaje ?? "", /fetch/i, "el texto del navegador no llega a la persona");

  // Reintentar repite el MISMO cambio, no el contrario.
  pantalla.avisos[0]?.alTocar?.();
  await asentar();
  assert.deepEqual(pantalla.guardados, [["chat", false], ["chat", false]]);
  const tras = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual({ encendido: tras.encendido, guardando: tras.guardando }, { encendido: false, guardando: false });
});

for (const [caso, guardar] of [
  ["el servidor lo dice", async () => ({ error: "No autenticado" })],
  ["la petición se cae", async () => { throw new TypeError("Failed to fetch"); }],
] as Array<[string, Guardar]>) {
  test(`si la sesión se cerró, el interruptor vuelve a su sitio y el aviso ofrece entrar, no reintentar (${caso})`, async () => {
    const pantalla = await montar(guardar, {}, false, true);
    await pantalla.interruptor("Mensajes de chat").tocar();
    assert.equal(pantalla.interruptor("Mensajes de chat").encendido, true);
    assert.deepEqual(pantalla.avisos.map(({ boton }) => boton), ["Entrar"]);
    assert.match(pantalla.avisos[0]?.mensaje ?? "", /^Tu sesión se cerró\. Entra otra vez/);
    pantalla.avisos[0]?.alTocar?.();
    assert.equal(pantalla.entradas(), 1);
  });
}

test("si la petición se queda colgada, a los 20 segundos deja de esperar y ofrece reintentar", async (t) => {
  // Es lo que hace un teléfono que pierde la señal a mitad: ni contesta ni falla.
  let colgada = true;
  const pantalla = await montar(() => (colgada ? new Promise<never>(() => undefined) : Promise.resolve({ success: true })));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await pantalla.interruptor("Mensajes de chat").tocar();

  t.mock.timers.tick(19_999);
  await asentar();
  assert.equal(pantalla.interruptor("Mensajes de chat").guardando, true, "antes del plazo sigue esperando");
  assert.equal(pantalla.avisos.length, 0);

  t.mock.timers.tick(1);
  await asentar();
  const chat = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual({ encendido: chat.encendido, guardando: chat.guardando }, { encendido: true, guardando: false });
  assert.equal(pantalla.avisos.length, 1);
  // Para entonces se puede estar en otra pantalla: el aviso tiene que decir de qué habla.
  assert.match(pantalla.avisos[0]?.mensaje ?? "", /tu preferencia/);

  colgada = false;
  pantalla.avisos[0]?.alTocar?.();
  await asentar();
  const tras = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual({ encendido: tras.encendido, guardando: tras.guardando }, { encendido: false, guardando: false });
});

test("el corte de un interruptor no deja girando ni mueve a los demás", async () => {
  const pantalla = await montar(async (clave) => {
    if (clave === "ventas") throw new TypeError("Load failed");
    return { success: true };
  }, { comunidades: false });
  await pantalla.interruptor("Ventas y citas").tocar();
  await pantalla.interruptor("Mensajes de chat").tocar();

  const estado = Object.fromEntries(
    ["Mensajes de chat", "Ventas y citas", "Comunidades", "Novedades de VICINO"].map((titulo) => {
      const { encendido, guardando } = pantalla.interruptor(titulo);
      return [titulo, { encendido, guardando }];
    }),
  );
  assert.deepEqual(estado, {
    "Mensajes de chat": { encendido: false, guardando: false },
    "Ventas y citas": { encendido: true, guardando: false },
    Comunidades: { encendido: false, guardando: false },
    "Novedades de VICINO": { encendido: true, guardando: false },
  });
});

test("desde una página de la versión anterior ofrece actualizar, no reintentar lo que no va a salir", async () => {
  const pantalla = await montar(() =>
    Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" })));
  await pantalla.interruptor("Mensajes de chat").tocar();

  const chat = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual({ encendido: chat.encendido, guardando: chat.guardando }, { encendido: true, guardando: false });
  assert.deepEqual(pantalla.avisos.map(({ mensaje, boton }) => ({ mensaje, boton })), [{ mensaje: MENSAJE_OTRA_VERSION, boton: "Actualizar" }]);
  pantalla.avisos[0]?.alTocar?.();
  assert.equal(pantalla.recargas(), 1);
});

test("si el servidor dice que no, vuelve a su sitio con el motivo del servidor", async () => {
  const pantalla = await montar(async () => ({ error: "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo." }));
  await pantalla.interruptor("Comunidades").tocar();

  const comunidades = pantalla.interruptor("Comunidades");
  assert.deepEqual({ encendido: comunidades.encendido, guardando: comunidades.guardando }, { encendido: true, guardando: false });
  assert.deepEqual(pantalla.avisos.map(({ mensaje, boton }) => ({ mensaje, boton })), [
    { mensaje: "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.", boton: "Reintentar" },
  ]);
});

test("si se guardó, se queda en lo elegido y no avisa de nada", async () => {
  const pantalla = await montar(async () => ({ success: true }));
  await pantalla.interruptor("Novedades de VICINO").tocar();

  const novedades = pantalla.interruptor("Novedades de VICINO");
  assert.deepEqual({ encendido: novedades.encendido, guardando: novedades.guardando }, { encendido: false, guardando: false });
  assert.deepEqual(pantalla.guardados, [["novedades", false]]);
  assert.deepEqual(pantalla.avisos, []);
});

/**
 * El permiso del teléfono se cambia en Ajustes, fuera de la app. La pantalla lo
 * leía una sola vez, al abrirse: quien iba a Ajustes a encenderlo —que es lo que
 * el propio aviso le pide— volvía a una pantalla que seguía diciendo «bloqueadas».
 */
const BajarLaApp = () => null;

/** Pinta el primer componente que recibe esa propiedad. */
function buscarPorTipo(nodo: unknown, propiedad: string): unknown {
  if (Array.isArray(nodo)) return nodo.map((hijo) => buscarPorTipo(hijo, propiedad)).find((hallado) => hallado !== undefined);
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return undefined;
  const { type, props } = nodo as { type: unknown; props: Record<string, unknown> };
  return typeof type === "function" && propiedad in props ? (type as (p: unknown) => unknown)(props) : buscarPorTipo(props.children, propiedad);
}

async function montarConPermiso(leer: () => Promise<string>, alEscuchar: () => Promise<void> = async () => undefined) {
  const pintor = pintorDeCliente();
  // Como React con dependencias vacías: el efecto corre una vez, tras la primera pintada.
  const efectos: Array<() => void | (() => void)> = [];
  let pintada = false;
  let alVolver: ((estado: { isActive: boolean }) => void) | null = null;
  let oyentesQuitados = 0;
  const { PreferenciasForm } = await cargarReal<{ PreferenciasForm: Formulario }>(
    "app/(marketplace)/configuracion/notificaciones/preferencias-form.tsx",
    {
      stubs: {
        react: { ...pintor.react, useEffect: (efecto: () => void | (() => void)) => { if (!pintada) efectos.push(efecto); } },
        sonner: { toast: Object.assign(() => 0, { error: () => 0, success: () => 0, dismiss: () => undefined }) },
        "@capacitor/app": {
          App: {
            addListener: async (evento: string, oyente: (estado: { isActive: boolean }) => void) => {
              assert.equal(evento, "appStateChange");
              await alEscuchar();
              alVolver = oyente;
              return { remove: async () => { oyentesQuitados += 1; } };
            },
          },
        },
        "@/hooks/usePushNotifications": { leerPermisoPush: leer, pedirPermisoPush: leer },
        "@/components/shared/bajar-la-app": { BajarLaApp },
        "./actions": { guardarPreferenciaNotificacion: async () => ({ success: true }) },
      },
      globales: { window: {} },
    },
  );
  const pantalla = pintor.montar(PreferenciasForm, { preferenciasIniciales: {} });
  pantalla.arbol();
  pintada = true;
  const limpiezas = efectos.map((efecto) => efecto());
  await asentar();
  return {
    /** Lo que la pantalla le pasa al aviso del permiso. */
    permiso: () => buscarPorProp(pantalla.arbol(), "pidiendo", false)[0]?.permiso,
    /** Si el aviso del permiso trae dónde bajar la app. */
    diceDondeBajarla: () => {
      const aviso = buscarPorTipo(pantalla.arbol(), "pidiendo");
      return buscarElementos(aviso, BajarLaApp).length > 0;
    },
    volverALaApp: async (activa = true) => {
      alVolver?.({ isActive: activa });
      await asentar();
    },
    salir: async () => {
      for (const limpiar of limpiezas) if (typeof limpiar === "function") limpiar();
      await asentar();
      return oyentesQuitados;
    },
    oyentesQuitados: () => oyentesQuitados,
  };
}

test("en el navegador dice dónde bajar la app; dentro de la app habla del permiso", async () => {
  assert.equal((await montarConPermiso(async () => "no-nativo")).diceDondeBajarla(), true);
  for (const permiso of ["denegado", "sin-pedir", "error"]) assert.equal((await montarConPermiso(async () => permiso)).diceDondeBajarla(), false, permiso);
});

test("al volver de Ajustes con el permiso ya encendido, deja de decir que está bloqueado", async () => {
  let permiso = "denegado";
  const pantalla = await montarConPermiso(async () => permiso);
  assert.equal(pantalla.permiso(), "denegado");

  // La persona sale a Ajustes: irse no es motivo para leer nada.
  permiso = "concedido";
  await pantalla.volverALaApp(false);
  assert.equal(pantalla.permiso(), "denegado");

  await pantalla.volverALaApp();
  assert.equal(pantalla.permiso(), "concedido");
});

test("y al revés: si lo apagó en Ajustes, al volver lo dice", async () => {
  let permiso = "concedido";
  const pantalla = await montarConPermiso(async () => permiso);
  permiso = "denegado";
  await pantalla.volverALaApp();
  assert.equal(pantalla.permiso(), "denegado");
});

test("al salir de la pantalla deja de escuchar, y una lectura que llega tarde no escribe nada", async () => {
  let permiso = "denegado";
  const pantalla = await montarConPermiso(async () => permiso);
  assert.equal(await pantalla.salir(), 1);
  permiso = "concedido";
  await pantalla.volverALaApp();
  assert.equal(pantalla.permiso(), "denegado");
});

test("si se sale antes de que el teléfono conteste, el oyente no se queda puesto", async () => {
  let contestar: () => void = () => undefined;
  const pantalla = await montarConPermiso(async () => "concedido", () => new Promise((resolver) => { contestar = resolver; }));
  assert.equal(await pantalla.salir(), 0, "todavía no hay nada que quitar");
  contestar();
  await asentar();
  assert.equal(pantalla.oyentesQuitados(), 1);
});

test("si el teléfono no deja escuchar, la pantalla se queda con la lectura de entrada", async () => {
  const pantalla = await montarConPermiso(async () => "denegado", () => Promise.reject(new Error("sin plugin")));
  assert.equal(pantalla.permiso(), "denegado");
  assert.equal(await pantalla.salir(), 0);
});

test("«Comunidades» dice qué suena en el teléfono y qué se queda en la campana; «Novedades» sigue sin sonar", async () => {
  const pantalla = await montar(async () => ({ success: true }));
  const comunidades = pantalla.interruptor("Comunidades").texto;
  assert.match(comunidades, /Recordatorios de los eventos a los que vas/);
  assert.match(comunidades, /solo aparecen en la campana/);
  assert.doesNotMatch(comunidades, /no suena/);
  assert.match(pantalla.interruptor("Novedades de VICINO").texto, /no suena en el teléfono/);
  // Al final se dice lo mismo: a quien organiza y no marcó «Asistiré» no le suena nada de su evento.
  assert.match(pantalla.texto(), /En tu teléfono suenan [^.]*recordatorios de los eventos a los que vas\./);
});

test("«Mensajes de chat» habla de las redes conectadas solo cuando ya se pueden conectar", async () => {
  const dice = async (conectarRedes: boolean) =>
    (await montar(async () => ({ success: true }), {}, conectarRedes)).interruptor("Mensajes de chat").texto;
  assert.doesNotMatch(await dice(false), /redes/);
  assert.match(await dice(true), /tus redes conectadas/);
});

test("«Ventas y citas» habla de los pagos con tarjeta solo cuando están encendidos", async () => {
  const dice = async (pagos: boolean) =>
    (await montar(async () => ({ success: true }), {}, false, false, pagos)).interruptor("Ventas y citas").texto;
  assert.doesNotMatch(await dice(false), /pago|tarjeta/i);
  assert.match(await dice(true), /\. También cuando cambia un pago con tarjeta\.$/);
});
