/** La caja de Descubrir: cuándo busca, qué se ve mientras, y que una respuesta vieja no pisa a la nueva. */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../lib/pruebas/pintar-cliente";
import { deOtraVersion, reposo } from "../../lib/pruebas/pantalla-de-comunidad";

type Modulo = typeof import("./buscar-comunidades");
type Comunidad = { id: string; nombre: string; soy_miembro: boolean };
interface Pedido {
  texto: string;
  contestar: (respuesta: unknown) => Promise<void>;
  cortar: (error: unknown) => Promise<void>;
}
const comunidad = (n: number, nombre = `Vecinos ${n}`): Comunidad => ({ id: `c${n}`, nombre, soy_miembro: false });
const CERCA = "Las de cerca";
const Tarjeta = ({ comunidad: c }: { comunidad: Comunidad }) => createElement("article", null, c.nombre);

async function abrir(lat: number | null = 19.04, lng: number | null = -98.2) {
  const pintor = pintorDeCliente();
  const { react, correr } = conEfectos(pintor.react);
  const relojes = new Map<number, () => void>();
  const pedidos: Pedido[] = [];
  const ubicaciones: unknown[] = [];
  const avisadas: unknown[][] = [];
  let numero = 0;
  const { BuscarComunidades } = await cargarReal<Modulo>("components/comunidades/buscar-comunidades.tsx", {
    globales: {
      setTimeout: (alSonar: () => void) => {
        numero += 1;
        relojes.set(numero, alSonar);
        return numero;
      },
      clearTimeout: (cual: number) => void relojes.delete(cual),
    },
    stubs: {
      react,
      "@/lib/net/segundo-plano": {
        enSegundoPlano: () => ({ texto, ...donde }: { texto: string }) => {
          ubicaciones.push(donde);
          return new Promise((resolver, rechazar) => {
            const luego = (seguir: (valor: unknown) => void) => async (valor: unknown) => {
              seguir(valor);
              await reposo();
              pintar();
            };
            pedidos.push({ texto, contestar: luego(resolver), cortar: luego(rechazar) });
          });
        },
      },
      "./comunidad-card": { ComunidadCard: Tarjeta },
    },
  });
  const pintada = pintor.montar(BuscarComunidades as (props: unknown) => unknown, {
    lat, lng, onEstado: (...cambio: unknown[]) => avisadas.push(cambio), children: CERCA,
  });
  function pintar(): unknown {
    const arbol = pintada.arbol();
    correr();
    return arbol;
  }
  pintar();
  return {
    pedidos, ubicaciones, avisadas, pintada,
    html: () => renderToStaticMarkup(createElement(Fragment, null, pintar() as ReactNode)),
    escribir: (value: string) => {
      const campo = buscarElementos(pintar(), "input")[0]?.props as { onChange: (evento: unknown) => void };
      campo.onChange({ target: { value } });
      pintar();
    },
    /** Pasa la pausa: suenan los relojes que sigan puestos. */
    pausa: () => {
      const listos = [...relojes.values()];
      relojes.clear();
      listos.forEach((alSonar) => alSonar());
      pintar();
    },
    relojes: () => relojes.size,
    tarjetas: () => buscarElementos(pintar(), Tarjeta).map((t) => t.props as Record<string, unknown> & { comunidad: Comunidad }),
    /** «Reintentar» del aviso que dice eso. */
    reintentar: (error: string) => {
      const [aviso] = buscarPorProp(pintar(), "error", error);
      (aviso as { onReintentar: () => void }).onReintentar();
      pintar();
    },
  };
}

test("con una o dos letras no busca: dice cuántas faltan y sigue la lista de cerca", async () => {
  const p = await abrir();
  assert.match(p.html(), new RegExp(CERCA));
  p.escribir("ve");
  assert.match(p.html(), /Escribe al menos 3 letras\./);
  assert.match(p.html(), new RegExp(CERCA));
  assert.equal(p.relojes(), 0);
});

