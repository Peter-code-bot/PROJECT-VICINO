// Ejecuta las Server Actions reales con Auth/DB/cache simulados. Sin red.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const web = path.resolve(__dirname, "../apps/web");
const requireWeb = Module.createRequire(path.join(web, "package.json"));
const ts = requireWeb("typescript");
const PRODUCT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
let state;

function reset(overrides = {}) {
  state = {
    userId: USER_ID, rateOk: true, error: null, revalidated: [], writes: [], reports: [],
    record: { id: PRODUCT_ID, creador_id: USER_ID, tipo: "producto", categoria: "comida", slug: "producto-prueba", estatus: "disponible", descripcion: "Texto anterior", estado: "bueno" },
    ...overrides,
  };
  return state;
}
// Las columnas que producción deja cambiar a quien publica (20261206233711 y
// 20261108210000). Escribir otra da 42501 y ninguna edición se guarda: pasó con
// modo_precio. Una columna nueva entra aquí con el GRANT de su migración.
const SE_PUEDEN_CAMBIAR = new Set(["allow_appointments", "appointment_days", "appointment_duration_minutes", "appointment_end_time", "appointment_start_time",
  "color", "delivery_radius_km", "descripcion", "descripcion_en", "estado", "estatus", "galeria_imagenes", "gallery_layout", "gallery_sizes",
  "imagen_principal", "modo_precio", "precio", "precio_negociable", "slug", "sort_order", "tipo_entrega", "titulo", "titulo_en",
  "ubicacion", "ubicacion_geo", "ubicacion_precision", "updated_at"]);
class Query {
  constructor(table) { this.table = table; this.filters = []; this.op = "select"; }
  select() { return this; }
  eq(key, value) { this.filters.push([key, value, true]); return this; }
  neq(key, value) { this.filters.push([key, value, false]); return this; }
  in(key, values) { this.values = values; return this; }
  update(patch) { this.op = "update"; this.patch = patch; return this; }
  insert(patch) { this.op = "insert"; this.patch = patch; return this; }
  delete() { this.op = "delete"; return this; }
  async single() { return this.result(); }
  async maybeSingle() { return this.result(); }
  then(resolve, reject) { return Promise.resolve(this.result()).then(resolve, reject); }
  result() {
    if (this.table === "categories") return { data: (this.values ?? []).map((slug, i) => ({ id: i + 1, slug })), error: null };
    if (this.table !== "products_services") return { data: [], error: null };
    if (state.error) return { data: null, error: state.error };
    if (this.op === "insert") {
      if (this.patch.id && this.patch.id === state.record?.id) {
        return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "products_services_pkey"' } };
      }
      state.writes.push({ ...this.patch });
      state.record = { id: PRODUCT_ID, slug: "producto-prueba", estado: null, ...this.patch };
      return { data: state.record, error: null };
    }
    const matches = state.record && this.filters.every(([key, value, equal]) => equal ? state.record[key] === value : state.record[key] !== value);
    if (!matches) return { data: null, error: null };
    if (this.op === "update") {
      const prohibida = Object.keys(this.patch).find((columna) => !SE_PUEDEN_CAMBIAR.has(columna));
      if (prohibida) return { data: null, error: { code: "42501", message: `permission denied for column ${prohibida}` } };
      state.writes.push({ ...this.patch });
      state.record = { ...state.record, ...this.patch };
    }
    return { data: state.record, error: null };
  }
}
const mocks = {
  "server-only": {},
  "next/navigation": {
    RedirectType: { replace: "replace", push: "push" },
    redirect(destination, type = "push") {
      const error = new Error("Test navigation");
      error.digest = `NEXT_REDIRECT;${type};${destination};303;`;
      error.destination = destination; error.type = type;
      throw error;
    },
  },
  "@/lib/revalidate-session": { revalidatePath: async (destination) => state.revalidated.push(destination) },
  "@sentry/nextjs": { captureException: (error) => state.reports.push(error) },
  "@/lib/supabase/server": { createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.userId ? { id: state.userId } : null } }) },
    from: (table) => new Query(table), rpc: async () => ({ error: null }),
  }) },
  "@/lib/rate-limit": { writeRateLimit: {}, enforce: async () => ({ ok: state.rateOk, error: "Demasiadas solicitudes" }) },
  "@/lib/media/cleanup": { cleanupRemovedMedia: async () => {} },
  "@/lib/video-thumbnail": { VIDEO_EXT_RE: /\.mp4$/i },
};
const loaded = new Map();
function loadTs(filename) {
  if (loaded.has(filename)) return loaded.get(filename).exports;
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = new Module(filename);
  loaded.set(filename, mod);
  mod.filename = filename;
  mod.require = (name) => {
    if (mocks[name]) return mocks[name];
    if (name.startsWith("@/")) return loadTs(path.resolve(web, `${name.slice(2)}.ts`));
    if (name === "@vicino/shared") return loadTs(path.resolve(__dirname, "../packages/shared/src/index.ts"));
    if (name.startsWith(".")) return loadTs(path.resolve(path.dirname(filename), name.endsWith(".ts") ? name : `${name}.ts`));
    return requireWeb(name);
  };
  mod._compile(compiled, filename);
  return mod.exports;
}
const actions = loadTs(path.join(web, "app/(marketplace)/vender/actions.ts"));
async function invoke(name, ...args) {
  try { return await actions[name](...args); }
  catch (error) { if (error.digest?.startsWith("NEXT_REDIRECT")) return { redirect: error.destination, type: error.type }; throw error; }
}
function form(fields) { const data = new FormData(); for (const [key, value] of Object.entries(fields)) data.set(key, String(value)); return data; }

