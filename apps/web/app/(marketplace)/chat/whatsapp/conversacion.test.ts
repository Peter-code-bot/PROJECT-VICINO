/**
 * La pagina /chat/whatsapp/[id]. Vive aqui y no en [id]/ porque `node --test`
 * lee los corchetes como un patron y se saltaria el archivo sin avisar.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

type Pagina = typeof import("./[id]/page");
type Paso = [string, ...unknown[]];

const CONV = "11111111-1111-4111-8111-111111111111";
const ACTUALIZADA = "2026-12-21T18:00:00.123456+00:00";
/** El mensaje `n` es mas viejo cuanto mayor es `n`, como los devuelve la consulta. */
const mensaje = (n: number) => ({ id: `m${n}`, marca_tiempo: new Date(Date.UTC(2026, 11, 21) - n * 60_000).toISOString() });
const mensajes = (cuantos: number) => Array.from({ length: cuantos }, (_, n) => mensaje(n));

interface Opciones {
  filas?: number;
  noLeidos?: number;
  antes?: string | string[];
  /** La lectura de los mensajes falla. */
  sinMensajes?: boolean;
  /** Lo que contesta la lectura de la conversacion si falla. */
  errorConversacion?: { code: string; message: string };
  /** Lo que cambia en la fila de la conversacion. */
  conversacion?: Record<string, unknown>;
  /** La fila de su numero, o null si no se pudo leer. */
  canal?: { estado: string; conexion?: string } | null;
  /** Lo que trae cada fila de los mensajes, ademas de su id y su hora. */
  mensaje?: Record<string, unknown>;
}

async function abrir({ filas = 3, noLeidos = 0, antes, sinMensajes = false, errorConversacion, conversacion, canal = { estado: "activo" }, mensaje: columnas }: Opciones = {}) {
  process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP = "1";
  const pasos: Record<string, Paso[]> = {};
  const respuestas: Record<string, unknown> = {
    conversaciones_whatsapp: {
      id: CONV, canal_id: "c1", wa_id: "5215512345678", nombre_perfil: "Clara", ultimo_entrante_at: ACTUALIZADA,
      no_leidos: noLeidos, updated_at: ACTUALIZADA, ...conversacion,
    },
    canales_whatsapp: canal,
    mensajes_whatsapp: mensajes(filas).map((m) => ({ ...m, ...columnas })),
  };
  const from = (tabla: string) => {
    const propios: Paso[] = (pasos[tabla] = []);
    const cadena: object = new Proxy({}, {
      get: (_, paso) =>
        paso === "then"
          ? (listo: (r: unknown) => void) =>
              listo(errorConversacion && tabla === "conversaciones_whatsapp" ? { data: null, error: errorConversacion } : sinMensajes && tabla === "mensajes_whatsapp" ? { data: null, error: { code: "57P01" } } : { data: respuestas[tabla], error: null })
          : (...args: unknown[]) => {
              propios.push([String(paso), ...args]);
              return cadena;
            },
    });
    return cadena;
  };
  const pagina = await cargarReal<Pagina>("app/(marketplace)/chat/whatsapp/[id]/page.tsx", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "yo" } } }) }, from }),
      },
    },
    aislarEntrada: {
      reales: ["zod", "@supabase/supabase-js", "next/navigation", "@vicino/shared", "@/lib/whatsapp/bandera", "@/lib/whatsapp/presentacion", "../../estado-del-canal"],
    },
  });
  const elemento = await pagina.default({ params: Promise.resolve({ id: CONV }), searchParams: Promise.resolve({ antes }) });
  const pedido = (paso: string, tabla = "mensajes_whatsapp") => (pasos[tabla] ?? []).filter((p) => p[0] === paso).map((p) => p.slice(1));
  return { llave: elemento.key, props: elemento.props, pedido };
}

test("con 300 mensajes o menos se ven todos y no hay anteriores", async () => {
  const { props, pedido } = await abrir({ filas: 300 });
  assert.equal(props.mensajes.length, 300);
  assert.equal(props.anterioresDesde, null);
  assert.equal(props.viendoAnteriores, false);
  assert.deepEqual(pedido("lte"), []);
});

test("con mas de 300 se ven los ultimos, en orden, y el enlace empieza justo en el siguiente", async () => {
  const { props, pedido } = await abrir({ filas: 301 });
  assert.deepEqual(pedido("limit"), [[301]]);
  assert.equal(props.mensajes.length, 300);
  assert.equal(props.mensajes[0]?.id, "m299");
  assert.equal(props.mensajes.at(-1)?.id, "m0");
  assert.equal(props.anterioresDesde, mensaje(300).marca_tiempo);
});

test("?antes= pide desde esa hora, con ella incluida y sin perder los microsegundos", async () => {
  const { props, pedido } = await abrir({ antes: ACTUALIZADA, noLeidos: 2 });
  assert.deepEqual(pedido("lte"), [["marca_tiempo", ACTUALIZADA]]);
  assert.equal(props.viendoAnteriores, true);
  assert.equal(props.porLeer, null, "ver mensajes viejos no es leer los nuevos");
});

test("un ?antes= que no es una hora se ignora", async () => {
  for (const antes of ["ayer", "", "2026-12-21", ["2026-12-21T00:00:00Z", "x"]]) {
    const { props, pedido } = await abrir({ antes });
    assert.deepEqual(pedido("lte"), [], String(antes));
    assert.equal(props.viendoAnteriores, false);
  }
});