test("busca una sola vez, lo último que se escribió, y cambia la lista de cerca por lo que encontró", async () => {
  const p = await abrir();
  for (const texto of ["vec", "veci", "vecinos"]) p.escribir(texto);
  assert.equal(p.relojes(), 1);
  assert.equal(p.pedidos.length, 0);
  assert.match(p.html(), /Buscando…/);
  assert.doesNotMatch(p.html(), new RegExp(CERCA));
  p.pausa();
  assert.deepEqual(p.pedidos.map((x) => x.texto), ["vecinos"]);
  assert.deepEqual(p.ubicaciones, [{ lat: 19.04, lng: -98.2 }]);
  await p.pedidos[0]!.contestar({ data: [comunidad(1)] });
  assert.match(p.html(), /1 comunidad<.*Vecinos 1/);
  assert.equal(p.relojes(), 0);
});

test("la respuesta de lo que se escribió antes no se pinta; se pide lo último y sale eso", async () => {
  const p = await abrir();
  p.escribir("vec");
  p.pausa();
  p.escribir("vecinos");
  // Una a la vez: lo nuevo espera a que conteste la de antes.
  assert.equal(p.relojes(), 0);
  await p.pedidos[0]!.contestar({ data: [comunidad(1, "Vecindad")] });
  assert.doesNotMatch(p.html(), /Vecindad/);
  assert.match(p.html(), /Buscando…/);
  p.pausa();
  assert.deepEqual(p.pedidos.map((x) => x.texto), ["vec", "vecinos"]);
  await p.pedidos[1]!.contestar({ data: [comunidad(2), comunidad(3)] });
  assert.match(p.html(), /2 comunidades<.*Vecinos 2.*Vecinos 3/);
});

test("al borrar lo escrito vuelve la lista de cerca, también con una respuesta en camino", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pintada.tocar("Borrar lo escrito");
  assert.match(p.html(), new RegExp(CERCA));
  await p.pedidos[0]!.contestar({ data: [comunidad(1)] });
  assert.match(p.html(), new RegExp(CERCA));
  assert.doesNotMatch(p.html(), /Vecinos 1/);
  assert.ok(!p.pintada.botones().includes("Borrar lo escrito"));
});

test("sin conexión lo dice y deja reintentar lo mismo", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.cortar(new TypeError("Failed to fetch"));
  assert.match(p.html(), /role="alert"[^>]*>Sin conexión\. Revisa tu red e inténtalo de nuevo\./);
  assert.match(p.html(), />Reintentar</);
  assert.doesNotMatch(p.html(), /Buscando…/);
  // Se queda así: no insiste por su cuenta.
  assert.equal(p.relojes(), 0);
  p.reintentar("Sin conexión. Revisa tu red e inténtalo de nuevo.");
  assert.match(p.html(), /Buscando…/);
  p.pausa();
  assert.deepEqual(p.pedidos.map((x) => x.texto), ["vecinos", "vecinos"]);
  await p.pedidos[1]!.contestar({ data: [comunidad(1)] });
  assert.match(p.html(), /Vecinos 1/);
});

test("si se cortó por tardar no dice que falta la conexión: el lento puede ser el servidor", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.cortar(new DOMException("signal is aborted without reason", "AbortError"));
  assert.match(p.html(), /role="alert"[^>]*>Está tardando más de lo normal\. Inténtalo de nuevo\./);
  assert.match(p.html(), />Reintentar</);
});

test("un fallo se olvida al tocar lo escrito: si se escribe lo mismo, lo intenta otra vez", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.cortar(new TypeError("Failed to fetch"));
  p.escribir("vecinos d");
  p.escribir("vecinos");
  assert.doesNotMatch(p.html(), /Sin conexión/);
  p.pausa();
  assert.equal(p.pedidos.length, 2);
});

test("lo encontrado se olvida al vaciar la caja: en la lista de cerca se pudo entrar a una", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.contestar({ data: [comunidad(1)] });
  // Con dos letras ya no hay nada que buscar, igual que vacía.
  p.escribir("ve");
  p.escribir("vecinos");
  assert.deepEqual(p.tarjetas(), []);
  p.pausa();
  await p.pedidos[1]!.contestar({ data: [{ ...comunidad(1), soy_miembro: true }] });
  assert.deepEqual(p.tarjetas().map((t) => t.comunidad.soy_miembro), [true]);
});

