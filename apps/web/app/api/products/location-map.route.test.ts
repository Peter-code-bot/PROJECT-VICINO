import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

// Ruta del minimapa (GEO-PUB-EXACT). Autoriza con la RLS del usuario y SOLO
// despues lee el dato autorizado con el cliente admin; la imagen se centra en
// ese dato (punto exacto o celda); ETag + no-cache para que mover el pin o
// revocar la exacta deje de servir la imagen anterior sin pagar otro snapshot.

type Ruta = typeof import("./[id]/location-map/route");
const ID = "11111111-1111-4111-8111-111111111111";
const BYTES = new Uint8Array([137, 80, 78, 71]).buffer;

interface Opciones {
  sesion?: boolean;
  visible?: boolean;
  visibilidadTrasLeer?: "oculta" | "editada" | "error";
  visibilidadTrasReleer?: "oculta" | "editada" | "error";
  ubicacionTrasLeer?: Record<string, unknown>;
  ubicacion?: Record<string, unknown> | null;
  errorRpc?: { code: string; message: string } | null;
  errorRpcTrasLeer?: { code: string; message: string };
  sinCupo?: boolean;
  errorDelMapa?: Error;
}

async function cargar(o: Opciones = {}) {
  const rpc: Array<{ nombre: string; args: Record<string, unknown> }> = [];
  const snapshots: Array<{ zona: { lat: number; lng: number }; oscuro: boolean; encuadre?: string }> = [];
  const visible = o.visible === false ? null : { id: ID, updated_at: "2026-11-08T00:00:00Z" };
  let lecturasVisibilidad = 0;
  const consultaUsuario = {
    select: () => consultaUsuario, eq: () => consultaUsuario, neq: () => consultaUsuario,
    maybeSingle: async () => {
      lecturasVisibilidad += 1;
      if (lecturasVisibilidad > 2 && o.visibilidadTrasReleer) {
        if (o.visibilidadTrasReleer === "oculta") return { data: null, error: null };
        if (o.visibilidadTrasReleer === "error") return { data: null, error: { code: "XX000" } };
        return { data: { id: ID, updated_at: "2026-11-08T00:02:00Z" }, error: null };
      }
      if (rpc.length === 0 || !o.visibilidadTrasLeer) return { data: visible, error: null };
      if (o.visibilidadTrasLeer === "error") return { data: null, error: { code: "XX000" } };
      if (o.visibilidadTrasLeer === "oculta") return { data: null, error: null };
      return { data: { id: ID, updated_at: "2026-11-08T00:01:00Z" }, error: null };
    },
  };
  const admin = {
    rpc: async (nombre: string, args: Record<string, unknown>) => {
      rpc.push({ nombre, args });
      const error = (rpc.length > 1 ? o.errorRpcTrasLeer : undefined) ?? o.errorRpc;
      return error ? { data: null, error } : { data: (rpc.length > 1 ? o.ubicacionTrasLeer : undefined) ?? o.ubicacion ?? null, error: null };
    },
  };
  const sentry = sentryEspia();
  const ruta = await cargarReal<Ruta>("app/api/products/[id]/location-map/route.ts", {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => ({ from: () => consultaUsuario }) },
      "@/lib/supabase/admin": { createAdminClient: () => admin },
      "@/lib/session-auth": { usuarioOInvitado: async () => (o.sesion === false ? null : { id: "00000000-0000-4000-8000-000000000002" }) },
      "@/lib/rate-limit": { productMapRateLimit: null, enforce: async () => ({ ok: !o.sinCupo }), getClientIp: () => "203.0.113.9" },
      "@/lib/geo/product-map-snapshot": {
        ENCUADRE_ZONA: "0.025,0.09", ENCUADRE_CERCANO: "0.006,0.0216",
        productMapSnapshot: async (zona: { lat: number; lng: number }, oscuro: boolean, encuadre?: string) => {
          snapshots.push({ zona, oscuro, encuadre });
          if (o.errorDelMapa) throw o.errorDelMapa;
          return BYTES;
        },
      },
      "@sentry/nextjs": sentry,
    },
  });
  return { ruta, rpc, snapshots, sentry, lecturas: () => lecturasVisibilidad };
}

const pedir = (ruta: Ruta, cabeceras: Record<string, string> = {}, tema = "light", id = ID) =>
  ruta.GET(new Request(`https://vicinomarket.com/api/products/${id}/location-map?theme=${tema}&v=r3`, { headers: cabeceras }),
    { params: Promise.resolve({ id }) });

const EXACTA = { disponible: true, precision: "exacta", revision: 3, decimales: 2, lat: 19.04138, lng: -98.20637 };
const APROXIMADA = { disponible: true, precision: "aproximada", revision: 0, decimales: 2, lat: 19.04, lng: -98.21 };

test("con un id que no es de una publicacion: 404 sin leer la base", async () => {
  const f = await cargar({ ubicacion: EXACTA });
  const r = await pedir(f.ruta, {}, "light", "no-es-un-id");
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { code: "not_available" });
  assert.equal(f.lecturas(), 0);
});

