/** La pagina /chat/redes/[id]. Vive aqui y no en [id]/: `node --test` se salta esa carpeta. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

type Pagina = typeof import("./[id]/page");

const CONV = "11111111-1111-4111-8111-111111111111";
const ACTUALIZADA = "2026-12-21T18:00:00.123456+00:00";
const CONVERSACION = {
  id: CONV, canal_id: "c1", plataforma: "instagram", nombre_perfil: "Clara", usuario_perfil: "clara.pan",
  ultimo_mensaje_at: ACTUALIZADA, ultimo_entrante_at: ACTUALIZADA, no_leidos: 0, updated_at: ACTUALIZADA,
};
const mensaje = (n: number) => ({ id: `m${n}`, marca_tiempo: new Date(Date.UTC(2026, 11, 21) - n * 60_000).toISOString() });

interface Opciones {
  apagada?: boolean;
  sinSesion?: boolean;
  conversacion?: Partial<Record<keyof typeof CONVERSACION | "borrada_hasta", unknown>> | null;
  canal?: { estado: string; conexion?: string } | null;
  filas?: number;
  sinMensajes?: boolean;
  /** Lo que contesta la lectura de la conversacion si falla. */
  errorConversacion?: { code: string; message: string };
  antes?: string;
  id?: string;
}

async function abrir({ apagada, sinSesion, conversacion = {}, canal = { estado: "activo" }, filas = 3, sinMensajes, errorConversacion, antes, id = CONV }: Opciones = {}) {
  if (apagada) delete process.env.NEXT_PUBLIC_VICINO_BANDEJA_META;
  else process.env.NEXT_PUBLIC_VICINO_BANDEJA_META = "1";
  const pasos: string[] = [];
  const respuestas: Record<string, { data: unknown; error: unknown }> = {
    conversaciones_meta: errorConversacion ? { data: null, error: errorConversacion } : { data: conversacion && { ...CONVERSACION, ...conversacion }, error: null },
    canales_meta: { data: canal, error: null },
    mensajes_meta: sinMensajes ? { data: null, error: { code: "57P01" } } : { data: Array.from({ length: filas }, (_, n) => mensaje(n)), error: null },
  };
  const from = (tabla: string) => {
    const cadena: object = new Proxy({}, {
      get: (_, paso) =>
        paso === "then"
          ? (listo: (r: unknown) => void) => listo(respuestas[tabla])
          : (...args: unknown[]) => (pasos.push([tabla, String(paso), ...args].join(" ")), cadena),
    });
    return cadena;
  };
  const pagina = await cargarReal<Pagina>("app/(marketplace)/chat/redes/[id]/page.tsx", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({ auth: { getUser: async () => ({ data: { user: sinSesion ? null : { id: "yo" } } }) }, from }),
      },
      "next/navigation": {
        notFound: () => {
          throw new Error("404");
        },
        redirect: (a: string) => {
          throw new Error(`a ${a}`);
        },
      },
    },
    aislarEntrada: { reales: ["zod", "@supabase/supabase-js", "@/lib/redes/bandera", "@/lib/redes/presentacion", "../../estado-del-canal"] },
  });
  const elemento = await pagina.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ antes }) });
  return { llave: elemento.key, props: elemento.props, pasos };
}

test("apagada, con un id raro o de otro negocio, la pagina no existe; sin sesion se pide entrar", async () => {
  await assert.rejects(abrir({ apagada: true }), /404/);
  await assert.rejects(abrir({ id: "123" }), /404/);
  await assert.rejects(abrir({ conversacion: null }), /404/);
  await assert.rejects(abrir({ sinSesion: true }), new RegExp(`a /login\\?next=/chat/redes/${CONV}`));
});

test("si la conversacion no se pudo leer no se dice que no existe", async () => {
  await assert.rejects(abrir({ errorConversacion: { code: "57014", message: "corte" } }), { code: "57014" });
});

