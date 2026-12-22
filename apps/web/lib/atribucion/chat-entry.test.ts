import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";

const VENDEDOR = "11111111-1111-4111-8111-111111111111";
const FICHA = "33333333-3333-4333-8333-333333333333";
const CLAVE = "55555555-5555-4555-8555-555555555555";
const CHAT = "77777777-7777-4777-8777-777777777777";
const COMPRA = { sellerId: VENDEDOR, productId: FICHA, intent: "buy", purchaseKey: CLAVE };

interface Efecto { deps: unknown[]; montar: () => unknown; limpiar: unknown }

/** React de bolsillo: estado, refs y efectos de un solo componente, sin DOM. */
function reactDeBolsillo() {
  const celdas: unknown[] = [];
  let turno = 0;
  let cambio = false;
  let pendientes: Efecto[] = [];
  const montar = (efecto: Efecto) => { efecto.limpiar = efecto.montar(); };
  const desmontar = (efecto: Efecto) => { if (typeof efecto.limpiar === "function") efecto.limpiar(); };
  return {
    react: {
      useRef: (current: unknown) => (celdas[turno++] ??= { current }),
      useState: (inicial: unknown) => {
        const n = turno++;
        if (!(n in celdas)) celdas[n] = inicial;
        return [celdas[n], (valor: unknown) => { cambio ||= !Object.is(valor, celdas[n]); celdas[n] = valor; }];
      },
      useEffect: (efecto: () => unknown, deps: unknown[]) => {
        const n = turno++;
        const previo = celdas[n] as Efecto | undefined;
        if (previo && deps.every((dep, i) => Object.is(dep, previo.deps[i]))) return;
        if (previo) desmontar(previo);
        const nuevo: Efecto = { deps, montar: efecto, limpiar: undefined };
        celdas[n] = nuevo;
        pendientes.push(nuevo);
      },
    },
    pintar(componente: () => unknown): unknown {
      let arbol: unknown;
      do {
        cambio = false; turno = 0; pendientes = [];
        arbol = componente();
        pendientes.forEach(montar);
      } while (cambio);
      return arbol;
    },
    /** Lo que hace StrictMode en desarrollo: desmonta los efectos y los vuelve a montar. */
    remontar() {
      const efectos = celdas.filter((celda): celda is Efecto => typeof celda === "object" && celda !== null && "montar" in celda);
      efectos.forEach(desmontar);
      efectos.forEach(montar);
    },
  };
}

/** La entrada real del chat, recién cargada, con o sin un toque en el botón de comprar de la app. */
async function abrirEntrada({ toque, visible }: { toque: boolean; visible: boolean }) {
  const bolsillo = reactDeBolsillo();
  const Pregunta = () => null;
  const llamadas: unknown[] = [];
  const destinos: string[] = [];
  const router = { replace: (url: string) => { destinos.push(url); } };
  const guardado = new Map<string, string>();
  const localStorage = {
    getItem: (llave: string) => guardado.get(llave) ?? null,
    setItem: (llave: string, valor: string) => { guardado.set(llave, valor); },
    removeItem: (llave: string) => { guardado.delete(llave); },
  };
  if (toque) {
    const { enlaceAlChat } = await cargarReal<typeof import("../chat/entrada-chat")>("lib/chat/entrada-chat.ts", { globales: { localStorage } });
    enlaceAlChat({ vendedorId: VENDEDOR, productoId: FICHA, claveCompra: CLAVE }).onClick();
  }
  let visibilityState = visible ? "visible" : "hidden";
  let alCambiarVisibilidad = () => {};
  let responder: (valor: { chatId: string }) => void = () => {};
  const respuesta = new Promise<{ chatId: string }>((resolver) => { responder = resolver; });

  const { ChatEntry } = await cargarReal<{ ChatEntry: (props: object) => unknown }>("app/(marketplace)/chat/chat-entry.tsx", {
    stubs: {
      react: bolsillo.react,
      "next/navigation": { useRouter: () => router },
      "next/link": { default: () => null },
      "./actions": { iniciarConversacion: (entrada: unknown) => { llamadas.push(entrada); return respuesta; } },
      "./confirmar-entrada": { ConfirmarEntrada: Pregunta },
    },
    globales: { localStorage, document: {
      get visibilityState() { return visibilityState; },
      addEventListener: (_: string, oyente: () => void) => { alCambiarVisibilidad = oyente; },
      removeEventListener: () => {},
    } },
  });

  const pregunta = () => buscarElementos(bolsillo.pintar(() => ChatEntry(COMPRA)), Pregunta)[0]?.props;
  return {
    pregunta, llamadas, destinos,
    remontar: bolsillo.remontar,
    mostrarPagina() { visibilityState = "visible"; alCambiarVisibilidad(); },
    async responder() { responder({ chatId: CHAT }); await respuesta; await Promise.resolve(); },
  };
}

const UNA_COMPRA = [{ sellerId: VENDEDOR, productId: FICHA, intencion: "compra", clave: CLAVE }];

test("un toque en la app abre la conversación una vez, al verse la página y aunque React monte dos veces", async () => {
  const entrada = await abrirEntrada({ toque: true, visible: false });
  assert.equal(entrada.pregunta(), undefined);
  assert.deepEqual(entrada.llamadas, []); // la página todavía no se ve

  entrada.mostrarPagina();
  assert.deepEqual(entrada.llamadas, UNA_COMPRA);
  entrada.remontar();
  entrada.mostrarPagina();
  assert.equal(entrada.pregunta(), undefined);
  assert.deepEqual(entrada.llamadas, UNA_COMPRA);

  await entrada.responder();
  assert.deepEqual(entrada.destinos, [`/chat/${CHAT}`]);
});

test("sin ese toque se pregunta antes, y solo al aceptar se abre la conversación", async () => {
  const entrada = await abrirEntrada({ toque: false, visible: true });
  const pregunta = entrada.pregunta();
  assert.ok(pregunta);
  assert.equal(pregunta.vendedorId, VENDEDOR);
  assert.equal(pregunta.productoId, FICHA);
  assert.equal(pregunta.compra, true);
  entrada.mostrarPagina();
  entrada.remontar();
  assert.deepEqual(entrada.llamadas, []);

  const { onAceptar } = pregunta;
  assert.ok(typeof onAceptar === "function");
  onAceptar();
  onAceptar(); // doble toque
  assert.equal(entrada.pregunta(), undefined);
  assert.deepEqual(entrada.llamadas, UNA_COMPRA);

  await entrada.responder();
  assert.deepEqual(entrada.destinos, [`/chat/${CHAT}`]);
});
