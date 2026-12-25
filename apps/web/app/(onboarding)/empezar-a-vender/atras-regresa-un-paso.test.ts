/**
 * El botón Atrás del teléfono en «Empezar a vender».
 *
 * Los pasos vivían solo en memoria y todos compartían dirección: Atrás salía de
 * la pantalla y borraba lo escrito. En Android ese botón llama a
 * window.history.back() (components/capacitor-init.tsx).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NEGOCIO_CON_CORREO } from "@vicino/shared";
import { crearAlmacenFalso } from "../../../lib/cuentas/pruebas-entorno";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

/** El historial del navegador: `go` avisa después, como el de verdad. */
function historial(inicial: string, antes: string[], mudo: boolean, estado: unknown) {
  const oyentes = new Set<() => void>();
  let entradas = [...antes, inicial];
  let estados: unknown[] = [...antes.map(() => null), estado];
  let donde = antes.length;
  const direccion = () => new URL(entradas[donde]!, "https://x.invalid");
  const location = { get search() { return direccion().search; }, get pathname() { return direccion().pathname; } };
  const go = (n: number) => {
    // Pedir una entrada que no existe no mueve nada ni avisa.
    if (mudo || !entradas[donde + n]) return;
    setImmediate(() => { donde += n; for (const avisar of [...oyentes]) avisar(); });
  };
  return {
    entradas: () => entradas.slice(0, donde + 1),
    window: {
      location,
      history: {
        get state() { return estados[donde]; },
        pushState: (nuevo: unknown, __: string, url: string) => {
          const { pathname, search } = new URL(url, direccion());
          estados = [...estados.slice(0, donde + 1), nuevo];
          entradas = [...entradas.slice(0, donde + 1), pathname + search];
          donde += 1;
        },
        get length() { return entradas.length; },
        go,
        back: () => go(-1),
      },
      addEventListener: (_: string, avisar: () => void, opciones?: { once?: boolean }) => {
        const oyente = opciones?.once ? () => { oyentes.delete(oyente); avisar(); } : avisar;
        oyentes.add(oyente);
      },
      removeEventListener: (_: string, avisar: () => void) => { oyentes.delete(avisar); },
    },
  };
}

const esperar = () => new Promise((seguir) => setTimeout(seguir, 5));

