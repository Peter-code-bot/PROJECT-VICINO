/**
 * Lo que enseña una lista va después de lo que la persona acaba de hacer, aunque cada cosa se pida por su lado: primero, el
 * que lleva la cuenta; luego, cada cambio que tiene que apuntarse y cada lista que tiene que esperarlo.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../pruebas/cargar-real";
import { ACCIONES_MIEMBROS, COMUNIDAD, cortada, pantalla, reposo } from "../pruebas/pantalla-de-comunidad";
import { conEfectos, pintorDeCliente } from "../pruebas/pintar-cliente";

type AlDia = typeof import("./al-dia");
type Accion = () => Promise<unknown>;
type Stubs = Record<string, object>;

const MODULO = "@/lib/comunidades/al-dia";
const ACCIONES_MURO = "@/app/(marketplace)/comunidades/acciones-muro";
const abrir = (globales: Record<string, unknown> = {}) => cargarReal<AlDia>("lib/comunidades/al-dia.ts", { globales });

/** Una petición que contesta cuando lo dice la prueba. */
function porContestar() {
  let contestar!: (valor?: unknown) => void;
  let cortar!: (motivo?: unknown) => void;
  const promesa = new Promise<unknown>((si, no) => { contestar = si; cortar = no; });
  return { promesa, contestar, cortar };
}

test("sin nada en camino, la lista se pide en ese momento y una sola vez", async () => {
  const { alDia } = await abrir();
  let pedidas = 0;
  const lista = alDia(async () => ++pedidas);
  assert.equal(pedidas, 1);
  assert.equal(await lista, 1);
  assert.equal(pedidas, 1);
});

for (const como of ["contestar", "cortar"] as const) {
  test(`con cambios en camino, la lista se pide cuando terminan todos: el último, al ${como}`, async () => {
    const { alDia, cambiando } = await abrir();
    const [uno, otro] = [porContestar(), porContestar()];
    void cambiando(uno.promesa);
    cambiando(otro.promesa).catch(() => {});
    let pedidas = 0;
    void alDia(async () => ++pedidas);
    uno.contestar();
    await reposo();
    assert.equal(pedidas, 0);
    otro[como]();
    await reposo();
    assert.equal(pedidas, 1);
  });

  // El que se corta pudo hacerse: lo que no llegó fue la respuesta.
  test(`si un cambio termina mientras viene la lista, se pide otra vez y vale la última: al ${como}`, async () => {
    const { alDia, cambiando } = await abrir();
    const listas = [porContestar(), porContestar()];
    let pedidas = 0;
    const lista = alDia(() => listas[pedidas++]!.promesa);
    const cambio = porContestar();
    cambiando(cambio.promesa).catch(() => {});
    cambio[como]();
    await reposo();
    listas[0]!.contestar("lo de antes");
    await reposo();
    assert.equal(pedidas, 2);
    listas[1]!.contestar("lo de ahora");
    assert.equal(await lista, "lo de ahora");
  });
}

test("un cambio que no contesta no deja a la lista esperando para siempre", async () => {
  const relojes: Array<{ suena: () => void; ms: number }> = [];
  const { alDia, cambiando } = await abrir({
    setTimeout: (suena: () => void, ms: number) => relojes.push({ suena, ms }),
    clearTimeout: () => {},
  });
  void cambiando(new Promise(() => {}));
  let pedidas = 0;
  const lista = alDia(async () => ++pedidas);
  await reposo();
  assert.equal(pedidas, 0);
  assert.deepEqual(relojes.map(({ ms }) => ms), [15_000]);
  relojes[0]!.suena();
  assert.equal(await lista, 1);
});

test("lo que conteste el cambio, y que la lista no llegue, se sabe igual que siempre", async () => {
  const { alDia, cambiando } = await abrir();
  assert.equal(await cambiando(Promise.resolve("hecho")), "hecho");
  await assert.rejects(cambiando(cortada()), /Failed to fetch/);
  await assert.rejects(alDia(cortada), /Failed to fetch/);
});

