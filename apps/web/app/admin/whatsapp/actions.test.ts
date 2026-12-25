import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Acciones = typeof import("./actions");

const ADMIN = "00000000-0000-4000-8000-00000000000d";
const NEGOCIO = "00000000-0000-4000-8000-00000000000a";
const CANAL = "33333333-3333-4333-8333-333333333333";

interface Opciones {
  /** null = requireAdmin lanza (sin sesion o sin rol). */
  admin?: boolean;
  permitir?: boolean;
  perfil?: { id: string; es_vendedor: boolean; nombre_negocio: string | null; username: string } | null;
  errorPerfil?: { code?: string; message?: string };
  /** Lo que la base tiene de ese numero. Sin `origen` es la de antes de que las tiendas conectaran los suyos. */
  canal?: { origen?: string; conexion?: string } | null;
  errorCanal?: { code?: string; message?: string };
  rpc?: Record<string, { data?: unknown; error?: { code?: string; message?: string } }>;
}

async function cargar(o: Opciones = {}) {
  const llamadas: Array<{ name: string; args: unknown }> = [];
  const busquedas: Array<{ operador: string; columna: string; valor: string }> = [];
  const revalidadas = espia<[string]>();
  const sentry = sentryEspia();

  const deCadaTabla: Record<string, { data: unknown; error: unknown }> = {
    profiles: { data: o.perfil === undefined ? { id: NEGOCIO, es_vendedor: true, nombre_negocio: "Panaderia Ana", username: "Panaderia_Ana" } : o.perfil, error: o.errorPerfil ?? null },
    canales_whatsapp: { data: o.canal === undefined ? { origen: "equipo" } : o.canal, error: o.errorCanal ?? null },
  };
  const supabase = {
    from: (tabla: string) => ({
      select: () => {
        const terminal = { maybeSingle: async () => deCadaTabla[tabla]! };
        return {
          ilike: (columna: string, valor: string) => {
            busquedas.push({ operador: "ilike", columna, valor });
            return terminal;
          },
          eq: (columna: string, valor: string) => {
            busquedas.push({ operador: "eq", columna, valor });
            return terminal;
          },
        };
      },
    }),
    rpc: async (name: string, args: unknown) => {
      llamadas.push({ name, args });
      const r = o.rpc?.[name];
      return { data: r && "data" in r ? r.data : null, error: r?.error ?? null };
    },
  };

  const acciones = await cargarReal<Acciones>("app/admin/whatsapp/actions.ts", {
    stubs: {
      "@/lib/auth/require-admin": {
        requireAdmin: async () => {
          if (o.admin === false) throw new Error("Forbidden");
          return { supabase, user: { id: ADMIN } };
        },
      },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        enforce: async () => (o.permitir === false ? { ok: false, error: "Demasiadas solicitudes." } : { ok: true }),
      },
      "next/cache": { revalidatePath: revalidadas },
      "@sentry/nextjs": sentry,
    },
  });
  return { acciones, llamadas, busquedas, revalidadas, sentry };
}

const INICIAL = { ok: false, mensaje: null };
const form = (campos: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(campos)) fd.set(k, v);
  return fd;
};
const FORM_OK = { username: "@Panaderia_Ana", phone_number_id: "123456789012345", waba_id: "987654321098765", numero_mostrado: "+1 555 025 3483" };

test("sin rol admin ninguna accion llega a la base", async () => {
  const f = await cargar({ admin: false });
  assert.deepEqual(await f.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "Solo un administrador puede hacer esto." });
  assert.deepEqual(await f.acciones.cambiarEstadoCanalWhatsApp(CANAL, false), { ok: false, mensaje: "Solo un administrador puede hacer esto." });
  assert.deepEqual(await f.acciones.eliminarCanalWhatsApp(CANAL), { ok: false, mensaje: "Solo un administrador puede hacer esto." });
  assert.equal(f.llamadas.length, 0);
  assert.equal(f.busquedas.length, 0);
});

test("con el freno cerrado se devuelve el mensaje del freno", async () => {
  const f = await cargar({ permitir: false });
  assert.deepEqual(await f.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "Demasiadas solicitudes." });
  assert.equal(f.llamadas.length, 0);
});

test("los datos del formulario se validan antes de buscar nada: ids con letras, usuario raro, numero mostrado largo", async () => {
  const f = await cargar();
  const casos: Array<[Record<string, string>, RegExp]> = [
    [{ ...FORM_OK, phone_number_id: "abc" }, /Phone number ID/],
    [{ ...FORM_OK, waba_id: "12 34" }, /Business Account ID/],
    [{ ...FORM_OK, username: "ana maria" }, /usuario/],
    [{ ...FORM_OK, username: "" }, /usuario/],
    [{ ...FORM_OK, numero_mostrado: "x".repeat(25) }, /demasiado largo/],
  ];
  for (const [campos, re] of casos) {
    const r = await f.acciones.conectarCanalWhatsApp(INICIAL, form(campos));
    assert.equal(r.ok, false);
    assert.match(r.mensaje ?? "", re);
  }
  assert.equal(f.busquedas.length, 0);
  assert.equal(f.llamadas.length, 0);
});

