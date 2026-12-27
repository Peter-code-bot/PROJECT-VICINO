/**
 * El proxy no pasa por /api. Lo que deja anotado en cada petición lo anotan también la ruta de lo que la app pide sola y las
 * del chat: que la sesión se cerró en otro teléfono, para que la pantalla de entrar lo explique, y el día en que alguien entró.
 *
 * El contador, el cliente de Supabase y las cookies son los de verdad: es Supabase quien borra la sesión, al preguntar por ella.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { diaEnCdmx, valorVisto } from "../actividad/marcar-visto";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

const SITIO = "https://sintetico.invalid";
const ANA = { id: "00000000-0000-4000-8000-000000000001", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const SESION = `sb-supabase-falso-auth-token=base64-${Buffer.from(JSON.stringify({
  access_token: "acceso", refresh_token: "refresco", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: ANA,
})).toString("base64url")}`;
const CERRADA = () => Response.json({ code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }, { status: 403 });
const ABIERTA = () => Response.json(ANA);
const CAIDO = () => Response.json({ msg: "sin conexion" }, { status: 503 });

const COMUNIDADES = "@/app/(marketplace)/comunidades";
const LAS_DEMAS = [
  "@/app/(marketplace)/actions", "@/app/(marketplace)/chat/actions", `${COMUNIDADES}/actions`, `${COMUNIDADES}/acciones-buscar`,
  `${COMUNIDADES}/acciones-eventos`, `${COMUNIDADES}/acciones-miembros`, `${COMUNIDADES}/acciones-muro`, "@/app/actions/enlaces-negocio", "@/lib/atribucion/actions",
];

/** Una petición a /api: el archivo que la atiende, y lo que no se carga de verdad porque ahí no hace falta. */
interface Pedido { archivo: string; metodo: string; cuerpo: unknown; sinCargar: string[] }
const CONTADOR: Pedido = { archivo: "app/api/segundo-plano/[accion]/route.ts", metodo: "POST", cuerpo: [], sinCargar: LAS_DEMAS };

/** El contador de avisos, u otra, pedido con esas cookies: lo que contesta, las que deja y cuántas veces se marca el día. */
async function pedir(cookie: string, auth: () => Response, { archivo, metodo, cuerpo, sinCargar } = CONTADOR) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-de-prueba";
  const peticion = new NextRequest(`${SITIO}/api/x`, { method: metodo, headers: { origin: SITIO, cookie }, body: JSON.stringify(cuerpo) });
  // Como las da Next en una ruta: las que trae la petición y, encima, las que se van poniendo.
  const salida = new NextResponse();
  for (const { name, value } of peticion.cookies.getAll()) salida.cookies.set(name, value);
  const alTerminar: Array<() => Promise<void>> = [];
  const aLaBase: string[] = [];
  const ruta = await cargarReal<Record<string, (peticion: NextRequest, contexto: object) => Promise<Response>>>(archivo, {
    stubs: {
      ...Object.fromEntries(sinCargar.map((modulo) => [modulo, {}])),
      "@/lib/rate-limit": {},
      "@/lib/revalidate-session": {},
      "@sentry/nextjs": sentryEspia(),
      "next/headers": { cookies: async () => salida.cookies },
      "next/server": { after: (hacer: () => Promise<void>) => { alTerminar.push(hacer); } },
    },
    globales: {
      fetch: async (url: RequestInfo | URL) => {
        const { pathname } = new URL(String(url));
        if (pathname === "/auth/v1/user") return auth();
        aLaBase.push(pathname.replace("/rest/v1/", ""));
        return Response.json(null, { headers: { "content-range": "*/3" } });
      },
    },
  });
  const respuesta = await ruta[metodo]!(peticion, { params: Promise.resolve({ accion: "getTotalUnreadNotifications" }) });
  const { count, userId } = await respuesta.json() as { count: number; userId: string | null };
  assert.ok(!aLaBase.includes("rpc/marcar_visto"), "contestar no espera a que se marque el día");
  for (const hacer of alTerminar) await hacer();
  const de = (nombre: string) => salida.cookies.get(nombre)?.value;
  return {
    count, userId,
    cierre: de("vicino_cierre"),
    visto: de("vicino_visto"),
    sesion: de("sb-supabase-falso-auth-token"),
    puestas: salida.headers.getSetCookie(),
    marcas: aLaBase.filter((cual) => cual === "rpc/marcar_visto").length,
  };
}

