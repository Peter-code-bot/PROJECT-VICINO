/**
 * Abrir un chat que ya no existe: la otra persona se dio de baja y el aviso que lleva a
 * el sigue ahi. Se abre la lista, que dice por que. Vive aqui y no en [id]/ porque
 * `node --test` lee los corchetes como un patron y se saltaria el archivo sin avisar.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";

type Pagina = typeof import("./[id]/page");
type Cascaron = typeof import("./[id]/chat-de-otra-cuenta");

const CHAT = "11111111-1111-4111-8111-111111111111";
const A_LA_LISTA = `/chat?chatError=${encodeURIComponent("Esa conversación ya no está disponible.")}`;

/** La pagina con lo que contesta la carga del chat. */
async function abrir(carga: object, unificada: "0" | "1" = "0") {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA = unificada;
  const pagina = await cargarReal<Pagina>("app/(marketplace)/chat/[id]/page.tsx", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "yo" } } }) } }) },
      "@/lib/chat/cargar-chat": { cargarChat: async () => carga },
    },
    aislarEntrada: { reales: ["next/navigation", "@/lib/chat/bandeja-unificada", "@/lib/chat/sin-ese-chat"] },
  });
  return pagina.default({ params: Promise.resolve({ id: CHAT }), searchParams: Promise.resolve({}) });
}

/** A donde manda redirect(): el codigo que lanza es `NEXT_REDIRECT;<modo>;<ruta>;<estado>;`. */
const destino = (error: unknown) => String((error as { digest?: string }).digest).split(";").slice(0, 3);

test("un chat que ya no existe abre la lista con el motivo, en vez de un 404", async () => {
  await assert.rejects(abrir({ estado: "no_encontrado" }), (error) => {
    assert.deepEqual(destino(error), ["NEXT_REDIRECT", "replace", A_LA_LISTA]);
    return true;
  });
});

test("un fallo al leerlo no se confunde con que no exista", async () => {
  await assert.rejects(abrir({ estado: "error", motivo: "chat" }), /No se pudo cargar la conversación/);
});

test("con la bandeja de varias cuentas, antes se busca en las demas del telefono", async () => {
  const elemento = await abrir({ estado: "no_encontrado" }, "1");
  assert.deepEqual(elemento.props, { chatId: CHAT, activa: "yo" });
});

/** El cascaron de esa bandeja, cuando la busqueda termina en `estado`. */
async function buscarEnElTelefono(estado: "nadie" | "error") {
  const irA = espia<[string]>();
  const memoria: unknown[] = [];
  let turno = 0;
  let porCorrer: Array<() => unknown> = [];
  // React de juguete: guarda el estado entre pintadas y corre cada efecto cuando cambia lo que mira.
  const react = {
    useState: (inicial: unknown) => {
      const n = turno++;
      if (!(n in memoria)) memoria[n] = inicial;
      return [memoria[n], (valor: unknown) => void (memoria[n] = valor)];
    },
    useMemo: (crear: () => unknown) => crear(),
    useSyncExternalStore: (_avisar: unknown, enElNavegador: () => unknown) => enElNavegador(),
    useEffect: (efecto: () => unknown, mira: unknown[]) => {
      const n = turno++;
      const antes = memoria[n] as unknown[] | undefined;
      memoria[n] = mira;
      if (!antes || mira.some((valor, i) => valor !== antes[i])) porCorrer.push(efecto);
    },
  };
  const router = { replace: irA, refresh: () => assert.fail("no hay nada que refrescar") };
  const { ChatDeOtraCuenta } = await cargarReal<Cascaron>("app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx", {
    stubs: {
      react,
      "next/navigation": { useRouter: () => router },
      "@/lib/cuentas/use-cuentas": { useCuentas: () => [{ userId: "otra" }] },
      "@/lib/chat/sondear-cuenta": { abrirChatDeOtraCuenta: async () => ({ estado }), rondaDelCascaron: () => "1" },
      "@/lib/chat/pista-de-cuenta": { leerPista: () => null, borrarPista: () => {} },
    },
    aislarEntrada: { reales: ["@/lib/chat/sin-ese-chat"] },
  });
  const pintar = () => {
    turno = 0;
    const arbol = ChatDeOtraCuenta({ chatId: CHAT, activa: "yo" });
    const efectos = porCorrer;
    porCorrer = [];
    for (const efecto of efectos) efecto();
    return arbol;
  };
  pintar();
  await new Promise((listo) => setImmediate(listo));
  return { arbol: pintar(), irA: irA.llamadas.map(([ruta]) => ruta) };
}

test("si ninguna cuenta del telefono tiene ese chat, tambien se abre la lista", async () => {
  const v = await buscarEnElTelefono("nadie");
  assert.deepEqual(v.irA, [A_LA_LISTA]);
  assert.equal((v.arbol.type as { name: string }).name, "Vacio(default)", "mientras, el esqueleto de siempre");
});

test("si no se pudo buscar en las demas cuentas, se ofrece reintentar y no se va a la lista", async () => {
  const v = await buscarEnElTelefono("error");
  assert.deepEqual([v.irA, v.arbol.type], [[], "section"]);
});