test("el usuario se busca sin distinguir mayusculas, sin el @ y con el guion bajo escapado para ilike", async () => {
  const f = await cargar();
  const r = await f.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK));
  assert.deepEqual(r, { ok: true, mensaje: "Número conectado a Panaderia Ana." });
  assert.deepEqual(f.busquedas, [
    { operador: "ilike", columna: "username", valor: "Panaderia\\_Ana" },
    { operador: "eq", columna: "phone_number_id", valor: "123456789012345" },
  ]);
  assert.deepEqual(f.llamadas, [
    {
      name: "conectar_canal_whatsapp",
      args: { p_negocio_id: NEGOCIO, p_phone_number_id: "123456789012345", p_waba_id: "987654321098765", p_numero_mostrado: "+1 555 025 3483" },
    },
  ]);
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/whatsapp"]]);
});

test("perfil inexistente, perfil sin modo vendedor y error al buscar", async () => {
  const noExiste = await cargar({ perfil: null });
  assert.deepEqual(await noExiste.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "No hay ningún perfil con el usuario @Panaderia_Ana." });
  assert.equal(noExiste.llamadas.length, 0);

  const noVende = await cargar({ perfil: { id: NEGOCIO, es_vendedor: false, nombre_negocio: null, username: "carla" } });
  assert.deepEqual(await noVende.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "Ese perfil no tiene el modo vendedor activo." });

  const falla = await cargar({ errorPerfil: { code: "57P01", message: "caida" } });
  const r = await falla.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK));
  assert.deepEqual(r, { ok: false, mensaje: "No se pudo completar. Intenta de nuevo." });
  assert.equal(falla.sentry.captureException.llamadas.length, 1);
});

test("los errores del RPC: el 23505 nuestro se muestra tal cual; un 23505 nativo de Postgres no; 42501 y otros tienen su texto", async () => {
  const propio = await cargar({ rpc: { conectar_canal_whatsapp: { error: { code: "23505", message: "Ese número ya está conectado a otro negocio." } } } });
  assert.deepEqual(await propio.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "Ese número ya está conectado a otro negocio." });
  assert.equal(propio.sentry.captureException.llamadas.length, 0);

  const nativo = await cargar({ rpc: { conectar_canal_whatsapp: { error: { code: "23505", message: 'duplicate key value violates unique constraint "canales_whatsapp_negocio_id_key"' } } } });
  assert.deepEqual(await nativo.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "No se pudo completar. Intenta de nuevo." });
  assert.equal(nativo.sentry.captureException.llamadas.length, 1);

  const sinRol = await cargar({ rpc: { conectar_canal_whatsapp: { error: { code: "42501", message: "Solo un administrador puede conectar números." } } } });
  assert.deepEqual(await sinRol.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "Solo un administrador puede hacer esto." });

  const validacion = await cargar({ rpc: { conectar_canal_whatsapp: { error: { code: "22023", message: "Ese perfil no existe o no tiene el modo vendedor activo." } } } });
  assert.deepEqual(await validacion.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "Ese perfil no existe o no tiene el modo vendedor activo." });
});

test("conectar no toca el que conectó su tienda: la base no lo conectaría y aquí se leería que sí; si ya lo soltó, se dice cómo quitarlo", async () => {
  const deElla = "Ese número lo conectó su tienda, y solo ella lo conecta o lo quita, desde «Mis redes».";
  for (const [canal, mensaje] of [
    [{ origen: "vendedor", conexion: "bien" }, deElla],
    [{ origen: "vendedor", conexion: "reconectar" }, deElla],
    [
      { origen: "vendedor", conexion: "desconectada" },
      "Ese número lo conectó su tienda, y ya lo desconectó. Ella lo puede volver a conectar desde «Mis redes». Para conectarlo aquí, primero quítalo de la lista: se borran sus conversaciones.",
    ],
  ] as const) {
    const f = await cargar({ canal });
    assert.deepEqual(await f.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje });
    assert.deepEqual([f.llamadas, f.revalidadas.llamadas], [[], []], canal.conexion);
  }
});

test("conectar: uno nuevo y uno del equipo sí; si no se pudo leer de quién es, no", async () => {
  for (const canal of [null, {}, { origen: "equipo", conexion: "bien" }]) {
    const f = await cargar({ canal });
    assert.equal((await f.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK))).ok, true);
    assert.deepEqual(f.llamadas.map(({ name }) => name), ["conectar_canal_whatsapp"]);
  }
  const sinSaber = await cargar({ canal: null, errorCanal: { code: "57P01", message: "caida" } });
  assert.deepEqual(await sinSaber.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: false, mensaje: "No se pudo completar. Intenta de nuevo." });
  assert.deepEqual([sinSaber.llamadas, sinSaber.sentry.captureException.llamadas.length], [[], 1]);
});