test("la sesión se cerró en otro teléfono y se entera un contador: queda dicho para la pantalla de entrar", async () => {
  const { userId, sesion, puestas, marcas } = await pedir(SESION, CERRADA);
  assert.deepEqual([userId, sesion, marcas], [null, "", 0]);
  assert.match(puestas.find((una) => una.startsWith("vicino_cierre=")) ?? "", /^vicino_cierre=fuera; Path=\/;.* Max-Age=600;.* Secure; SameSite=lax$/);
});

const ID = "00000000-0000-4000-8000-000000000009";
const DEL_CHAT = [
  ["read", "POST", { chatId: ID }],
  ["operaciones", "POST", { chatId: ID }],
  ["operaciones", "PUT", { productId: ID, chatId: ID, expectedRevision: 0, idempotencyKey: ID, precioAcordado: 90, cantidad: 1 }],
  ["operaciones", "PATCH", { accion: "confirm", venta: ID }],
  ["producto", "POST", { chatId: ID }],
  ["producto", "PATCH", { chatId: ID, productId: ID, expectedRevision: 0 }],
] as const;

test("y si se entera el chat, al leerlo o al cambiar su producto o sus ventas, también", async () => {
  for (const [ruta, metodo, cuerpo] of DEL_CHAT) {
    const { sesion, cierre } = await pedir(SESION, CERRADA, {
      archivo: `app/api/chat/${ruta}/route.ts`, metodo, cuerpo, sinCargar: ["next/navigation", "@/lib/supabase/admin", "@/lib/wallet/sincronizar"],
    });
    assert.deepEqual([sesion, cierre], ["", "fuera"], `${metodo} ${ruta}`);
  }
});

test("a quien salió aquí, a quien no tenía cuenta, con la sesión abierta o si Auth no contesta, no se le dice que se cerró", async () => {
  for (const [cookie, auth, queda] of [
    [`${SESION}; vicino_cierre=aqui`, CERRADA, "aqui"],
    ["", CERRADA, undefined],
    ["sb-supabase-falso-auth-token-code-verifier=abc", CERRADA, undefined],
    [SESION, ABIERTA, undefined],
    [SESION, CAIDO, undefined],
  ] as const) {
    assert.equal((await pedir(cookie, auth)).cierre, queda, `${cookie.slice(-40)} ${auth.name}`);
  }
});

test("quien vuelve a la app y solo mira cuenta ese día: una vez, y después de contestarle", async () => {
  const hoy = valorVisto(ANA.id, diaEnCdmx(new Date()));
  const primera = await pedir(SESION, ABIERTA);
  assert.deepEqual([primera.count, primera.userId, primera.visto, primera.marcas], [3, ANA.id, hoy, 1]);
  assert.match(primera.puestas.find((una) => una.startsWith("vicino_visto=")) ?? "", /; Path=\/;.* Max-Age=129600;.* Secure; HttpOnly; SameSite=lax$/);
  assert.equal((await pedir(`${SESION}; vicino_visto=${hoy}`, ABIERTA)).marcas, 0);
  const deOtra = await pedir(`${SESION}; vicino_visto=${hoy.replace(ANA.id, "otra-cuenta")}`, ABIERTA);
  assert.deepEqual([deOtra.visto, deOtra.marcas], [hoy, 1]);
});

test("sin cuenta, o si Auth no contesta, no se marca ningún día", async () => {
  for (const [cookie, auth] of [["", CERRADA], [SESION, CAIDO]] as const) {
    const { visto, marcas } = await pedir(cookie, auth);
    assert.deepEqual([visto, marcas], [undefined, 0]);
  }
});