test("sin cupo en el limite compartido: 429 con la espera, sin leer la base ni pedir imagen", async () => {
  const f = await cargar({ sinCupo: true, ubicacion: EXACTA });
  const r = await pedir(f.ruta);
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { code: "rate_limited" });
  assert.equal(r.headers.get("Retry-After"), "60");
  assert.equal(r.headers.get("Cache-Control"), "private, no-store");
  assert.equal(f.lecturas(), 0);
  assert.equal(f.snapshots.length, 0);
});

test("aunque el limite compartido deje pasar todo, una conexion no pide mas de 20 imagenes por minuto", async () => {
  const f = await cargar({ ubicacion: EXACTA });
  for (let vuelta = 0; vuelta < 20; vuelta++) assert.equal((await pedir(f.ruta)).status, 200);
  const r = await pedir(f.ruta);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("Retry-After"), "60");
  assert.equal(f.snapshots.length, 20);
});

test("si falla quien dibuja el mapa: 503, y lo que decia su error no llega a nadie", async () => {
  const f = await cargar({ ubicacion: EXACTA, errorDelMapa: new Error("https://mapa.invalid/?firma=SECRETA") });
  const r = await pedir(f.ruta);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await r.json(), { code: "temporarily_unavailable" });
  assert.equal(f.sentry.captureException.llamadas.length, 1);
  assert.ok(!inspect(f.sentry.captureException.llamadas, { depth: 6 }).includes("SECRETA"));
});

test("sin sesion: 401 y no se lee nada privilegiado", async () => {
  const f = await cargar({ sesion: false, ubicacion: EXACTA });
  const r = await pedir(f.ruta);
  assert.equal(r.status, 401);
  assert.equal(f.rpc.length, 0);
});

test("si la RLS no deja ver la publicacion: 404 y no se lee nada privilegiado", async () => {
  const f = await cargar({ visible: false, ubicacion: EXACTA });
  assert.equal((await pedir(f.ruta)).status, 404);
  assert.equal(f.rpc.length, 0);
});

test("si cambia el acceso o la versión tras leer el punto, descarta la imagen incluso con el ETag anterior", async () => {
  for (const [estado, status, code] of [
    ["oculta", 404, "not_available"],
    ["editada", 409, "location_changed"],
    ["error", 503, "temporarily_unavailable"],
  ] as const) {
    const f = await cargar({ ubicacion: EXACTA, visibilidadTrasLeer: estado, ubicacionTrasLeer: { ...EXACTA, revision: 4 } });
    const r = await pedir(f.ruta, { "if-none-match": '"u3-exacta-2-l"' });
    assert.equal(r.status, status, estado);
    assert.deepEqual(await r.json(), { code });
    assert.equal(r.headers.get("Cache-Control"), "private, no-store");
    assert.equal(r.headers.get("ETag"), null);
    assert.equal(f.snapshots.length, 0);
  }
});

test("primera apertura: un cambio ajeno a geo en updated_at permite PNG o 304 si la ubicación sigue igual", async () => {
  for (const ubicacion of [EXACTA, APROXIMADA]) {
    const base = await cargar({ ubicacion });
    const etag = (await pedir(base.ruta)).headers.get("ETag")!;
    for (const condicional of [false, true]) {
      const f = await cargar({ ubicacion, visibilidadTrasLeer: "editada" });
      const r = await pedir(f.ruta, condicional ? { "if-none-match": etag } : {});
      assert.equal(r.status, condicional ? 304 : 200);
      assert.equal(f.rpc.length, 2);
      assert.equal(f.snapshots.length, condicional ? 0 : 1);
    }
  }
});

test("la relectura por updated_at no permite ocultación, error ni otra carrera antes del PNG/304", async () => {
  for (const [estado, status] of [["oculta", 404], ["error", 503], ["editada", 409]] as const) {
    for (const condicional of [false, true]) {
      const f = await cargar({ ubicacion: EXACTA, visibilidadTrasLeer: "editada", visibilidadTrasReleer: estado });
      const r = await pedir(f.ruta, condicional ? { "if-none-match": '"u3-exacta-2-l"' } : {});
      assert.equal(r.status, status);
      assert.equal(r.headers.get("Cache-Control"), "private, no-store");
      assert.equal(r.headers.get("ETag"), null);
      assert.equal(f.snapshots.length, 0);
    }
  }
});

test("una modificación geo concurrente, incluida revocar exacta o mover una aproximada, sigue rechazándose", async () => {
  for (const [ubicacion, cambio] of [
    [EXACTA, { ...EXACTA, revision: 4 }],
    [EXACTA, { ...APROXIMADA, revision: 4 }],
    [EXACTA, { ...EXACTA, lat: 19.05 }],
    [APROXIMADA, { ...APROXIMADA, lat: 19.05, revision: 1 }],
    [EXACTA, { disponible: false, precision: "aproximada", revision: 4, decimales: 2 }],
  ]) {
    const f = await cargar({ ubicacion, visibilidadTrasLeer: "editada", ubicacionTrasLeer: cambio });
    const r = await pedir(f.ruta, { "if-none-match": '"u3-exacta-2-l"' });
    assert.equal(r.status, 409);
    assert.equal(r.headers.get("Cache-Control"), "private, no-store");
    assert.equal(f.snapshots.length, 0);
  }
});

