/**
 * El botón Atrás del teléfono en «Empezar a vender».
 *
 * Los pasos vivían solo en memoria y todos compartían dirección: Atrás salía de
 * la pantalla y borraba lo escrito. En Android ese botón llama a
 * window.history.back() (components/capacitor-init.tsx).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

/** El historial del navegador: `go` avisa después, como el de verdad. */
function historial(inicial: string, antes: string[], mudo: boolean) {
  const oyentes = new Set<() => void>();
  let entradas = [...antes, inicial];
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
        pushState: (_: unknown, __: string, url: string) => {
          const { pathname, search } = new URL(url, direccion());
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

async function montar({ props = {}, direccion = "/empezar-a-vender", antes = ["/perfil"], mudo = false, activar = async (): Promise<object> => ({ success: true }) } = {}) {
  const pintor = pintorDeCliente();
  const navegador = historial(direccion, antes, mudo);
  const replace = espia<[string]>();
  const efectos: Array<() => void> = [];
  const { AltaVendedor } = await cargarReal<{ AltaVendedor: (props: object) => unknown }>(
    "app/(onboarding)/empezar-a-vender/alta-vendedor.tsx",
    {
      stubs: {
        react: { ...pintor.react, useEffect: (efecto: () => void) => { efectos.push(efecto); } },
        "next/navigation": { useRouter: () => ({ replace }) },
        "./actions": { activarModoVendedor: activar },
      },
      aislarEntrada: { reales: ["@/lib/auth/con-tope", "@/lib/perfil/inicial-de-nombre"] },
      globales: { window: navegador.window },
    },
  );
  const { arbol } = pintor.montar(AltaVendedor, { nombre: "Ana", ...props });
  arbol();
  // Los efectos de la primera pintada, como al montar.
  for (const efecto of [...efectos]) efecto();
  /** Lo que recibe el armazón: título, flecha y si está ocupado. */
  const armazon = () => (arbol() as { props: Record<string, unknown> }).props;
  return {
    navegador,
    replace,
    titulo: () => armazon().title,
    ocupado: () => armazon().busy,
    flecha: async () => { (armazon().onBack as () => void)(); await esperar(); },
    atrasDelTelefono: async () => { navegador.window.history.back(); await esperar(); },
    seguir: async () => {
      (buscarElementos(arbol(), "form")[0]!.props!.onSubmit as (evento: object) => void)({ preventDefault() {} });
      await esperar();
    },
    omitir: async () => {
      ((armazon().footer as { props: Record<string, unknown> }).props.onSkip as () => void)();
      await esperar();
    },
    /** Llama a una propiedad del control que la tiene en el paso actual. */
    poner: (prop: string, valor: unknown) => {
      const formulario = buscarElementos(arbol(), "form")[0]!;
      const control = [formulario.props!.children].flat(9).filter(Boolean)
        .flatMap((nodo) => conProp(nodo, prop))[0]!;
      control(valor);
    },
    valor: (id: string) => buscarPorProp(arbol(), "id", id)[0]?.value,
    texto: () => textoDe(arbol()),
  };
}

function conProp(nodo: unknown, prop: string): Array<(valor: unknown) => void> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => conProp(hijo, prop));
  const props = (nodo as { props?: Record<string, unknown> } | null)?.props;
  if (!props) return [];
  return [...(typeof props[prop] === "function" ? [props[prop] as (valor: unknown) => void] : []), ...conProp(props.children, prop)];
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

test("a quien ya vende, Atrás no le enseña el primer paso mientras carga la otra pantalla", async () => {
  const pantalla = await montar({ props: { yaEsVendedor: true, categoriaInicial: "comida" } });
  const titulo = pantalla.titulo();
  await pantalla.atrasDelTelefono();
  assert.deepEqual(pantalla.navegador.entradas(), ["/perfil"]);
  assert.equal(pantalla.titulo(), titulo);
});