async function montar({ props = {}, direccion = "/empezar-a-vender", antes = ["/perfil"], mudo = false, estado = null as unknown, telefono = undefined as ReturnType<typeof crearAlmacenFalso> | undefined, activar = async (): Promise<object> => ({ success: true }), sesionCerrada = false } = {}) {
  const pintor = pintorDeCliente();
  const navegador = historial(direccion, antes, mudo, estado);
  const replace = espia<[string]>();
  const avisarSesionCerrada = espia<[]>();
  const efectos: Array<() => void | (() => void)> = [];
  /** Lo que se mandó a guardar en cada intento de activar. */
  const mandado: Array<Record<string, unknown>> = [];
  const { AltaVendedor } = await cargarReal<{ AltaVendedor: (props: object) => unknown }>(
    "app/(onboarding)/empezar-a-vender/alta-vendedor.tsx",
    {
      stubs: {
        react: {
          ...pintor.react,
          useEffect: (efecto: (typeof efectos)[number], mira?: unknown[]) => {
            const antes = (pintor.react.useRef as (inicial: unknown) => { current: unknown[] | null })(null);
            if (antes.current && mira?.every((valor, i) => valor === antes.current![i])) return;
            antes.current = mira ?? [];
            efectos.push(efecto);
          },
        },
        "next/navigation": { useRouter: () => ({ replace }) },
        "@/lib/auth/sesion-cerrada": { seCerroLaSesion: async () => sesionCerrada },
        "@/lib/avisar-error": { avisarSesionCerrada },
        "./actions": { activarModoVendedor: (datos: Record<string, unknown>) => { mandado.push(datos); return activar(); } },
      },
      aislarEntrada: { reales: ["@/lib/auth/con-tope", "@/lib/onboarding/avance-del-alta", "@/lib/perfil/inicial-de-nombre", "@vicino/shared"] },
      globales: { window: navegador.window, ...(telefono && { localStorage: telefono }) },
    },
  );
  const { arbol: pintar } = pintor.montar(AltaVendedor, { userId: "ana", nombre: "Ana", ...props });
  let montada = false;
  /** Como React: después de cada pintada corren los efectos de lo que cambió. */
  const arbol = () => {
    const pintado = pintar();
    if (montada) for (const efecto of efectos.splice(0)) efecto();
    return pintado;
  };
  arbol();
  // Los efectos de la primera pintada, como al montar en desarrollo: React los corre, los limpia y los repite.
  const alMontar = efectos.splice(0);
  for (const limpiar of alMontar.map((efecto) => efecto())) limpiar?.();
  const limpiezas = alMontar.map((efecto) => efecto());
  montada = true;
  if (telefono) { await esperar(); arbol(); }
  const control = (prop: string) => {
    const formulario = buscarElementos(arbol(), "form")[0]!;
    return [formulario.props!.children].flat(9).filter(Boolean).flatMap((nodo) => conProp(nodo, prop))[0]!;
  };
  /** Lo que recibe el armazón: título, flecha y si está ocupado. */
  const armazon = () => (arbol() as { props: Record<string, unknown> }).props;
  /** «Continuar» tal como está pintado ahora, para tocarlo cuando haga falta. */
  const continuar = () => {
    const enviar = buscarElementos(arbol(), "form")[0]!.props!.onSubmit as (evento: object) => void;
    return async () => { enviar({ preventDefault() {} }); await esperar(); };
  };
  return {
    navegador,
    replace,
    mandado,
    /** Las veces que se dijo que la sesión se cerró, con el botón para entrar. */
    avisosDeSesion: () => avisarSesionCerrada.llamadas.length,
    titulo: () => armazon().title,
    ocupado: () => armazon().busy,
    error: () => armazon().error,
    /** Ya se está en otra pantalla. */
    desaparecer: () => { for (const limpiar of limpiezas) limpiar?.(); },
    flecha: async () => { (armazon().onBack as () => void)(); await esperar(); },
    atrasDelTelefono: async () => { navegador.window.history.back(); await esperar(); },
    continuar,
    seguir: () => continuar()(),
    omitir: async () => {
      ((armazon().footer as { props: Record<string, unknown> }).props.onSkip as () => void)();
      await esperar();
    },
    /** Llama a una propiedad del control que la tiene en el paso actual. */
    poner: (prop: string, ...valores: unknown[]) => control(prop)(...valores),
    control,
    valor: (id: string) => buscarPorProp(arbol(), "id", id)[0]?.value,
    texto: () => textoDe(arbol()),
    /** La foto con la que se enseña el perfil en el último paso. */
    fotoAlFinal: () => buscarPorProp(arbol(), "activo", false)[0]?.foto,
  };
}

function conProp(nodo: unknown, prop: string): Array<(...valores: unknown[]) => void> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => conProp(hijo, prop));
  const props = (nodo as { props?: Record<string, unknown> } | null)?.props;
  if (!props) return [];
  return [...(typeof props[prop] === "function" ? [props[prop] as (...valores: unknown[]) => void] : []), ...conProp(props.children, prop)];
}

type Pantalla = Awaited<ReturnType<typeof montar>>;

/** De «¿Qué vendes?» a «¿Cómo aceptas pagos?», como negocio. */
async function llegarAPagos(pantalla: Pantalla) {
  pantalla.poner("onChange", "comida");
  await pantalla.seguir();
  pantalla.poner("onChange", "business");
  await pantalla.seguir();
  pantalla.poner("onChange", { target: { value: "Tacos Ana" } });
  await pantalla.seguir();
  await pantalla.omitir();
  pantalla.poner("onChange", { target: { value: "Tacos de canasta en el centro" } });
  await pantalla.seguir();
  assert.equal(pantalla.titulo(), "¿Cómo aceptas pagos?");
}

