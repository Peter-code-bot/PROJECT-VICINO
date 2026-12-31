/**
 * La lista de /chat con las tres redes encendidas, pintada con sus filas de verdad.
 * Lo que trae el servidor se prueba en lib/chat/redes-en-la-lista.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHATS_POR_PAGINA, rutaDeChats } from "../../../lib/chat/lista-core";
import { cargarReal } from "../../../lib/pruebas/cargar-real";
import type { RedChatItem } from "../../../lib/chat-list-data";

const hace = (horas: number) => new Date(Date.now() - horas * 3_600_000).toISOString();
const deRed = (id: string, plataforma: string, horas: number, cambios: Partial<RedChatItem> = {}): RedChatItem => ({
  id, plataforma, nombre_perfil: "Ana", usuario_perfil: null, perfil_consultado_at: hace(1),
  ultimo_mensaje_texto: "Hola", ultimo_mensaje_at: hace(horas), no_leidos: 0, ...cambios,
});
const DATOS = {
  userId: "yo",
  visibleChats: [
    {
      id: "v1", updated_at: hace(2), no_leidos_comprador: 0, no_leidos_vendedor: 0,
      comprador: { id: "yo", nombre: "Yo", foto: null }, vendedor: { id: "otro", nombre: "Otro", foto: null }, producto: null,
    },
  ],
  whatsapp: {
    conversaciones: [{ id: "w1", wa_id: "5212220000001", nombre_perfil: "Juan", ultimo_mensaje_texto: "Hola", ultimo_mensaje_at: hace(4), no_leidos: 0 }],
    error: false,
  },
  redes: { conversaciones: [deRed("i1", "instagram", 1), deRed("m1", "messenger", 3)], error: false },
};

const FICHAS = new Map([["ana", { etiquetas: ["Mayoreo"], recordarEl: null, recordarQue: "" }]]);

async function pintar(cambios: Partial<Record<"redes" | "whatsapp" | "visibleChats", object | null>> = {}, { cuentas = [] as string[] } = {}) {
  const enVivo: unknown[] = [];
  const pideFichas: boolean[] = [];
  const lee: string[] = [];
  const bandejas: Array<{ chatsDeActiva: Array<{ id: string; etiquetas?: string[] }> }> = [];
  const { ChatList } = await cargarReal<{ ChatList: (props: object) => ReturnType<typeof createElement> }>("app/(marketplace)/chat/chat-list.tsx", {
    stubs: {
      "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams(), usePathname: () => "/chat" },
      "@/components/layout/session-data-provider": {
        SessionScroll: () => null,
        DataRetry: () => null,
        useSessionData: (clave: string) => (lee.push(clave), { data: { ...DATOS, ...cambios }, userId: "yo", updatedAt: 1 }),
      },
      "@/lib/cuentas/use-cuentas": {
        useCuentas: () => cuentas.map((userId) => ({ userId, nombre: userId, email: null, username: null, foto: null, accessToken: "t", refreshToken: "r", ultimoUso: 1 })),
      },
      "@/lib/chat/bandeja-unificada": { bandejaUnificadaActiva: () => cuentas.length > 0 },
      "@/components/chat/bandeja-unificada": {
        AvisoDeCuenta: () => null,
        BandejaUnificada: (props: (typeof bandejas)[number]) => (bandejas.push(props), null),
        useVencidas: () => ({ vencidas: [], avisar: () => {} }),
      },
      "@/hooks/use-fichas-de-clientes": { useFichasDeClientes: (_quien: string, vende: boolean) => (pideFichas.push(vende), vende ? FICHAS : new Map()) },
      "./actions": {},
      "@/app/(marketplace)/chat/actions": {},
      "./whatsapp/whatsapp-en-vivo": { WhatsAppEnVivo: (props: object) => (enVivo.push(props), null) },
    },
  });
  const html = renderToStaticMarkup(createElement(ChatList, {}));
  return { html, enVivo, pideFichas, lee, bandejas, hilos: [...html.matchAll(/href="(\/chat\/[^"]+)"/g)].map((enlace) => enlace[1]) };
}

test("las de cada red salen entre los chats, la mas reciente arriba, y cada una abre su hilo", async () => {
  const { hilos, enVivo } = await pintar();
  assert.deepEqual(hilos, ["/chat/redes/i1", "/chat/v1", "/chat/redes/m1", "/chat/whatsapp/w1"]);
  assert.deepEqual(enVivo, [{ negocioId: "yo" }, { negocioId: "yo", tabla: "conversaciones_meta", faltanNombres: false }]);
});

test("si falta el nombre de alguien, quien escucha los cambios lo sabe", async () => {
  const { enVivo } = await pintar({ redes: { conversaciones: [deRed("i1", "instagram", 1), deRed("i2", "instagram", 5, { perfil_consultado_at: null })], error: false } });
  assert.equal((enVivo[1] as { faltanNombres?: boolean }).faltanNombres, true);
});

test("si no se pudieron leer se dice, y lo demas sigue", async () => {
  const { html, hilos } = await pintar({ redes: { conversaciones: [], error: true } });
  assert.match(html, /No se pudieron cargar tus conversaciones de Instagram y Messenger/);
  assert.deepEqual(hilos, ["/chat/v1", "/chat/whatsapp/w1"]);
});

test("la red que se cayo la dice arriba, con lo que ya trae: la lista se lee una sola vez", async () => {
  const con = (de: { conversaciones: object[] }, porReconectar?: string[]) => ({ conversaciones: de.conversaciones, error: false, porReconectar });
  const { html, lee, hilos } = await pintar({ redes: con(DATOS.redes, ["instagram"]), whatsapp: con(DATOS.whatsapp, ["whatsapp"]) });
  const [arriba = "", abajo = ""] = html.split("<h1");
  assert.ok(arriba.includes("Tu Instagram y tu WhatsApp dejaron de funcionar en VICINO."), arriba);
  assert.ok(arriba.includes('href="/vender/redes"') && !abajo.includes("/vender/redes"));
  assert.deepEqual(lee, [rutaDeChats(CHATS_POR_PAGINA)]);
  assert.equal(hilos.length, 4, "lo demas sigue");
  // Ninguna se cayo, no hay ninguna conectada, o la copia en memoria es de antes y no lo dice.
  for (const redes of [con(DATOS.redes, []), null, con(DATOS.redes)]) assert.doesNotMatch((await pintar({ redes })).html, /vender\/redes/);
});

test("sin una cuenta conectada no se escucha nada de esas redes", async () => {
  assert.deepEqual((await pintar({ redes: null })).enVivo, [{ negocioId: "yo" }]);
});

/** Pone el interruptor de las etiquetas mientras dura la prueba. */
function conEtiquetas(valor: string | undefined, contexto: { after(hacer: () => void): void }) {
  const BANDERA = "NEXT_PUBLIC_VICINO_FICHAS_DE_CLIENTE";
  const antes = process.env[BANDERA];
  const poner = (v: string | undefined) => { if (v === undefined) delete process.env[BANDERA]; else process.env[BANDERA] = v; };
  poner(valor);
  contexto.after(() => poner(antes));
}