test("la que su tienda borro no se abre: se vuelve a la lista, hasta que le escriban otra vez", async () => {
  const vacia = { nombre_perfil: null, usuario_perfil: null, ultimo_mensaje_at: null };
  await assert.rejects(abrir({ conversacion: vacia, filas: 0 }), /^Error: a \/chat$/);
  assert.equal((await abrir({ conversacion: { ...vacia, ultimo_mensaje_at: ACTUALIZADA } })).props.nombre, "Cliente de Instagram");
});

test("borrar se ofrece solo si la base ya lo sabe hacer: con la de antes, la conversacion se abre igual y sin ese boton", async () => {
  assert.equal((await abrir({ conversacion: { borrada_hasta: null } })).props.sePuedeBorrar, true);
  const deAntes = await abrir();
  assert.deepEqual([deAntes.props.sePuedeBorrar, deAntes.props.mensajes.length], [false, 3]);
  assert.ok(deAntes.pasos.includes("conversaciones_meta select *"), "por su nombre fallaria");
});

test("el hilo sabe con quien se habla y por que red", async () => {
  const instagram = await abrir();
  assert.deepEqual([instagram.llave, instagram.props.red, instagram.props.nombre, instagram.props.numero], [CONV, "instagram", "Clara", "Instagram · @clara.pan"]);
  const { props } = await abrir({ conversacion: { plataforma: "messenger", nombre_perfil: undefined, usuario_perfil: undefined } });
  assert.deepEqual([props.red, props.nombre, props.numero], ["messenger", "Cliente de Messenger", "Messenger"]);
});

test("se cargan los ultimos 300, en orden, y se sabe si hay anteriores", async () => {
  const { props, pasos } = await abrir({ filas: 301 });
  assert.ok(pasos.includes("mensajes_meta limit 301"));
  assert.deepEqual([props.mensajes.length, props.mensajes[0]?.id, props.mensajes.at(-1)?.id], [300, "m299", "m0"]);
  assert.equal(props.anterioresDesde, mensaje(300).marca_tiempo);
  assert.equal((await abrir({ filas: 300 })).props.anterioresDesde, null);
});

test("?antes= pide desde esa hora sin perder los microsegundos, y ver lo viejo no es leer lo nuevo", async () => {
  const { props, pasos } = await abrir({ antes: ACTUALIZADA, conversacion: { no_leidos: 2 } });
  assert.ok(pasos.includes(`mensajes_meta lte marca_tiempo ${ACTUALIZADA}`));
  assert.deepEqual([props.viendoAnteriores, props.porLeer], [true, null]);
  assert.equal((await abrir({ antes: "ayer" })).props.viendoAnteriores, false);
});

test("lo que falta por leer va con su fecha; si los mensajes no cargaron no hay nada leido", async () => {
  assert.equal((await abrir({ conversacion: { no_leidos: 1 } })).props.porLeer, ACTUALIZADA);
  assert.equal((await abrir()).props.porLeer, null);
  const roto = await abrir({ conversacion: { no_leidos: 1 }, sinMensajes: true });
  assert.deepEqual([roto.props.errorCarga, roto.props.porLeer], [true, null]);
});

test("si no se pudo leer la cuenta se dice, y no se confunde con una pausa", async () => {
  assert.equal((await abrir({ canal: { estado: "pausado" } })).props.estadoCanal, "pausado");
  assert.equal((await abrir({ canal: null })).props.estadoCanal, "desconocido");
});

test("la que su tienda soltó se distingue de una con un fallo, y de una en pausa", async () => {
  for (const estado of ["activo", "pausado"]) {
    assert.equal((await abrir({ canal: { estado, conexion: "desconectada" } })).props.estadoCanal, "desconectado");
  }
  for (const conexion of ["bien", "reconectar", "falta_permiso", "mensajes_apagados", "conectando", undefined]) {
    assert.equal((await abrir({ canal: { estado: "activo", conexion } })).props.estadoCanal, "activo", conexion);
  }
  // Por nombre fallaría en una base que todavía no tiene esa columna.
  assert.ok((await abrir()).pasos.includes("canales_meta select *"));
});