test("Atrás del teléfono regresa un paso y conserva lo escrito", async () => {
  const pantalla = await montar();
  await llegarAPagos(pantalla);
  await pantalla.atrasDelTelefono();
  assert.equal(pantalla.titulo(), "Describe tu negocio");
  assert.equal(pantalla.valor("descripcion-negocio"), "Tacos de canasta en el centro");
  await pantalla.atrasDelTelefono();
  await pantalla.atrasDelTelefono();
  assert.equal(pantalla.titulo(), "¿Cómo se llama tu negocio?");
  assert.equal(pantalla.valor("nombre-negocio"), "Tacos Ana");
  await pantalla.atrasDelTelefono();
  await pantalla.atrasDelTelefono();
  assert.equal(pantalla.titulo(), "¿Qué vendes?");
  assert.deepEqual(pantalla.navegador.entradas(), ["/perfil", "/empezar-a-vender"], "el siguiente Atrás ya sale a donde estaba");
});

test("la flecha de la pantalla regresa por el mismo camino, sin sumar entradas", async () => {
  const pantalla = await montar();
  await llegarAPagos(pantalla);
  const antes = pantalla.navegador.entradas().length;
  await pantalla.flecha();
  assert.equal(pantalla.titulo(), "Describe tu negocio");
  assert.equal(pantalla.navegador.entradas().length, antes - 1);
  assert.deepEqual(pantalla.replace.llamadas, []);
});

test("Atrás mientras se sube la foto no deja la pantalla bloqueada", async () => {
  const pantalla = await montar({ props: { tipoInicial: "business", categoriaInicial: "comida", nombreNegocioInicial: "Tacos Ana" } });
  await pantalla.seguir();
  await pantalla.seguir();
  await pantalla.seguir();
  assert.equal(pantalla.titulo(), "Agrega una foto");
  pantalla.poner("onBusyChange", true);
  assert.equal(pantalla.ocupado(), true);
  await pantalla.atrasDelTelefono();
  assert.deepEqual([pantalla.titulo(), pantalla.ocupado()], ["¿Cómo se llama tu negocio?", false]);
});

for (const [caso, salir, destino] of [
  ["activar", (pantalla: Pantalla) => pantalla.seguir(), "/vender"],
  ["dejarlo para después", (pantalla: Pantalla) => pantalla.omitir(), "/"],
] as const) {
  test(`al ${caso}, los pasos no se quedan en el historial`, async () => {
    const pantalla = await montar({ props: { categoriaInicial: "comida" } });
    await pantalla.seguir();
    await pantalla.seguir();
    assert.equal(pantalla.titulo(), "Tu perfil para vender");
    await salir(pantalla);
    await esperar();
    assert.deepEqual(pantalla.replace.llamadas, [[destino]]);
    assert.deepEqual(pantalla.navegador.entradas(), ["/perfil", "/empezar-a-vender"], "es la entrada que se reemplaza");
    assert.equal(pantalla.titulo(), "Tu perfil para vender", "no parpadea el primer paso mientras sale");
  });
}

test("al recargar a la mitad se empieza por el primer paso, porque lo escrito ya no está", async () => {
  const pantalla = await montar({ direccion: "/empezar-a-vender?paso=pagos" });
  assert.equal(pantalla.titulo(), "¿Qué vendes?");
  // Un paso que no le toca a quien vende por su cuenta tampoco se pinta.
  await pantalla.seguir();
  pantalla.poner("onChange", "comida");
  await pantalla.seguir();
  assert.equal(pantalla.titulo(), "¿Cómo vas a vender?");
  await pantalla.atrasDelTelefono();
  assert.equal(pantalla.titulo(), "¿Qué vendes?");
});

/** Lo que hace el navegador al recargar: la dirección, el historial y su estado siguen; lo escrito, no. */
async function recargar(pantalla: Pantalla, props: object = {}, telefono?: ReturnType<typeof crearAlmacenFalso>) {
  const entradas = pantalla.navegador.entradas();
  const nueva = await montar({ props, direccion: entradas.at(-1)!, antes: entradas.slice(0, -1), estado: pantalla.navegador.window.history.state, telefono });
  await esperar();
  return nueva;
}