test("también se olvida lo que venía en camino al vaciar la caja", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  p.escribir("");
  p.escribir("vecinos");
  await p.pedidos[0]!.contestar({ data: [comunidad(1)] });
  assert.deepEqual(p.tarjetas(), []);
  p.pausa();
  assert.deepEqual(p.pedidos.map((x) => x.texto), ["vecinos", "vecinos"]);
});

test("mientras no se vacíe, volver a lo que ya se encontró no lo pide otra vez", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.contestar({ data: [comunidad(1)] });
  p.escribir("vecinos d");
  p.escribir("vecinos");
  assert.match(p.html(), /Vecinos 1/);
  assert.equal(p.relojes(), 0);
});

test("el motivo que manda el servidor se lee tal cual, y uno que no es de la red no le echa la culpa a la red", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  const motivo = "Demasiadas solicitudes. Espera un momento e intenta de nuevo.";
  await p.pedidos[0]!.contestar({ error: motivo });
  assert.ok(p.html().includes(motivo));
  p.reintentar(motivo);
  p.pausa();
  await p.pedidos[1]!.cortar(new Error("An unexpected response was received from the server."));
  assert.match(p.html(), /No se pudo buscar\. Inténtalo de nuevo\./);
  assert.doesNotMatch(p.html(), /Sin conexión/);
});

test("desde una página de la versión anterior ofrece actualizarla, no reintentar", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.cortar(await deOtraVersion().catch((error: unknown) => error));
  assert.match(p.html(), />Actualizar</);
  assert.doesNotMatch(p.html(), />Reintentar</);
});

test("si la base todavía no sabe buscar, la caja se quita y Descubrir queda como antes", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.contestar({ sinBuscador: true });
  assert.doesNotMatch(p.html(), /<input|Buscando…|alert/);
  assert.match(p.html(), new RegExp(CERCA));
  assert.equal(p.relojes(), 0);
});

test("sin ubicación también busca, y si no sale nada dice por qué puede faltar una privada", async () => {
  const p = await abrir(null, null);
  p.escribir("vecinos");
  p.pausa();
  assert.deepEqual(p.ubicaciones, [{ lat: null, lng: null }]);
  await p.pedidos[0]!.contestar({ data: [] });
  assert.match(p.html(), /Para que salgan las privadas de tu zona, borra lo escrito y dinos dónde estás\./);
  assert.doesNotMatch(p.html(), /si están cerca de ti/);
});

test("sin resultados lo dice con lo que se buscó, y con veinte avisa que puede haber más", async () => {
  const p = await abrir();
  p.escribir("  tenis   de mesa ");
  p.pausa();
  await p.pedidos[0]!.contestar({ data: [] });
  assert.match(p.html(), /No encontramos ninguna comunidad con «tenis de mesa»\..*Las privadas solo salen si están cerca de ti\./);
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[1]!.contestar({ data: Array.from({ length: 20 }, (_, i) => comunidad(i)) });
  assert.match(p.html(), /Salen las primeras 20\. Escribe más letras para encontrar la tuya\./);
});

test("al unirse cambian la tarjeta y la lista de cerca, y en las mías no se ofrece salir", async () => {
  const p = await abrir();
  p.escribir("vecinos");
  p.pausa();
  await p.pedidos[0]!.contestar({ data: [comunidad(1), comunidad(2)] });
  const estado = { soy_miembro: true, mi_rol: "member", solicitud_pendiente: false, miembros_count: 8 };
  (p.tarjetas()[1]!.onEstado as (id: string, e: object) => void)("c2", estado);
  assert.deepEqual(p.tarjetas().map((t) => [t.comunidad.soy_miembro, t.sinSalir, t.conBoton]), [[false, true, true], [true, true, true]]);
  assert.deepEqual(p.avisadas, [["c2", estado]]);
});

test("la caja es un buscador con nombre, y Enter solo esconde el teclado", async () => {
  const p = await abrir();
  assert.equal(buscarPorProp(p.pintada.arbol(), "role", "search").length, 1);
  assert.match(p.html(), /<input[^>]*type="search"[^>]*aria-label="Busca una comunidad por su nombre"/);
  let evitado = false;
  const [formulario] = buscarElementos(p.pintada.arbol(), "form");
  (formulario!.props!.onSubmit as (evento: unknown) => void)({ preventDefault: () => (evitado = true) });
  assert.equal(evitado, true);
});