test("si el negocio no tiene nombre se nombra por su @ tal cual esta guardado", async () => {
  const f = await cargar({ perfil: { id: NEGOCIO, es_vendedor: true, nombre_negocio: null, username: "Panaderia_Ana" } });
  assert.deepEqual(await f.acciones.conectarCanalWhatsApp(INICIAL, form(FORM_OK)), { ok: true, mensaje: "Número conectado a @Panaderia_Ana." });
});

test("pausar y reactivar: uuid invalido o 'activo' que no es booleano no llegan a la base; false del RPC = no encontrado", async () => {
  const f = await cargar({ rpc: { cambiar_estado_canal_whatsapp: { data: true } } });
  assert.deepEqual(await f.acciones.cambiarEstadoCanalWhatsApp("no-es-uuid", false), { ok: false, mensaje: "Datos inválidos." });
  assert.deepEqual(await f.acciones.cambiarEstadoCanalWhatsApp(CANAL, "si" as unknown as boolean), { ok: false, mensaje: "Datos inválidos." });
  assert.equal(f.llamadas.length, 0);

  const pausa = await f.acciones.cambiarEstadoCanalWhatsApp(CANAL, false);
  assert.equal(pausa.ok, true);
  assert.match(pausa.mensaje ?? "", /se sigue guardando/);
  assert.deepEqual(f.llamadas[0], { name: "cambiar_estado_canal_whatsapp", args: { p_canal_id: CANAL, p_activo: false } });

  const noEncontrado = await cargar({ rpc: { cambiar_estado_canal_whatsapp: { data: false } } });
  assert.deepEqual(await noEncontrado.acciones.cambiarEstadoCanalWhatsApp(CANAL, true), { ok: false, mensaje: "No se encontró ese número." });
});

test("desconectar: llama al RPC con el uuid y revalida; false = no encontrado", async () => {
  for (const canal of [{ origen: "equipo" }, {}]) {
    const f = await cargar({ canal, rpc: { eliminar_canal_whatsapp: { data: true } } });
    const r = await f.acciones.eliminarCanalWhatsApp(CANAL);
    assert.equal(r.ok, true);
    assert.match(r.mensaje ?? "", /se borraron/);
    assert.deepEqual(f.busquedas, [{ operador: "eq", columna: "id", valor: CANAL }]);
    assert.deepEqual(f.llamadas, [{ name: "eliminar_canal_whatsapp", args: { p_canal_id: CANAL } }]);
    assert.deepEqual(f.revalidadas.llamadas, [["/admin/whatsapp"]]);
  }

  const noEncontrado = await cargar({ rpc: { eliminar_canal_whatsapp: { data: false } } });
  assert.deepEqual(await noEncontrado.acciones.eliminarCanalWhatsApp(CANAL), { ok: false, mensaje: "No se encontró ese número." });
  assert.deepEqual(await noEncontrado.acciones.eliminarCanalWhatsApp("x"), { ok: false, mensaje: "Datos inválidos." });
});

test("el que conectó su tienda no se desconecta desde aquí: se borrarían sus conversaciones; y sin saber de quién es, tampoco", async () => {
  const rpc = { eliminar_canal_whatsapp: { data: true } };
  const DE_SU_TIENDA = "Este número lo conectó su tienda: solo ella lo desconecta, desde «Mis redes». Aquí lo puedes pausar.";
  for (const [opciones, mensaje, avisos] of [
    [{ canal: { origen: "vendedor" } }, DE_SU_TIENDA, 0],
    [{ canal: { origen: "vendedor", conexion: "bien" } }, DE_SU_TIENDA, 0],
    [{ canal: { origen: "vendedor", conexion: "reconectar" } }, DE_SU_TIENDA, 0],
    [{ canal: null }, "No se encontró ese número.", 0],
    [{ canal: null, errorCanal: { code: "57P01", message: "caida" } }, "No se pudo completar. Intenta de nuevo.", 1],
  ] as const) {
    const f = await cargar({ ...opciones, rpc });
    assert.deepEqual(await f.acciones.eliminarCanalWhatsApp(CANAL), { ok: false, mensaje });
    assert.deepEqual([f.llamadas, f.revalidadas.llamadas, f.sentry.captureException.llamadas.length], [[], [], avisos]);
  }
});

test("el que su tienda ya desconectó sí se quita desde aquí: sigue ocupando su lugar y ella no puede conectar otro", async () => {
  const f = await cargar({ canal: { origen: "vendedor", conexion: "desconectada" }, rpc: { eliminar_canal_whatsapp: { data: true } } });
  assert.deepEqual(await f.acciones.eliminarCanalWhatsApp(CANAL), { ok: true, mensaje: "Número quitado; sus conversaciones y mensajes se borraron." });
  assert.deepEqual(f.llamadas, [{ name: "eliminar_canal_whatsapp", args: { p_canal_id: CANAL } }]);
  assert.deepEqual(f.revalidadas.llamadas, [["/admin/whatsapp"]]);
});