test("al recargar a la mitad, Atrás ya no saca los pasos viejos y vacíos", async () => {
  const antes = await montar();
  await llegarAPagos(antes);
  const pantalla = await recargar(antes);
  assert.equal(pantalla.titulo(), "¿Qué vendes?");
  assert.deepEqual(pantalla.navegador.entradas(), ["/perfil", "/empezar-a-vender"]);

  pantalla.poner("onChange", "comida");
  await pantalla.seguir();
  pantalla.poner("onChange", "business");
  await pantalla.seguir();
  assert.equal(pantalla.titulo(), "¿Cómo se llama tu negocio?");
  await pantalla.atrasDelTelefono();
  assert.equal(pantalla.titulo(), "¿Cómo vas a vender?");
  await pantalla.atrasDelTelefono();
  assert.equal(pantalla.titulo(), "¿Qué vendes?");
  await pantalla.atrasDelTelefono();
  assert.deepEqual(pantalla.navegador.entradas(), ["/perfil"], "y de ahí ya sale a donde estaba");
});

const CLAVE_DEL_ALTA = "vicino:publicar:alta:ana";

test("al recargar a la mitad sigue en su paso, con lo que había escrito", async () => {
  const telefono = crearAlmacenFalso();
  const antes = await montar({ telefono });
  await llegarAPagos(antes);
  antes.poner("onChange", ["Efectivo"]);
  antes.titulo();
  const pantalla = await recargar(antes, {}, telefono);
  assert.equal(pantalla.titulo(), "¿Cómo aceptas pagos?");
  assert.deepEqual(pantalla.navegador.entradas(), antes.navegador.entradas(), "no suma ni quita entradas");
  await pantalla.atrasDelTelefono();
  assert.deepEqual([pantalla.titulo(), pantalla.valor("descripcion-negocio")], ["Describe tu negocio", "Tacos de canasta en el centro"]);
  await pantalla.seguir();
  await pantalla.seguir();
  await pantalla.seguir();
  await esperar();
  assert.deepEqual(pantalla.mandado, [{ categoria: "comida", tipo: "business", nombreNegocio: "Tacos Ana", descripcionNegocio: "Tacos de canasta en el centro", metodosPago: "Efectivo", foto: "" }]);
  assert.equal(telefono.datos.has(CLAVE_DEL_ALTA), false, "activado, ya no queda nada");
});

test("si el teléfono cerró la app, al abrirla de nuevo sigue donde iba y Atrás regresa un paso", async () => {
  const telefono = crearAlmacenFalso();
  const antes = await montar({ telefono });
  await llegarAPagos(antes);
  await antes.atrasDelTelefono();
  antes.poner("onChange", { target: { value: "A medio escribir" } });
  antes.titulo();
  const guardado = telefono.datos.get(CLAVE_DEL_ALTA);

  const pantalla = await montar({ telefono, antes: [] });
  assert.deepEqual([pantalla.titulo(), pantalla.valor("descripcion-negocio")], ["Describe tu negocio", "A medio escribir"]);
  assert.equal(telefono.datos.get(CLAVE_DEL_ALTA), guardado, "abrir no alarga las 24 horas");
  assert.deepEqual(pantalla.navegador.entradas(), ["", "?paso=tipo", "?paso=nombre", "?paso=foto", "?paso=descripcion"].map((paso) => `/empezar-a-vender${paso}`));
  await pantalla.atrasDelTelefono();
  await pantalla.atrasDelTelefono();
  assert.deepEqual([pantalla.titulo(), pantalla.valor("nombre-negocio")], ["¿Cómo se llama tu negocio?", "Tacos Ana"]);
});

test("a quien ya vende no le vuelve nada de aquello", async () => {
  const telefono = crearAlmacenFalso();
  await llegarAPagos(await montar({ telefono }));
  const pantalla = await montar({ telefono, props: { yaEsVendedor: true, categoriaInicial: "comida" } });
  assert.deepEqual([pantalla.titulo(), telefono.datos.size], ["Tu perfil para vender", 0]);
});

test("sin tocar nada no se guarda nada", async () => {
  const telefono = crearAlmacenFalso();
  const pantalla = await montar({ telefono });
  pantalla.titulo();
  assert.equal(telefono.datos.size, 0);
});