const VENDO = [{ ...DATOS.visibleChats[0], comprador: { id: "ana", nombre: "Ana", foto: null }, vendedor: { id: "yo", nombre: "Yo", foto: null } }];
for (const [valor, encendidas] of [["1", true], [undefined, false]] as const) {
  test(`las etiquetas de los clientes, ${encendidas ? "encendidas: quien vende las ve y filtra por ellas" : "apagadas: ni se piden ni se ven"}`, async (contexto) => {
    conEtiquetas(valor, contexto);
    const { html, pideFichas } = await pintar({ visibleChats: VENDO });
    assert.deepEqual([...new Set(pideFichas)], [encendidas]);
    assert.equal(html.includes("Filtrar por etiqueta"), encendidas);
    assert.equal(html.includes("Mayoreo"), encendidas);
  });
}

test("con varias cuentas en el teléfono, la bandeja recibe los chats de la activa con sus etiquetas", async (contexto) => {
  conEtiquetas("1", contexto);
  const { bandejas } = await pintar({ visibleChats: [...VENDO, DATOS.visibleChats[0]!] }, { cuentas: ["yo", "otra-cuenta"] });
  assert.deepEqual(bandejas.at(-1)!.chatsDeActiva.map(({ etiquetas }) => etiquetas), [["Mayoreo"], undefined]);
});