const FUERA = { soy_miembro: false, mi_rol: null, solicitud_pendiente: false, miembros_count: 3 };
const POST = { id: "p1", community_id: COMUNIDAD, author_id: "ana", author_nombre: "Ana", cuerpo: "Tequio", imagenes: [], created_at: "2026-12-22T08:00:00Z" };
const publicacion = (post: object, acciones: Record<string, Accion>, stubs: Stubs) =>
  pantalla("post-card.tsx", "PostCard", { post: { ...POST, ...post }, currentUserId: "yo" }, acciones, {
    stubs: { "@/lib/comunidades/media": { leerImagenes: () => [] }, ...stubs },
  });
const relacion = (acciones: Record<string, Accion>, stubs: Stubs, estado: object, esPrivada = false) =>
  pantalla("join-button.tsx", "JoinButton", { communityId: COMUNIDAD, nombre: "Vecinos", esPrivada, estado: { ...FUERA, ...estado } }, acciones, { stubs });
const inicio = (props: object, acciones: Record<string, Accion>, stubs: Stubs) =>
  pantalla("comunidades-feed.tsx", "ComunidadesFeed", {
    user: { id: "yo", nombre: "Yo", foto: null }, userLat: 19, userLng: -98, initialTab: "mias", muro: { posts: [], cursor: null }, mias: [],
    misSolicitudes: [], cercanas: null, cuota: { puede_fundar: true, siguiente_en: null, motivo: null }, ...props,
  }, acciones, { primerEfecto: true, stubs: { "@/hooks/useGeolocation": { useGeolocation: () => ({ state: { status: "idle" }, request() {} }) }, ...stubs } });
const miembros = async (cambiadas: Record<string, Accion>, stubs: Stubs) => {
  const acciones = {
    cargarVetados: async () => ({ data: { items: [{ user_id: "beto", nombre: "Beto", foto: "", vetado_at: "2026-12-20T08:00:00Z" }], cursor: null } }),
    ...cambiadas,
  };
  const seccion = await pantalla("admin/miembros-seccion.tsx", "MiembrosSeccion", {
    communityId: COMUNIDAD, miRol: "owner", miUserId: "yo",
    padron: {
      miembros: [{ user_id: "ana", nombre: "Ana", foto: "", role: "member", joined_at: "2026-12-01T08:00:00Z" }],
      hayMas: false, cargandoMas: false, cargarMas: async () => {}, quitar() {},
    },
  }, {}, { primerEfecto: true, stubs: { [ACCIONES_MIEMBROS]: acciones, ...stubs } });
  await reposo();
  return seccion;
};

/** Lo que cambia algo que se ve en una de las listas de abajo. */
const CAMBIOS: Record<string, (accion: Accion, stubs: Stubs) => Promise<void>> = {
  "entrar a una comunidad": async (alternarMembresia, stubs) => {
    (await relacion({ alternarMembresia }, stubs, {})).uno("variant", "primary").onClick?.();
  },
  "pedir entrar a una privada": async (solicitarUnion, stubs) => {
    (await relacion({ solicitarUnion }, stubs, {}, true)).uno("children", "Enviar solicitud").onClick?.();
  },
  "cancelar esa petición desde la tarjeta": async (cancelarSolicitudPropia, stubs) => {
    (await relacion({ cancelarSolicitudPropia }, stubs, { solicitud_pendiente: true }, true)).uno("aria-label", "Cancelar solicitud").onClick?.();
  },
  "cancelarla desde «Mis comunidades»": async (cancelarSolicitud, stubs) => {
    const misSolicitudes = [{ id: "s1", community_id: COMUNIDAD, community_nombre: "Vecinos", status: "pendiente", created_at: "2026-12-22T08:00:00Z" }];
    (await inicio({ misSolicitudes }, { cancelarSolicitud }, stubs)).uno("children", "Cancelar").onClick?.();
  },
  "guardar una publicación": async (establecerPublicacionGuardada, stubs) => {
    const Menu = () => null;
    const tarjeta = await publicacion({}, {}, {
      [ACCIONES_MURO]: { establecerPublicacionGuardada },
      "@/components/shared/publication-options-sheet": { PublicationOptionsSheet: Menu },
      ...stubs,
    });
    const { options } = buscarElementos(tarjeta.arbol(), Menu)[0]?.props as { options: Array<{ label: string; onSelect?: () => void }> };
    options.find(({ label }) => label === "Guardar publicación")?.onSelect?.();
  },
  "dar «me gusta» a una publicación guardada": async (alternarLike, stubs) => {
    (await publicacion({ guardada: true }, { alternarLike }, stubs)).uno("aria-label", "Me gusta").onClick?.();
  },
  "sacar a alguien": async (expulsarMiembro, stubs) => {
    const seccion = await miembros({ expulsarMiembro }, stubs);
    await seccion.tocar("Sacar a Ana");
    seccion.uno("children", "Sacar").onClick?.();
  },
  "quitar un veto": async (quitarVeto, stubs) => {
    (await miembros({ quitarVeto }, stubs)).uno("aria-label", "Quitar veto a Beto").onClick?.();
  },
};