test("si se activó y se recarga, Atrás no regresa a los pasos que ya contestó", async () => {
  const antes = await montar();
  await llegarAPagos(antes);
  await antes.omitir();
  const pantalla = await recargar(antes, { yaEsVendedor: true, categoriaInicial: "comida", tipoInicial: "business", nombreNegocioInicial: "Tacos Ana" });
  assert.equal(pantalla.titulo(), "Tu perfil para vender");
  await pantalla.atrasDelTelefono();
  assert.deepEqual([pantalla.titulo(), pantalla.navegador.entradas()], ["Tu perfil para vender", ["/perfil"]]);
});

test("abierta con un paso en la dirección y sin nada detrás, la flecha sale igual", async () => {
  const pantalla = await montar({ direccion: "/empezar-a-vender?paso=tipo", antes: [] });
  await pantalla.flecha();
  assert.deepEqual(pantalla.replace.llamadas, [["/"]]);
});

test("si el navegador no avisa que regresó, se sale igual al segundo", async () => {
  const pantalla = await montar({ props: { categoriaInicial: "comida" }, mudo: true });
  await pantalla.seguir();
  await pantalla.seguir();
  await pantalla.omitir();
  assert.deepEqual(pantalla.replace.llamadas, []);
  await new Promise((seguir) => setTimeout(seguir, 1100));
  assert.deepEqual(pantalla.replace.llamadas, [["/"]]);
});

test("tocar dos veces «Omitir» en el último paso no regresa de más", async () => {
  const pantalla = await montar({ props: { categoriaInicial: "comida" }, antes: ["/", "/buscar", "/perfil"] });
  await pantalla.seguir();
  await pantalla.seguir();
  await Promise.all([pantalla.omitir(), pantalla.omitir()]);
  assert.deepEqual(pantalla.navegador.entradas(), ["/", "/buscar", "/perfil", "/empezar-a-vender"]);
});

test("quien ya vende va directo a publicar", async () => {
  const pantalla = await montar({ props: { yaEsVendedor: true, categoriaInicial: "comida" } });
  await pantalla.seguir();
  assert.deepEqual(pantalla.replace.llamadas, [["/vender"]]);
});

test("si se activó pero la respuesta no llegó, «Crear publicación» tampoco deja los pasos en el historial", async () => {
  const pantalla = await montar({
    props: { yaEsVendedor: true, categoriaInicial: "comida" },
    direccion: "/empezar-a-vender?paso=listo",
    antes: ["/perfil", "/empezar-a-vender", "/empezar-a-vender?paso=tipo"],
  });
  await pantalla.seguir();
  assert.deepEqual(pantalla.replace.llamadas, [["/vender"]]);
  assert.deepEqual(pantalla.navegador.entradas(), ["/perfil", "/empezar-a-vender"]);
});

for (const [caso, activar] of [
  ["la acción contesta que no hay sesión", async () => ({ error: "No autenticado" })],
  ["la petición se fue a la pantalla de entrar", async () => { throw new Error("An unexpected response was received from the server."); }],
] as const) {
  test(`si la sesión se cerró, activar lo dice con el botón para entrar: ${caso}`, async () => {
    const pantalla = await montar({ activar, sesionCerrada: true });
    pantalla.poner("onChange", "comida");
    await pantalla.seguir();
    await pantalla.seguir();
    assert.equal(pantalla.titulo(), "Tu perfil para vender");
    await pantalla.seguir();
    assert.deepEqual([pantalla.avisosDeSesion(), pantalla.error()], [1, ""]);
    assert.equal(pantalla.replace.llamadas.length, 0, "se queda en su paso");
  });
}

test("si activar falla por otra cosa, lo dice en la pantalla y no culpa a la sesión", async () => {
  const pantalla = await montar({ activar: async () => { throw new TypeError("Failed to fetch"); } });
  pantalla.poner("onChange", "comida");
  await pantalla.seguir();
  await pantalla.seguir();
  await pantalla.seguir();
  assert.equal(pantalla.avisosDeSesion(), 0);
  assert.match(String(pantalla.error()), /^No pudimos activar el Modo Vendedor\./);
});