async function test() {
  let cases = 0;
  async function run(name, check) { reset(); await check(); cases++; console.log(`PASA ${name}`); }
  const base = { titulo: "Producto prueba", precio: 100, modo_precio: "precio", tipo: "producto", tipo_entrega: "punto_encuentro", categories: JSON.stringify([{ slug: "comida", is_primary: true }]), ubicacion_lat: 19, ubicacion_lng: -98 };
  for (const descripcion of [undefined, "", "   ", "ok"]) {
    await run(`crear con descripción ${JSON.stringify(descripcion)} y estado omitido`, async () => {
      const result = await invoke("createProduct", form({ ...base, ...(descripcion === undefined ? {} : { descripcion }) }));
      assert.equal(result.redirect, "/comida/producto-prueba?from=publication&nueva=1");
      assert.equal(state.record.descripcion, descripcion?.trim() ?? ""); assert.equal(state.record.estado, null);
    });
  }
  await run("crear ambos campos vacíos no inventa condición", async () => {
    const result = await invoke("createProduct", form({ ...base, descripcion: "", estado: "" }));
    assert.equal(result.redirect, "/comida/producto-prueba?from=publication&nueva=1");
    assert.equal(state.record.descripcion, ""); assert.equal(state.record.estado, null);
  });
  await run("crear sólo con condición conserva descripción vacía", async () => {
    const result = await invoke("createProduct", form({ ...base, estado: "bueno" }));
    assert.equal(result.redirect, "/comida/producto-prueba?from=publication&nueva=1");
    assert.equal(state.record.descripcion, ""); assert.equal(state.record.estado, "bueno");
  });
  const intento = { ...base, publicacion_id: "33333333-3333-4333-8333-333333333333" };
  await run("reintentar un envío que sí se guardó no repite la publicación y deja lo último que se escribió", async () => {
    const primero = await invoke("createProduct", form(intento));
    const segundo = await invoke("createProduct", form({ ...intento, precio: 80 }));
    assert.deepEqual(segundo, primero);
    assert.equal(primero.redirect, "/comida/producto-prueba?from=publication&nueva=1");
    assert.deepEqual(state.writes.map((fila) => fila.creador_id), [USER_ID, undefined], "un INSERT y un UPDATE");
    assert.equal(state.writes[0].id, intento.publicacion_id); assert.equal(state.record.precio, 80);
    assert.equal(state.reports.length, 0);
  });
  // El primer envío se guardó y se perdió la respuesta. El formulario ya no deja
  // cambiar el tipo; uno abierto de antes sí, y la base no permite escribirlo.
  const servicio = { ...intento, tipo: "servicio", categories: JSON.stringify([{ slug: "servicios-hogar", is_primary: true }]) };
  for (const [primero, segundo] of [[intento, servicio], [servicio, intento]]) {
    await run(`reintentar como ${segundo.tipo} lo que se guardó como ${primero.tipo} lo dice y no lo mezcla`, async () => {
      await invoke("createProduct", form(primero));
      const { error } = await invoke("createProduct", form(segundo));
      assert.match(error, new RegExp(`^Tu publicación ya salió como ${primero.tipo} y el tipo no se puede cambiar\\.`));
      assert.equal(state.writes.length, 1); assert.equal(state.record.tipo, primero.tipo);
    });
  }
  await run("el id de una publicación ajena no la toca", async () => {
    state.record = { ...state.record, id: intento.publicacion_id, creador_id: "otro" };
    assert.ok((await invoke("createProduct", form(intento))).error);
    assert.equal(state.writes.length, 0); assert.equal(state.record.titulo, undefined);
  });
  await run("sin id o con uno que no es uuid, el id lo pone la base", async () => {
    await invoke("createProduct", form(base));
    await invoke("createProduct", form({ ...base, publicacion_id: "1" }));
    assert.deepEqual(state.writes.map((fila) => "id" in fila), [false, false]);
  });
  await run("servicio sin descripción ni condición", async () => {
    const result = await invoke("createProduct", form({ ...base, tipo: "servicio", categories: JSON.stringify([{ slug: "servicios-hogar", is_primary: true }]) }));
    assert.equal(result.redirect, "/servicios-hogar/producto-prueba?from=publication&nueva=1");
    assert.equal(state.record.descripcion, ""); assert.equal(state.record.estado, null);
  });
  await run("crear conserva descripción y condición válidas", async () => {
    await invoke("createProduct", form({ ...base, descripcion: "  Sellado  ", estado: "nuevo" }));
    assert.equal(state.record.descripcion, "Sellado"); assert.equal(state.record.estado, "nuevo");
  });
  await run("descripción de 5000 caracteres pasa", async () => {
    await invoke("createProduct", form({ ...base, descripcion: "a".repeat(5000) }));
    assert.equal(state.record.descripcion.length, 5000);
  });
  // La acción no recibe el FormData como se armó: en el multipart cada salto de
  // línea viaja como \r\n. En el campo y en la base cuenta uno.
  const recibido = (data) => new Response(data).formData();
  const llena = "linea\n".repeat(10).padEnd(5000, "x");
  await run("crear guarda una descripción que llena su campo, con sus saltos de línea", async () => {
    const result = await invoke("createProduct", await recibido(form({ ...base, descripcion: llena })));
    assert.equal(result.redirect, "/comida/producto-prueba?from=publication&nueva=1");
    assert.equal(state.record.descripcion, llena);
  });
  await run("editar guarda una descripción que llena su campo, con sus saltos de línea", async () => {
    const result = await invoke("updateProductFull", PRODUCT_ID, await recibido(form({ descripcion: llena })));
    assert.equal(result.redirect, "/comida/producto-prueba?from=publication");
    assert.equal(state.record.descripcion, llena);
  });
  for (const [campo, valor, error] of [
    ["titulo", "x".repeat(121), "Título: máximo 120 caracteres."],
    ["descripcion", "x".repeat(5001), "Descripción: máximo 5,000 caracteres."],
    ["precio", 100000000, "Precio: el máximo es 99,999,999."],
  ]) {
    await run(`pasarse del tope de ${campo} se explica en español al crear y al editar`, async () => {
      assert.deepEqual(await invoke("createProduct", form({ ...base, [campo]: valor })), { error });
      assert.deepEqual(await invoke("updateProductFull", PRODUCT_ID, form({ ...base, [campo]: valor })), { error });
      assert.equal(state.writes.length, 0);
    });
  }
  for (const [campo, valor] of [["descripcion", "a".repeat(5001)], ["estado", "inventado"], ["tipo_entrega", "ambos"]]) {
    await run(`crear rechaza ${campo} inválido sin escribir`, async () => {
      assert.ok((await invoke("createProduct", form({ ...base, [campo]: valor }))).error);
      assert.equal(state.writes.length, 0);
    });
    await run(`editar rechaza ${campo} inválido sin escribir`, async () => {
      assert.ok((await invoke("updateProductFull", PRODUCT_ID, form({ [campo]: valor }))).error);
      assert.equal(state.writes.length, 0);
    });
  }
  await run("editar vacíos limpia descripción y estado", async () => {
    const result = await invoke("updateProductFull", PRODUCT_ID, form({ descripcion: "", estado: "" }));
    assert.equal(result.redirect, "/comida/producto-prueba?from=publication");
    assert.equal(state.record.descripcion, ""); assert.equal(state.record.estado, null);
  });
  await run("editar campos omitidos preserva valores", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ titulo: "Otro titulo" }));
    assert.equal(state.record.descripcion, "Texto anterior"); assert.equal(state.record.estado, "bueno");
  });
  await run("editar con la entrega vacía conserva la guardada", async () => {
    state.record.tipo_entrega = "ambos";
    await invoke("updateProductFull", PRODUCT_ID, form({ titulo: "Otro titulo", tipo_entrega: "" }));
    assert.equal(state.record.titulo, "Otro titulo"); assert.equal(state.record.tipo_entrega, "ambos");
  });
  await run("editar descripción de espacios la limpia y conserva estado omitido", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ descripcion: "   " }));
    assert.equal(state.record.descripcion, ""); assert.equal(state.record.estado, "bueno");
  });
  await run("editar sólo estado vacío conserva descripción", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ estado: "" }));
    assert.equal(state.record.descripcion, "Texto anterior"); assert.equal(state.record.estado, null);
  });
  await run("editar conserva texto corto y condición aportados", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ descripcion: "ok", estado: "aceptable" }));
    assert.equal(state.record.descripcion, "ok"); assert.equal(state.record.estado, "aceptable");
  });
  await run("editar publicación ajena no limpia sus campos", async () => {
    state.record.creador_id = "otro";
    assert.ok((await invoke("updateProductFull", PRODUCT_ID, form({ descripcion: "", estado: "" }))).error);
    assert.equal(state.writes.length, 0);
  });
  await run("sin sesión no crea ni edita", async () => {
    state.userId = null;
    // Al entrar se regresa a donde estaba, no al inicio.
    assert.equal((await invoke("createProduct", form(base))).redirect, "/login?next=%2Fvender");
    assert.equal((await invoke("updateProductFull", PRODUCT_ID, form({ descripcion: "", estado: "" }))).redirect, `/login?next=%2Fvender%2F${PRODUCT_ID}%2Feditar`);
    assert.equal(state.writes.length, 0);
  });
  // GEO-PUB-EXACT: precision de la ubicacion publica. La base deriva el punto
  // exacto y la revision; aqui se comprueba QUE escribe cada accion.
  const UBICACION = ["ubicacion_geo", "ubicacion", "delivery_radius_km", "ubicacion_precision"];
  const tocaUbicacion = (patch) => UBICACION.filter((columna) => columna in patch);
  await run("crear en exacta, incluso con confirmación anterior, no escribe", async () => {
    assert.ok((await invoke("createProduct", form({ ...base, ubicacion_precision: "exacta", confirmar_ubicacion_exacta: "1" }))).error);
    assert.equal(state.writes.length, 0);
  });
  await run("crear sin el campo de precision (formulario anterior) queda aproximada", async () => {
    await invoke("createProduct", form(base));
    assert.equal(state.writes[0].ubicacion_precision, "aproximada");
  });
  await run("crear no inventa un radio de entrega, tampoco con el 5 que manda un formulario abierto de antes", async () => {
    // Va null escrito: la columna tiene DEFAULT 5 y omitirla guardaria ese 5.
    await invoke("createProduct", form(base));
    await invoke("createProduct", form({ ...base, delivery_radius_km: 5 }));
    assert.deepEqual(state.writes.map((fila) => fila.delivery_radius_km), [null, null]);
  });
  await run("crear en exacta sin confirmar no escribe", async () => {
    assert.ok((await invoke("createProduct", form({ ...base, ubicacion_precision: "exacta" }))).error);
    assert.equal(state.writes.length, 0);
  });
  await run("editar con 'conservar' no escribe nada de la ubicacion aunque lleguen punto, etiqueta y radio", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ titulo: "Otro titulo", ubicacion_accion: "conservar", ubicacion_precision: "exacta",
      ubicacion_lat: 19.1, ubicacion_lng: -98.1, ubicacion: "Otra colonia, Puebla", delivery_radius_km: 9, remove_location: "false" }));
    assert.equal(state.writes.length, 1);
    assert.deepEqual(tocaUbicacion(state.writes[0]), []);
  });
  await run("editar con 'fijar' en exacta no escribe y permite guardar como aproximada", async () => {
    const campos = { ubicacion_accion: "fijar", ubicacion_precision: "exacta", ubicacion_lat: 19.1, ubicacion_lng: -98.1, ubicacion: "Centro, Puebla", delivery_radius_km: 5 };
    assert.ok((await invoke("updateProductFull", PRODUCT_ID, form(campos))).error);
    assert.equal(state.writes.length, 0);
    assert.ok((await invoke("updateProductFull", PRODUCT_ID, form({ ...campos, confirmar_ubicacion_exacta: "1" }))).error);
    assert.equal(state.writes.length, 0);
    await invoke("updateProductFull", PRODUCT_ID, form({ ...campos, ubicacion_precision: "aproximada" }));
    assert.equal(state.writes.length, 1);
    assert.deepEqual(tocaUbicacion(state.writes[0]).sort(), ["ubicacion", "ubicacion_geo", "ubicacion_precision"]);
    assert.equal(state.writes[0].ubicacion_geo, "SRID=4326;POINT(-98.1 19.1)");
    assert.equal(state.writes[0].ubicacion_precision, "aproximada");
  });
  await run("editar con 'fijar' en aproximada no pide confirmacion", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ ubicacion_accion: "fijar", ubicacion_precision: "aproximada", ubicacion_lat: 19.1, ubicacion_lng: -98.1 }));
    assert.equal(state.writes[0].ubicacion_precision, "aproximada");
  });
  await run("editar con 'quitar' vacia la ubicacion y deja aproximada", async () => {
    await invoke("updateProductFull", PRODUCT_ID, form({ ubicacion_accion: "quitar", ubicacion_precision: "exacta" }));
    assert.equal(state.writes[0].ubicacion_geo, null);
    assert.equal(state.writes[0].ubicacion, null);
    assert.equal(state.writes[0].ubicacion_precision, "aproximada");
  });
  await run("editar con un formulario anterior que movio el pin lo guarda aproximado", async () => {
    // El mock de rpc no devuelve el punto guardado: se asume que lo movio.
    await invoke("updateProductFull", PRODUCT_ID, form({ ubicacion_lat: 19.1, ubicacion_lng: -98.1, remove_location: "false" }));
    assert.equal(state.writes[0].ubicacion_geo, "SRID=4326;POINT(-98.1 19.1)");
    assert.equal(state.writes[0].ubicacion_precision, "aproximada");
  });
  await run("editar con una accion de ubicacion invalida no escribe", async () => {
    assert.ok((await invoke("updateProductFull", PRODUCT_ID, form({ ubicacion_accion: "mover" }))).error);
    assert.equal(state.writes.length, 0);
  });
  console.log(`${cases}/${cases} pruebas de acciones PASAN`);
}
if (require.main === module) test().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { reset, invoke, form, PRODUCT_ID };