test("si la relectura privilegiada es indeterminada, no devuelve imagen ni 304 cacheable", async () => {
  for (const code of ["PGRST202", "57014"]) {
    const f = await cargar({ ubicacion: EXACTA, visibilidadTrasLeer: "editada", errorRpcTrasLeer: { code, message: "unavailable" } });
    const r = await pedir(f.ruta, { "if-none-match": '"u3-exacta-2-l"' });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("Cache-Control"), "private, no-store");
    assert.equal(r.headers.get("ETag"), null);
    assert.equal(f.snapshots.length, 0);
  }
});

test("exacta: imagen centrada en el punto elegido, encuadre cercano, ETag con la revision y no-cache", async () => {
  const f = await cargar({ ubicacion: EXACTA });
  const r = await pedir(f.ruta, {}, "dark");
  assert.equal(r.status, 200);
  assert.deepEqual(f.rpc, [{ nombre: "ubicacion_publica_de_publicacion", args: { p_product_id: ID, p_decimales: 2 } }]);
  assert.deepEqual(f.snapshots, [{ zona: { lat: 19.04138, lng: -98.20637 }, oscuro: true, encuadre: "0.006,0.0216" }]);
  assert.equal(r.headers.get("ETag"), '"u3-exacta-2-d"');
  assert.equal(r.headers.get("Cache-Control"), "private, no-cache");
  assert.equal(r.headers.get("Content-Type"), "image/png");
  // Nada de coordenadas en las cabeceras.
  assert.ok(![...r.headers.values()].some((v) => v.includes("19.04") || v.includes("98.20")));
});

test("aproximada con la rejilla de 1 km: el encuadre de siempre y la rejilla que pide el servidor", async () => {
  const f = await cargar({ ubicacion: APROXIMADA });
  const antes = process.env.VICINO_MAPA_RPC;
  process.env.VICINO_MAPA_RPC = "v3";
  try {
    await pedir(f.ruta);
  } finally {
    if (antes === undefined) delete process.env.VICINO_MAPA_RPC; else process.env.VICINO_MAPA_RPC = antes;
  }
  assert.equal(f.rpc[0]?.args.p_decimales, 3);
  assert.equal(f.snapshots[0]?.encuadre, "0.025,0.09");
});

test("con el mismo ETag responde 304 sin pedir otra imagen a Apple", async () => {
  const f = await cargar({ ubicacion: EXACTA });
  const r = await pedir(f.ruta, { "if-none-match": '"u3-exacta-2-l"' });
  assert.equal(r.status, 304);
  assert.equal(f.snapshots.length, 0);
  assert.equal(r.headers.get("ETag"), '"u3-exacta-2-l"');
});

test("el ETag aproximado solo cambia cuando cambia su celda publica", async () => {
  const ubicacion = { ...APROXIMADA };
  const f = await cargar({ ubicacion });
  const etag = (await pedir(f.ruta)).headers.get("ETag");
  assert.ok(etag);

  ubicacion.revision += 1;
  assert.equal((await pedir(f.ruta, { "if-none-match": etag })).status, 304);
  assert.equal(f.snapshots.length, 1);

  ubicacion.lat = 19.05;
  const nuevaCelda = await pedir(f.ruta, { "if-none-match": etag });
  assert.equal(nuevaCelda.status, 200);
  assert.notEqual(nuevaCelda.headers.get("ETag"), etag);
  assert.equal(f.snapshots.length, 2);
});

test("si la revision cambio (pin movido o exacta revocada), el ETag viejo ya no sirve", async () => {
  const f = await cargar({ ubicacion: { ...EXACTA, precision: "aproximada", revision: 4, lat: 19.04, lng: -98.21 } });
  const r = await pedir(f.ruta, { "if-none-match": '"u3-exacta-2-l"' });
  assert.equal(r.status, 200);
  assert.deepEqual(f.snapshots[0]?.zona, { lat: 19.04, lng: -98.21 });
});

test("sin ubicacion: 404 location_missing", async () => {
  const f = await cargar({ ubicacion: { disponible: false, precision: "aproximada", revision: 0, decimales: 2 } });
  const r = await pedir(f.ruta);
  assert.equal(r.status, 404);
  assert.equal((await r.json()).code, "location_missing");
});

test("sin la funcion de la base (PGRST202): 503, sin imagen y sin el camino de antes", async () => {
  const f = await cargar({ errorRpc: { code: "PGRST202", message: "Could not find the function" } });
  const r = await pedir(f.ruta);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("Cache-Control"), "private, no-store");
  assert.equal(f.snapshots.length, 0);
});

test("otro error de la base: 503, sin imagen", async () => {
  const f = await cargar({ errorRpc: { code: "57014", message: "canceling statement" } });
  assert.equal((await pedir(f.ruta)).status, 503);
  assert.equal(f.snapshots.length, 0);
});