test("a quien ya vende, Atrás no le enseña el primer paso mientras carga la otra pantalla", async () => {
  const pantalla = await montar({ props: { yaEsVendedor: true, categoriaInicial: "comida" } });
  const titulo = pantalla.titulo();
  await pantalla.atrasDelTelefono();
  assert.deepEqual(pantalla.navegador.entradas(), ["/perfil"]);
  assert.equal(pantalla.titulo(), titulo);
});

test("un nombre de negocio con un correo se avisa en su paso, y al cambiarlo se sigue", async () => {
  const pantalla = await montar({ props: { tipoInicial: "business", categoriaInicial: "comida", nombreNegocioInicial: "ventas@example.com" } });
  await pantalla.seguir();
  await pantalla.seguir();
  await pantalla.seguir();
  assert.deepEqual([pantalla.titulo(), pantalla.error()], ["¿Cómo se llama tu negocio?", NEGOCIO_CON_CORREO]);
  pantalla.poner("onChange", { target: { value: "Tacos @ Centro" } });
  await pantalla.seguir();
  assert.deepEqual([pantalla.titulo(), pantalla.error()], ["Agrega una foto", ""]);
});

/**
 * La foto se guarda en el almacén al elegirla, antes de saber si se va a usar.
 * Lo que se descarta aquí se borra; la del perfil y la que ya se mandó a guardar, nunca.
 */
const DEL_PERFIL = "https://x.invalid/la-del-perfil.jpg";
const direccion = (foto: string) => `https://x.invalid/${foto}.jpg`;

async function enLaFoto(activar?: () => Promise<object>) {
  const pantalla = await montar({
    props: { tipoInicial: "business", categoriaInicial: "comida", nombreNegocioInicial: "Tacos Ana", fotoInicial: DEL_PERFIL },
    activar,
  });
  await pantalla.seguir();
  await pantalla.seguir();
  await pantalla.seguir();
  assert.equal(pantalla.titulo(), "Agrega una foto");
  const borradas: string[] = [];
  return {
    ...pantalla,
    borradas,
    /** Termina de subirse una foto: el control la entrega con la manera de borrarla. */
    subir: (foto: string, entregar = pantalla.control("onUploadSuccess")) => entregar(direccion(foto), () => { borradas.push(foto); }),
    alFinal: async () => {
      while (pantalla.titulo() !== "Tu perfil para vender") await pantalla.omitir();
    },
  };
}
type EnLaFoto = Awaited<ReturnType<typeof enLaFoto>>;

const DESCARTES: Array<[caso: string, hacer: (p: EnLaFoto) => Promise<void>, borradas: string[]]> = [
  ["se omite el paso", async (p) => { p.subir("A"); await p.omitir(); }, ["A"]],
  ["se cambia por otra antes de continuar", async (p) => { p.subir("A"); p.subir("B"); await p.seguir(); }, ["A"]],
  ["se había aceptado y se cambia por otra", async (p) => {
    p.subir("A"); await p.seguir(); await p.atrasDelTelefono(); p.subir("B"); await p.seguir();
  }, ["A"]],
  ["se había aceptado una y se omite la siguiente", async (p) => {
    p.subir("A"); await p.seguir(); await p.atrasDelTelefono(); p.subir("B"); await p.omitir();
  }, ["B"]],
  ["se deja la venta para después", async (p) => { p.subir("A"); await p.seguir(); await p.alFinal(); await p.omitir(); p.desaparecer(); }, ["A"]],
  ["se sale con Atrás sin decidir", async (p) => { p.subir("A"); await p.atrasDelTelefono(); p.desaparecer(); }, ["A"]],
  ["termina de subirse cuando ya se salió", async (p) => {
    const entregar = p.control("onUploadSuccess");
    await p.atrasDelTelefono();
    p.desaparecer();
    p.subir("A", entregar);
  }, ["A"]],
  ["no se sube ninguna", async (p) => { await p.seguir(); await p.alFinal(); await p.omitir(); p.desaparecer(); }, []],
];
for (const [caso, hacer, borradas] of DESCARTES) {
  test(`foto del alta: ${caso}`, async () => {
    const pantalla = await enLaFoto();
    await hacer(pantalla);
    assert.deepEqual(pantalla.borradas, borradas);
  });
}