for (const [cual, hacer] of Object.entries(CAMBIOS)) {
  test(`${cual}: la lista que se pida mientras tanto espera a que conteste`, async () => {
    const comun = await abrir();
    const cambio = porContestar();
    await hacer(() => cambio.promesa, { [MODULO]: comun });
    let pedidas = 0;
    void comun.alDia(async () => ++pedidas);
    await reposo();
    assert.equal(pedidas, 0);
    cambio.contestar({ error: "No se pudo." });
    await reposo();
    assert.equal(pedidas, 1);
  });
}

test("dar «me gusta» a una que no está guardada no deja esperando a ninguna lista", async () => {
  const comun = await abrir();
  let dados = 0;
  const alternarLike = () => { dados += 1; return new Promise(() => {}); };
  (await publicacion({ guardada: false }, { alternarLike }, { [MODULO]: comun })).uno("aria-label", "Me gusta").onClick?.();
  let pedidas = 0;
  void comun.alDia(async () => ++pedidas);
  assert.deepEqual([dados, pedidas], [1, 1]);
});

/** Las que enseñan algo que uno de esos cambios toca. */
const LISTAS: Record<string, (pedir: Accion, stubs: Stubs) => Promise<unknown>> = {
  "las comunidades de cerca": (cargarDescubrir, stubs) => inicio({ initialTab: "descubrir" }, { cargarDescubrir }, stubs),
  "la búsqueda de comunidades": async (pedir, stubs) => {
    const pintor = pintorDeCliente();
    const { react, correr } = conEfectos(pintor.react);
    const { useBuscarComunidades } = await cargarReal<typeof import("../../components/comunidades/use-buscar-comunidades")>(
      "components/comunidades/use-buscar-comunidades.ts",
      // La pausa al escribir se da por pasada.
      { globales: { setTimeout: (suena: () => void) => suena(), clearTimeout: () => {} }, stubs: { react, "@/lib/net/segundo-plano": { enSegundoPlano: () => pedir }, ...stubs } },
    );
    pintor.montar(() => useBuscarComunidades("vecinos", null, null), {}).arbol();
    correr();
  },
  "las publicaciones guardadas": (cargarPublicacionesGuardadas, stubs) =>
    pantalla("publicaciones-guardadas.tsx", "PublicacionesGuardadas", { userId: "yo" }, { cargarPublicacionesGuardadas }, { primerEfecto: true, stubs }),
  "las personas vetadas": (cargarVetados, stubs) => miembros({ cargarVetados }, stubs),
};

for (const [cual, pintar] of Object.entries(LISTAS)) {
  test(`${cual}: con un cambio en camino, se piden cuando contesta`, async () => {
    const comun = await abrir();
    const cambio = porContestar();
    void comun.cambiando(cambio.promesa);
    let pedidas = 0;
    await pintar(async () => { pedidas += 1; return { error: "No se pudo." }; }, { [MODULO]: comun });
    await reposo();
    assert.equal(pedidas, 0);
    cambio.contestar();
    await reposo();
    assert.equal(pedidas, 1);
  });
}
