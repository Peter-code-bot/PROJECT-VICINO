/**
 * Bloquear y desbloquear desde el teléfono. La red se corta o no contesta: ahí no se
 * sabe si se hizo, así que el aviso no puede decir que falló, y quien llama tiene que
 * recuperar su botón.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Peticion, type RespuestaFalsa } from "../pruebas/supabase-falso";

type Ganchos = typeof import("./use-block-user");

const YO = "10000000-0000-4000-8000-000000000001";
const ANA = "10000000-0000-4000-8000-000000000002";
const NO_CONTESTA = () => new Promise<never>(() => {});
const SE_CORTA = async () => { throw new TypeError("Failed to fetch"); };
const rechaza = (code: string) => async () => ({ status: 409, body: { code, message: "rechazada" } });

interface Caso {
  /** Los bloqueos que hay guardados cuando se quita uno. */
  bloqueos?: Array<{ blocked_id: string }>;
  alPedir?: (peticion: Peticion) => Promise<RespuestaFalsa | undefined>;
  getUser?: () => Promise<unknown>;
}

async function abrir({ alPedir, getUser, bloqueos = [{ blocked_id: ANA }] }: Caso = {}) {
  const avisos: string[] = [];
  const avisa = (tipo: string) => (texto: string) => { avisos.push(`${tipo}: ${texto}`); };
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: YO }, alPedir, tablas: { user_blocks: bloqueos } });
  const modulo = await cargarReal<Ganchos>("lib/moderation/use-block-user.ts", {
    stubs: {
      react: { useCallback: (accion: unknown) => accion },
      sonner: { toast: { success: avisa("bien"), info: avisa("dato"), error: avisa("mal") } },
      "@/lib/supabase/client": { createClient: () => (getUser ? { ...cliente, auth: { getUser } } : cliente) },
      "@/lib/session-events": { invalidateSessionData: () => { avisos.push("se vuelve a pedir lo guardado"); } },
    },
  });
  return { bloquear: modulo.useBlockUser(), desbloquear: modulo.useUnblockUser(), avisos, peticiones };
}

/** Deja correr lo que esté en marcha sin mover el reloj de la prueba. */
const asentar = async () => { for (let n = 0; n < 5; n++) await new Promise((listo) => setImmediate(listo)); };
const filtros = ({ url }: Peticion) => Object.fromEntries(new URL(url).searchParams);

test("bloquear guarda quién bloquea y a quién, y vuelve a pedir lo que se ve", async () => {
  const { bloquear, peticiones, avisos } = await abrir();
  assert.equal(await bloquear(ANA), true);
  assert.deepEqual(peticiones.map(({ metodo, recurso, cuerpo }) => ({ metodo, recurso, cuerpo })), [
    { metodo: "POST", recurso: "user_blocks", cuerpo: { blocker_id: YO, blocked_id: ANA } },
  ]);
  assert.deepEqual(avisos, ["se vuelve a pedir lo guardado", "bien: Usuario bloqueado. Ya no verás su contenido."]);
});

test("bloquear a quien ya estaba bloqueado no es un error", async () => {
  const { bloquear, avisos } = await abrir({ alPedir: rechaza("23505") });
  assert.equal(await bloquear(ANA), true);
  assert.deepEqual(avisos, ["se vuelve a pedir lo guardado", "dato: Ya tenías bloqueado a este usuario."]);
});

test("nadie se bloquea a sí mismo", async () => {
  const { bloquear, peticiones } = await abrir();
  assert.equal(await bloquear(YO), false);
  assert.deepEqual(peticiones, []);
});

test("desbloquear quita solo ese bloqueo, el de quien tiene la sesión", async () => {
  const { desbloquear, peticiones, avisos } = await abrir();
  assert.equal(await desbloquear(ANA), true);
  assert.equal(peticiones.length, 1);
  assert.equal(peticiones[0]?.metodo, "DELETE");
  assert.equal(peticiones[0]?.recurso, "user_blocks");
  assert.deepEqual(filtros(peticiones[0]!), { blocker_id: `eq.${YO}`, blocked_id: `eq.${ANA}` });
  assert.deepEqual(avisos, ["se vuelve a pedir lo guardado", "bien: Persona desbloqueada."]);
});

test("si ya no estaba bloqueada, lo dice en vez de darlo por recién hecho", async () => {
  const { desbloquear, avisos } = await abrir({ bloqueos: [] });
  assert.equal(await desbloquear(ANA), true);
  assert.deepEqual(avisos, ["se vuelve a pedir lo guardado", "dato: Esta persona ya no estaba bloqueada."]);
});

test("si la base dice que no, el aviso lo dice y no se da por hecho", async () => {
  const { bloquear, desbloquear, avisos } = await abrir({ alPedir: rechaza("42501") });
  assert.equal(await bloquear(ANA), false);
  assert.equal(await desbloquear(ANA), false);
  assert.deepEqual(avisos, [
    "mal: No pudimos bloquear al usuario. Intenta de nuevo.",
    "mal: No pudimos desbloquear a esta persona. Intenta de nuevo.",
  ]);
});

const NO_SE_SABE = [
  "mal: No sabemos si se bloqueó. Revisa tu conexión y vuelve a intentarlo.",
  "mal: No sabemos si se desbloqueó. Revisa tu conexión y vuelve a intentarlo.",
];

test("con la red cortada no dice que falló: no se sabe", async () => {
  const { bloquear, desbloquear, avisos } = await abrir({ alPedir: SE_CORTA });
  assert.equal(await bloquear(ANA), false);
  assert.equal(await desbloquear(ANA), false);
  assert.deepEqual(avisos, NO_SE_SABE);
});

/** Intenta las dos cosas: ninguna se puede, y a los 10 segundos quien llama ya recuperó su botón. */
async function intentarLasDos(t: TestContext, caso: Caso) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { bloquear, desbloquear, ...resto } = await abrir(caso);
  for (const accion of [bloquear, desbloquear]) {
    const intento = accion(ANA);
    await asentar();
    t.mock.timers.tick(10_000);
    assert.equal(await intento, false);
  }
  return resto;
}

test("si nadie contesta, a los 10 segundos quien llama recupera su botón", { timeout: 10_000 }, async (t) => {
  assert.deepEqual((await intentarLasDos(t, { alPedir: NO_CONTESTA })).avisos, NO_SE_SABE);
});

for (const [caso, getUser] of [
  ["contesta sin usuario", async () => ({ data: { user: null }, error: { name: "AuthRetryableFetchError", status: 0 } })],
  ["se corta", SE_CORTA],
  ["nadie contesta", NO_CONTESTA],
] as const) {
  test(`si al comprobar la sesión ${caso}, no manda nada ni le pide entrar a quien ya entró`, { timeout: 10_000 }, async (t) => {
    const { avisos, peticiones } = await intentarLasDos(t, { getUser });
    assert.deepEqual(peticiones, []);
    const aviso = "mal: No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar.";
    assert.deepEqual(avisos, [aviso, aviso]);
  });
}