test("foto del alta: si termina de subirse justo al tocar «Continuar», queda elegida y no se borra", async () => {
  const pantalla = await enLaFoto();
  // El toque es de la pantalla de antes, que todavía enseña la del perfil.
  const tocar = pantalla.continuar();
  pantalla.subir("A");
  await tocar();
  await pantalla.alFinal();
  await pantalla.seguir();
  assert.deepEqual([pantalla.mandado.map(({ foto }) => foto), pantalla.borradas], [[direccion("A")], []]);
});

test("foto del alta: tras omitir una, al regresar está la de antes y no se manda ninguna: la base conserva la suya", async () => {
  const pantalla = await enLaFoto();
  pantalla.subir("A");
  await pantalla.omitir();
  await pantalla.atrasDelTelefono();
  await pantalla.seguir();
  await pantalla.alFinal();
  await pantalla.seguir();
  assert.deepEqual([pantalla.mandado.map(({ foto }) => foto), pantalla.borradas], [[""], ["A"]]);
});

test("foto del alta: si cambió la de su perfil antes de regresar, sale la nueva y activar no le pone la de antes", async () => {
  const telefono = crearAlmacenFalso();
  const negocio = { tipoInicial: "business", categoriaInicial: "comida", nombreNegocioInicial: "Tacos Ana" };
  const antes = await montar({ telefono, props: { ...negocio, fotoInicial: DEL_PERFIL } });
  for (let i = 0; i < 3; i += 1) await antes.seguir();
  await antes.omitir();
  assert.equal(antes.titulo(), "Describe tu negocio");
  assert.doesNotMatch(telefono.datos.get(CLAVE_DEL_ALTA)!, /la-del-perfil/);

  const pantalla = await montar({ telefono, antes: [], props: { ...negocio, fotoInicial: direccion("nueva") } });
  while (pantalla.titulo() !== "Tu perfil para vender") await pantalla.omitir();
  assert.equal(pantalla.fotoAlFinal(), direccion("nueva"));
  await pantalla.seguir();
  assert.deepEqual(pantalla.mandado.map(({ foto }) => foto), [""]);
});

test("foto del alta: la que se subió aquí sigue elegida aunque el teléfono haya cerrado la app", async () => {
  const telefono = crearAlmacenFalso();
  const props = { tipoInicial: "business", categoriaInicial: "comida", nombreNegocioInicial: "Tacos Ana", fotoInicial: DEL_PERFIL };
  const antes = await montar({ telefono, props });
  for (let i = 0; i < 3; i += 1) await antes.seguir();
  antes.control("onUploadSuccess")(direccion("A"), () => {});
  await antes.seguir();
  assert.equal(antes.titulo(), "Describe tu negocio");
  const pantalla = await montar({ telefono, antes: [], props });
  while (pantalla.titulo() !== "Tu perfil para vender") await pantalla.omitir();
  await pantalla.seguir();
  assert.deepEqual(pantalla.mandado.map(({ foto }) => foto), [direccion("A")]);
});

for (const [caso, contestar] of [
  ["se guardó", async () => ({ success: true })],
  ["la base dijo que no", async () => ({ error: "No pudimos activar el Modo Vendedor. Intenta de nuevo." })],
  ["la respuesta se perdió", async () => { throw new Error("sin red"); }],
] as const) {
  test(`foto del alta: la que se mandó a guardar no se borra (${caso})`, async () => {
    const pantalla = await enLaFoto(contestar);
    const entregar = pantalla.control("onUploadSuccess");
    pantalla.subir("A");
    await pantalla.seguir();
    await pantalla.alFinal();
    // Otra termina de subirse aquí, cuando ya no se va a usar.
    pantalla.subir("B", entregar);
    await pantalla.seguir();
    assert.deepEqual(pantalla.mandado.map(({ foto }) => foto), [direccion("A")]);
    pantalla.desaparecer();
    assert.deepEqual(pantalla.borradas, ["B"]);
  });
}