test("el hilo es de su conversacion: al pasar a otra no se queda con lo que se estaba escribiendo", async () => {
  // Next reutiliza la pagina entre /chat/whatsapp/A y /B; sin la llave, el texto de A quedaria en la caja de B.
  assert.equal((await abrir()).llave, CONV);
});

test("lo que falta por leer va con su fecha, para que cada mensaje nuevo cuente", async () => {
  assert.equal((await abrir({ noLeidos: 1 })).props.porLeer, ACTUALIZADA);
  assert.equal((await abrir({ noLeidos: 0 })).props.porLeer, null);
});

test("si la conversación no se pudo leer no se dice que no existe", async () => {
  await assert.rejects(abrir({ errorConversacion: { code: "57014", message: "corte" } }), (error: { code?: string; digest?: string }) => {
    assert.deepEqual([error.code, error.digest], ["57014", undefined]);
    return true;
  });
});

test("si los mensajes no cargaron no hay nada leido", async () => {
  const { props } = await abrir({ noLeidos: 1, sinMensajes: true });
  assert.equal(props.errorCarga, true);
  assert.equal(props.porLeer, null);
});

test("el número que su tienda soltó se distingue de uno en pausa, y ninguno se confunde con no haberlo podido leer", async () => {
  for (const estado of ["activo", "pausado"]) {
    assert.equal((await abrir({ canal: { estado, conexion: "desconectada" } })).props.estadoCanal, "desconectado");
  }
  for (const conexion of ["bien", "reconectar", undefined]) {
    assert.equal((await abrir({ canal: { estado: "activo", conexion } })).props.estadoCanal, "activo", conexion);
    assert.equal((await abrir({ canal: { estado: "pausado", conexion } })).props.estadoCanal, "pausado", conexion);
  }
  assert.equal((await abrir({ canal: null })).props.estadoCanal, "desconocido");
  // Por nombre fallaría en una base que todavía no tiene `conexion`.
  assert.deepEqual((await abrir()).pedido("select", "canales_whatsapp"), [["*"]]);
});

test("arriba van el nombre y el número; sin número, el nombre de usuario y nunca el identificador", async () => {
  assert.deepEqual([(await abrir()).props.nombre, (await abrir()).props.numero], ["Clara", "+5215512345678"]);

  const sinNumero = { wa_id: null, bsuid: "MX.13491208655302741918", usuario_perfil: "clara.mx" };
  for (const [cambios, nombre, numero] of [
    [{}, "Clara", "@clara.mx"],
    [{ nombre_perfil: null }, "@clara.mx", "Sin número visible"],
    [{ nombre_perfil: null, usuario_perfil: null }, "Cliente de WhatsApp", "Sin número visible"],
  ] as const) {
    const { props } = await abrir({ conversacion: { ...sinNumero, ...cambios } });
    assert.deepEqual([props.nombre, props.numero], [nombre, numero]);
    assert.ok(!JSON.stringify(props).includes("13491208655302741918"), "el hilo no recibe el identificador");
  }
});

test("al hilo va lo que se pinta de cada mensaje, y nada más de lo que guarda la base", async () => {
  const visible = { direccion: "saliente", tipo: "text", texto: "Buenas", estado: "enviado", error_codigo: null };
  const reservado = { conversacion_id: CONV, negocio_id: "yo", wamid: "wamid.X", enviado_por: "yo", contexto_wamid: null, error_detalle: "fbtrace", created_at: ACTUALIZADA };
  const { props, pedido } = await abrir({ filas: 1, mensaje: { ...visible, ...reservado, editado_at: ACTUALIZADA, eliminado_at: null } });
  assert.deepEqual(props.mensajes, [{ ...mensaje(0), ...visible, editado_at: ACTUALIZADA, eliminado_at: null }]);
  // Se piden por su nombre: lo reservado ni sale de la base.
  assert.deepEqual(pedido("select"), [["id, direccion, tipo, texto, estado, error_codigo, marca_tiempo, editado_at, eliminado_at"]]);
});

test("borrar se ofrece solo si la base ya lo sabe hacer: con la de antes, la conversación se abre igual y sin ese botón", async () => {
  assert.equal((await abrir({ conversacion: { borrada_hasta: null } })).props.sePuedeBorrar, true);
  const deAntes = await abrir();
  assert.deepEqual([deAntes.props.sePuedeBorrar, deAntes.props.mensajes.length], [false, 3]);
  assert.deepEqual(deAntes.pedido("select", "conversaciones_whatsapp"), [["*"]], "por su nombre fallaría");
});

test("la que su tienda borró no se abre: se vuelve a la lista", async () => {
  await assert.rejects(abrir({ filas: 0, conversacion: { nombre_perfil: null, ultimo_mensaje_at: null } }), (error: { digest?: string }) => {
    assert.match(String(error.digest), /^NEXT_REDIRECT;.*;\/chat;/);
    return true;
  });
  assert.equal((await abrir({ conversacion: { ultimo_mensaje_at: ACTUALIZADA } })).props.mensajes.length, 3);
});

test("si se juntó con otra conversación de la misma persona, se abre la que quedó", async () => {
  const otra = "33333333-3333-4333-8333-333333333333";
  // La que sobra se queda sin mensajes, como la que se borro.
  await assert.rejects(abrir({ conversacion: { unida_a: otra, wa_id: null, ultimo_mensaje_at: null } }), (error: { digest?: string }) => {
    assert.match(String(error.digest), new RegExp(`^NEXT_REDIRECT;.*;/chat/whatsapp/${otra};`));
    return true;
  });
});
