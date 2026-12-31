/**
 * delete-account: el barrido de storage contra un storage y una base falsos.
 *
 * El storage falso imita lo que importa de Supabase: list() devuelve solo los
 * hijos inmediatos de una carpeta, las subcarpetas vienen con id null, pagina
 * con limit y offset, y remove() con una ruta que no existe no falla. La base
 * falsa imita PostgREST con su tope de filas por respuesta (max_rows).
 *
 *   pnpm exec tsx --test scripts/test-delete-account-barrido.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  archivosDelDueno,
  barrerCarpeta,
  borrarRutas,
  anotarTodo,
  barrerRezagados,
  borrarArchivosDeLaCuenta,
  recolectar,
  supervivientes,
  type Almacen,
  type Consultas,
  type FilaPendiente,
  type TablaConId,
} from "../supabase/functions/delete-account/barrido.ts";
import type { ComentarioAjeno, DatosPrevios, Venta } from "../supabase/functions/delete-account/rutas.ts";

const U = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";
const TERCERA = "33333333-3333-4333-8333-333333333333";
const CHAT_IDO = "44444444-4444-4444-8444-444444444444";
const CHAT_AJENO = "55555555-5555-4555-8555-555555555555";
const VENTA_IDA = "66666666-6666-4666-8666-666666666666";
const VENTA_AJENA = "77777777-7777-4777-8777-777777777777";
const COMUNIDAD = "88888888-8888-4888-8888-888888888888";
const PUBLICACION = "99999999-9999-4999-8999-999999999999";
const COMENTARIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PUBLICACION_AJENA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const COMENTARIO_AJENO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

// ---------------------------------------------------------------------------
// Storage falso
// ---------------------------------------------------------------------------

interface Objeto { bucket: string; name: string; owner: string | null }

class StorageFalso implements Almacen {
  objetos: Objeto[] = [];
  listados: { bucket: string; carpeta: string; offset: number }[] = [];
  borrados: { bucket: string; rutas: string[] }[] = [];
  fallaList = new Set<string>(); // "bucket/carpeta"
  fallaRemove = new Set<string>(); // bucket
  /** "bucket/ruta" -> cuantas veces remove() contesta sin error pero lo deja donde estaba. */
  resiste = new Map<string, number>();
  private n = 0;

  poner(bucket: string, name: string, owner: string | null = null) {
    this.objetos.push({ bucket, name, owner });
  }
  hay(bucket: string, name: string) {
    return this.objetos.some((o) => o.bucket === bucket && o.name === name);
  }
  de(owner: string) {
    return this.objetos.filter((o) => o.owner === owner).map((o) => `${o.bucket}/${o.name}`).sort();
  }

  async list(bucket: string, carpeta: string, { limit, offset }: { limit: number; offset: number }) {
    this.listados.push({ bucket, carpeta, offset });
    if (this.fallaList.has(`${bucket}/${carpeta}`)) return { data: null, error: { message: "list rota" } };
    const prefijo = `${carpeta}/`;
    const hijos = new Map<string, { name: string; id: string | null }>();
    for (const o of this.objetos) {
      if (o.bucket !== bucket || !o.name.startsWith(prefijo)) continue;
      const resto = o.name.slice(prefijo.length);
      const [primero, ...mas] = resto.split("/");
      if (mas.length > 0) hijos.set(`d:${primero}`, { name: primero, id: null });
      else hijos.set(`f:${primero}`, { name: primero, id: `id-${++this.n}` });
    }
    const orden = [...hijos.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { data: orden.slice(offset, offset + limit), error: null };
  }

  async remove(bucket: string, rutas: string[]) {
    this.borrados.push({ bucket, rutas: [...rutas] });
    if (this.fallaRemove.has(bucket)) return { data: null, error: { message: "remove roto" } };
    const quitar = new Set(rutas.filter((ruta) => {
      const veces = this.resiste.get(`${bucket}/${ruta}`) ?? 0;
      if (veces > 0) this.resiste.set(`${bucket}/${ruta}`, veces - 1);
      return veces === 0;
    }));
    const antes = this.objetos.length;
    this.objetos = this.objetos.filter((o) => !(o.bucket === bucket && quitar.has(o.name)));
    return { data: Array.from({ length: antes - this.objetos.length }, () => ({})), error: null };
  }
}

// ---------------------------------------------------------------------------
// Base falsa (lo que PostgREST devuelve a la service role)
// ---------------------------------------------------------------------------

interface Mundo {
  chats: { id: string; comprador_id: string; vendedor_id: string }[];
  ventas: Venta[];
  miembros: { community_id: string; user_id: string }[];
  comunidades: { id: string; owner_id: string | null; fundador_id: string | null }[];
  publicaciones: { id: string; community_id: string; author_id: string; parent_post_id: string | null; imagenes: string[] }[];
}

class BaseFalsa implements Consultas {
  pendientes: FilaPendiente[] = [];
  llamadas: string[] = [];
  maxRows = 1000;
  sinFuncionDeArchivos = false;
  /** Cuantas veces seguidas falla anotar(). */
  anotarFalla = 0;
  falla = new Set<string>();
  constructor(public mundo: Mundo, public storage: StorageFalso) {}

  private pagina<T>(nombre: string, filas: T[], desde: number, hasta: number) {
    this.llamadas.push(`${nombre}:${desde}`);
    if (this.falla.has(nombre)) return { data: null, error: { message: `${nombre} rota` } };
    const fin = Math.min(hasta + 1, desde + this.maxRows);
    return { data: filas.slice(desde, fin), error: null };
  }
  async chats(u: string, d: number, h: number) {
    const filas = this.mundo.chats.filter((c) => c.comprador_id === u || c.vendedor_id === u).map((c) => ({ id: c.id }));
    return this.pagina("chats", filas, d, h);
  }
  async ventas(u: string, d: number, h: number) {
    return this.pagina("ventas", this.mundo.ventas.filter((v) => v.buyer_id === u || v.seller_id === u), d, h);
  }
  async membresias(u: string, d: number, h: number) {
    const filas = this.mundo.miembros.filter((m) => m.user_id === u).map((m) => ({ community_id: m.community_id }));
    return this.pagina("membresias", filas, d, h);
  }
  async comunidadesPropias(u: string, d: number, h: number) {
    const filas = this.mundo.comunidades.filter((c) => c.owner_id === u || c.fundador_id === u).map((c) => ({ id: c.id }));
    return this.pagina("comunidadesPropias", filas, d, h);
  }
  async publicaciones(u: string, d: number, h: number) {
    const filas = this.mundo.publicaciones.filter((p) => p.author_id === u).map((p) => ({ id: p.id }));
    return this.pagina("publicaciones", filas, d, h);
  }
  async comentariosAjenos(u: string, padres: string[], d: number, h: number) {
    assert.ok(padres.length <= 100, "lotes de 100 ids como mucho");
    const filas: ComentarioAjeno[] = this.mundo.publicaciones
      .filter((p) => p.parent_post_id !== null && padres.includes(p.parent_post_id) && p.author_id !== u && p.imagenes.length > 0)
      .map((p) => ({ id: p.id, community_id: p.community_id, author_id: p.author_id, imagenes: p.imagenes }));
    return this.pagina("comentariosAjenos", filas, d, h);
  }
  async existentes(tabla: TablaConId, ids: string[]) {
    this.llamadas.push(`existentes:${tabla}`);
    assert.ok(ids.length <= 100, "lotes de 100 ids como mucho");
    if (this.falla.has(`existentes:${tabla}`)) return { data: null, error: { message: "existentes rota" } };
    const vivos =
      tabla === "chats" ? this.mundo.chats.map((c) => c.id)
      : tabla === "sale_confirmations" ? this.mundo.ventas.map((v) => v.id)
      : this.mundo.publicaciones.map((p) => p.id);
    return { data: ids.filter((id) => vivos.includes(id)).map((id) => ({ id })), error: null };
  }
  async archivosDelDueno(u: string, despues: string) {
    this.llamadas.push(`archivosDelDueno:${despues}`);
    if (this.sinFuncionDeArchivos) {
      return { data: null, error: { message: "Could not find the function public.archivos_de_la_cuenta" } };
    }
    const clave = (o: Objeto) => `${o.bucket}/${o.name}`;
    const filas = this.storage.objetos
      .filter((o) => o.owner === u && clave(o) > despues)
      .sort((a, b) => (clave(a) < clave(b) ? -1 : 1))
      .slice(0, Math.min(1000, this.maxRows))
      .map((o) => ({ bucket: o.bucket, ruta: o.name }));
    return { data: filas, error: null };
  }
  async anotar(_u: string, filas: FilaPendiente[]) {
    this.llamadas.push(`anotar:${filas.length}`);
    if (this.anotarFalla > 0) {
      this.anotarFalla--;
      return { data: null, error: { message: "anotar rota" } };
    }
    this.pendientes.push(...filas);
    return { data: null, error: null };
  }

  /** Lo que hace delete_user_data con las filas que importan aqui. */
  borrarDatosDe(u: string) {
    const m = this.mundo;
    m.chats = m.chats.filter((c) => c.comprador_id !== u && c.vendedor_id !== u);
    m.ventas = m.ventas.filter((v) => v.buyer_id !== u && v.seller_id !== u);
    const suyas = new Set(m.publicaciones.filter((p) => p.author_id === u).map((p) => p.id));
    m.publicaciones = m.publicaciones.filter((p) => !suyas.has(p.id) && !(p.parent_post_id && suyas.has(p.parent_post_id)));
    m.miembros = m.miembros.filter((x) => x.user_id !== u);
    m.comunidades = m.comunidades.map((c) => (c.owner_id === u ? { ...c, owner_id: null } : c));
  }
}

const mundoVacio = (): Mundo => ({ chats: [], ventas: [], miembros: [], comunidades: [], publicaciones: [] });

// ---------------------------------------------------------------------------
// barrerCarpeta
// ---------------------------------------------------------------------------

test("barrerCarpeta: recorre subcarpetas y borra todo lo de dentro, nada de fuera", async () => {
  const s = new StorageFalso();
  s.poner("product-media", `${U}/a.jpg`);
  s.poner("product-media", `${U}/processed/v.mp4`);
  s.poner("product-media", `${U}/processed/hondo/x/y/z.jpg`);
  s.poner("product-media", `${OTRA}/b.jpg`);
  s.poner("product-media", `${U}x/no-es-la-carpeta.jpg`);
  const { borrados, pendientes } = await barrerCarpeta(s, "product-media", U);
  assert.equal(borrados, 3);
  assert.deepEqual(s.objetos.map((o) => o.name).sort(), [`${U}x/no-es-la-carpeta.jpg`, `${OTRA}/b.jpg`]);
  assert.deepEqual(pendientes, []);
});

test("barrerCarpeta: pagina el listado y borra en lotes de 1000 como mucho", async () => {
  const s = new StorageFalso();
  for (let i = 0; i < 2500; i++) s.poner("avatars", `${U}/f-${String(i).padStart(5, "0")}.jpg`);
  assert.equal((await barrerCarpeta(s, "avatars", U)).borrados, 2500);
  assert.equal(s.objetos.length, 0);
  assert.deepEqual(s.listados.map((l) => l.offset), [0, 1000, 2000]);
  for (const b of s.borrados) assert.ok(b.rutas.length <= 1000);
});

test("barrerCarpeta: se niega a barrer una carpeta que no es de uuid (la raiz, sobre todo)", async () => {
  const s = new StorageFalso();
  s.poner("product-media", `${OTRA}/b.jpg`);
  s.poner("product-media", `temp/c.jpg`);
  for (const mala of ["", "/", ".", "..", "temp", `${U}/..`, `${U}/`, `../${U}`]) {
    const r = await barrerCarpeta(s, "product-media", mala);
    assert.equal(r.borrados, 0);
    assert.equal(r.pendientes.length, 1, JSON.stringify(mala));
  }
  assert.equal(s.listados.length, 0, "ni siquiera lista");
  assert.equal(s.objetos.length, 2);
});

test("barrerCarpeta: con demasiada profundidad anota la carpeta y borra lo que si alcanzo", async () => {
  const s = new StorageFalso();
  s.poner("chat-media", `${U}/arriba.webp`);
  s.poner("chat-media", `${U}/1/2/3/4/5/6/7/abajo.webp`);
  const { pendientes } = await barrerCarpeta(s, "chat-media", U);
  assert.equal(s.hay("chat-media", `${U}/arriba.webp`), false);
  assert.equal(pendientes.length, 1);
  assert.match(pendientes[0].motivo, /profundidad/);
  assert.equal(pendientes[0].bucket, "chat-media");
});

test("barrerCarpeta: si list falla, lo anota y no rompe", async () => {
  const s = new StorageFalso();
  s.poner("avatars", `${U}/a.jpg`);
  s.fallaList.add(`avatars/${U}`);
  const { borrados, pendientes } = await barrerCarpeta(s, "avatars", U);
  assert.equal(borrados, 0);
  assert.deepEqual(pendientes.map((p) => [p.bucket, p.path]), [["avatars", `${U}/`]]);
  assert.match(pendientes[0].motivo, /list/);
});

test("barrerCarpeta: si remove falla, anota cada archivo que quedo", async () => {
  const s = new StorageFalso();
  s.poner("avatars", `${U}/a.jpg`);
  s.poner("avatars", `${U}/b.jpg`);
  s.fallaRemove.add("avatars");
  const { borrados, pendientes } = await barrerCarpeta(s, "avatars", U);
  assert.equal(borrados, 0);
  assert.deepEqual(pendientes.map((p) => p.path).sort(), [`${U}/a.jpg`, `${U}/b.jpg`]);
  assert.match(pendientes[0].motivo, /remove/);
});

test("borrarRutas: lo que remove dejó donde estaba se intenta otra vez, y si sigue ahí se anota", async () => {
  const s = new StorageFalso();
  for (const n of ["a", "b", "c"]) s.poner("product-media", `${U}/processed/${n}.mp4`);
  s.resiste.set(`product-media/${U}/processed/b.mp4`, 1);
  s.resiste.set(`product-media/${U}/processed/c.mp4`, 99);
  const { borrados, pendientes } = await barrerCarpeta(s, "product-media", U);
  assert.deepEqual(s.objetos.map((o) => o.name), [`${U}/processed/c.mp4`]);
  assert.equal(borrados, 2);
  assert.deepEqual(pendientes.map((p) => [p.bucket, p.path]), [["product-media", `${U}/processed/c.mp4`]]);
  assert.match(pendientes[0].motivo, /remove/);
});

test("borrarRutas: una ruta que ya no existía no es un pendiente", async () => {
  const s = new StorageFalso();
  s.poner("community-media", `${COMUNIDAD}/${OTRA}/esta.webp`);
  const r = await borrarRutas(s, "community-media", [`${COMUNIDAD}/${OTRA}/esta.webp`, `${COMUNIDAD}/${OTRA}/ya-no.webp`]);
  assert.deepEqual([r.borrados, r.pendientes], [1, []]);
  assert.equal(s.objetos.length, 0);
});

test("borrarRutas: si no se puede comprobar qué quedó, se anota todo lo de esa carpeta", async () => {
  const s = new StorageFalso();
  s.poner("community-media", `${COMUNIDAD}/${OTRA}/uno.webp`);
  s.poner("community-media", `${COMUNIDAD}/${OTRA}/dos.webp`);
  s.resiste.set(`community-media/${COMUNIDAD}/${OTRA}/dos.webp`, 99);
  s.fallaList.add(`community-media/${COMUNIDAD}/${OTRA}`);
  const r = await borrarRutas(s, "community-media", [`${COMUNIDAD}/${OTRA}/uno.webp`, `${COMUNIDAD}/${OTRA}/dos.webp`]);
  assert.deepEqual(r.pendientes.map((p) => p.path).sort(), [`${COMUNIDAD}/${OTRA}/dos.webp`, `${COMUNIDAD}/${OTRA}/uno.webp`]);
});

// ---------------------------------------------------------------------------
// anotarTodo
// ---------------------------------------------------------------------------

const fila = (n: number): FilaPendiente => ({ bucket: "avatars", path: `${U}/${n}.jpg`, motivo: "remove: roto" });

test("anotarTodo: si anotar falla, lo intenta otra vez y no pierde ninguna fila", async () => {
  const db = new BaseFalsa(mundoVacio(), new StorageFalso());
  db.anotarFalla = 2;
  assert.deepEqual(await anotarTodo(db, U, [fila(1), fila(2)], async () => {}), []);
  assert.deepEqual(db.pendientes.map((p) => p.path), [`${U}/1.jpg`, `${U}/2.jpg`]);
});

test("anotarTodo: devuelve lo que no pudo escribir, sin insistir para siempre", async () => {
  const db = new BaseFalsa(mundoVacio(), new StorageFalso());
  db.anotarFalla = 99;
  assert.deepEqual((await anotarTodo(db, U, [fila(1)], async () => {})).map((f) => f.path), [`${U}/1.jpg`]);
  assert.equal(db.llamadas.filter((l) => l.startsWith("anotar:")).length, 3);
});

// ---------------------------------------------------------------------------
// archivosDelDueno
// ---------------------------------------------------------------------------

test("archivosDelDueno: pagina por cursor hasta una pagina vacia, aunque PostgREST recorte a menos de 1000", async () => {
  const s = new StorageFalso();
  for (let i = 0; i < 2300; i++) s.poner(i % 2 ? "product-media" : "avatars", `${U}/f-${String(i).padStart(5, "0")}`, U);
  s.poner("avatars", `${OTRA}/ajeno`, OTRA);
  const db = new BaseFalsa(mundoVacio(), s);
  db.maxRows = 700;
  const { archivos, error } = await archivosDelDueno(db, U);
  assert.equal(error, null);
  assert.equal(archivos.length, 2300);
  assert.equal(new Set(archivos.map((a) => `${a.bucket}/${a.ruta}`)).size, 2300, "sin repetidos");
  const cursores = db.llamadas.filter((l) => l.startsWith("archivosDelDueno:"));
  assert.equal(cursores[0], "archivosDelDueno:");
  assert.equal(cursores.length, 5, "4 paginas con datos (700, 700, 700, 200) y una vacia");
});

test("archivosDelDueno: si la funcion no existe todavia, devuelve el error y no lanza", async () => {
  const db = new BaseFalsa(mundoVacio(), new StorageFalso());
  db.sinFuncionDeArchivos = true;
  const { archivos, error } = await archivosDelDueno(db, U);
  assert.deepEqual(archivos, []);
  assert.match(error?.message ?? "", /archivos_de_la_cuenta/);
});

// ---------------------------------------------------------------------------
// recolectar y supervivientes
// ---------------------------------------------------------------------------

test("recolectar: junta chats, ventas, comunidades y comentarios ajenos con imagenes, paginando", async () => {
  const mundo = mundoVacio();
  for (let i = 0; i < 1500; i++) mundo.chats.push({ id: uuid(i), comprador_id: U, vendedor_id: OTRA });
  mundo.chats.push({ id: CHAT_AJENO, comprador_id: OTRA, vendedor_id: TERCERA });
  mundo.ventas.push({ id: VENTA_IDA, buyer_id: OTRA, seller_id: U });
  mundo.ventas.push({ id: VENTA_AJENA, buyer_id: OTRA, seller_id: TERCERA });
  mundo.miembros.push({ community_id: COMUNIDAD, user_id: U });
  const OTRA_COMUNIDAD = uuid(9999);
  mundo.comunidades.push({ id: OTRA_COMUNIDAD, owner_id: null, fundador_id: U });
  mundo.publicaciones.push({ id: PUBLICACION, community_id: COMUNIDAD, author_id: U, parent_post_id: null, imagenes: [] });
  mundo.publicaciones.push({ id: COMENTARIO, community_id: COMUNIDAD, author_id: OTRA, parent_post_id: PUBLICACION, imagenes: [`${COMUNIDAD}/${OTRA}/c.webp`] });
  mundo.publicaciones.push({ id: uuid(5), community_id: COMUNIDAD, author_id: OTRA, parent_post_id: PUBLICACION, imagenes: [] });
  mundo.publicaciones.push({ id: COMENTARIO_AJENO, community_id: COMUNIDAD, author_id: OTRA, parent_post_id: PUBLICACION_AJENA, imagenes: [`${COMUNIDAD}/${OTRA}/d.webp`] });
  const db = new BaseFalsa(mundo, new StorageFalso());
  db.maxRows = 1000;

  const { datos, fallos } = await recolectar(db, U);
  assert.deepEqual(fallos, []);
  assert.equal(datos.chats.length, 1500);
  assert.ok(!datos.chats.includes(CHAT_AJENO));
  assert.deepEqual(datos.ventas.map((v) => v.id), [VENTA_IDA]);
  assert.deepEqual([...datos.comunidades].sort(), [COMUNIDAD, OTRA_COMUNIDAD].sort());
  assert.deepEqual(datos.comentarios.map((c) => c.id), [COMENTARIO]);
});

test("recolectar: si una lectura falla, sigue con las demas y deja constancia", async () => {
  const mundo = mundoVacio();
  mundo.chats.push({ id: CHAT_IDO, comprador_id: U, vendedor_id: OTRA });
  mundo.ventas.push({ id: VENTA_IDA, buyer_id: OTRA, seller_id: U });
  const db = new BaseFalsa(mundo, new StorageFalso());
  db.falla.add("chats");
  const { datos, fallos } = await recolectar(db, U);
  assert.deepEqual(datos.chats, []);
  assert.deepEqual(datos.ventas.map((v) => v.id), [VENTA_IDA]);
  assert.equal(fallos.length, 1);
  assert.equal(fallos[0].bucket, "chat-media");
});

test("supervivientes: pregunta en lotes de 100 y, si no puede saberlo, da todo por vivo", async () => {
  const mundo = mundoVacio();
  const datos: DatosPrevios = {
    chats: Array.from({ length: 250 }, (_, i) => uuid(i)),
    ventas: [{ id: VENTA_IDA, buyer_id: OTRA, seller_id: U }],
    comunidades: [],
    comentarios: [{ id: COMENTARIO, community_id: COMUNIDAD, author_id: OTRA, imagenes: [] }],
  };
  mundo.chats.push({ id: uuid(7), comprador_id: OTRA, vendedor_id: TERCERA });
  const db = new BaseFalsa(mundo, new StorageFalso());
  db.falla.add("existentes:sale_confirmations");
  const { siguen, fallos } = await supervivientes(db, datos);
  assert.deepEqual([...siguen.chats], [uuid(7)]);
  assert.equal(db.llamadas.filter((l) => l === "existentes:chats").length, 3);
  // Sin respuesta, la venta se da por viva: nunca se borra lo de la otra parte a ciegas.
  assert.deepEqual([...siguen.ventas], [VENTA_IDA]);
  assert.deepEqual([...siguen.comentarios], []);
  assert.equal(fallos.length, 1);
});

// ---------------------------------------------------------------------------
// De punta a punta
// ---------------------------------------------------------------------------

function mundoCompleto() {
  const s = new StorageFalso();
  const mundo = mundoVacio();
  mundo.chats.push({ id: CHAT_IDO, comprador_id: U, vendedor_id: OTRA });
  mundo.chats.push({ id: CHAT_AJENO, comprador_id: OTRA, vendedor_id: TERCERA });
  // Un chat de otras dos personas con el mismo id que la cuenta: su carpeta
  // en chat-media es {U}/, y lo que hay dentro no es de la cuenta.
  mundo.chats.push({ id: U, comprador_id: OTRA, vendedor_id: TERCERA });
  mundo.ventas.push({ id: VENTA_IDA, buyer_id: OTRA, seller_id: U });
  mundo.ventas.push({ id: VENTA_AJENA, buyer_id: OTRA, seller_id: TERCERA });
  mundo.miembros.push({ community_id: COMUNIDAD, user_id: U }, { community_id: COMUNIDAD, user_id: OTRA });
  mundo.comunidades.push({ id: COMUNIDAD, owner_id: U, fundador_id: U });
  mundo.publicaciones.push({ id: PUBLICACION, community_id: COMUNIDAD, author_id: U, parent_post_id: null, imagenes: [`${COMUNIDAD}/${U}/post.webp`] });
  mundo.publicaciones.push({ id: COMENTARIO, community_id: COMUNIDAD, author_id: OTRA, parent_post_id: PUBLICACION, imagenes: [`${COMUNIDAD}/${OTRA}/comentario.webp`] });
  mundo.publicaciones.push({ id: PUBLICACION_AJENA, community_id: COMUNIDAD, author_id: OTRA, parent_post_id: null, imagenes: [`${COMUNIDAD}/${OTRA}/suya.webp`] });

  // Lo de la cuenta, por cada convencion, vieja y nueva.
  s.poner("avatars", `${U}/avatar-1.jpg`, U);
  s.poner("product-media", `${U}/foto.jpg`, U);
  s.poner("product-media", `${U}/foto_thumb.jpg`, U);
  s.poner("product-media", `${U}/solicitudes-op.jpg`, U);
  s.poner("product-media", `${U}/processed/video.mp4`, null); // lo sube el worker con la llave de servicio
  s.poner("product-media", `temp/1712345678-0.jpg`, U); // convencion vieja: solo se encuentra por dueno
  s.poner("media-processing", `${U}/job/source`, U);
  s.poner("verification-documents", `${U}/ine-frente`, U);
  s.poner("review-media", `${U}/${VENTA_IDA}/r.jpg`, U); // convencion nueva
  s.poner("review-media", `${VENTA_IDA}/vieja.jpg`, U); // convencion vieja
  s.poner("chat-media", `${CHAT_IDO}/${U}/mia.webp`, U);
  s.poner("chat-media", `${U}/muy-vieja.webp`, U);
  s.poner("community-media", `${COMUNIDAD}/${U}/post.webp`, U);
  s.poner("community-photos", `${COMUNIDAD}/${U}/grupo.webp`, U);
  s.poner("community-media", `${COMUNIDAD}/${U}/sin-dueno.webp`, null);

  // Lo de la otra parte que se queda sin nada que lo use.
  s.poner("chat-media", `${CHAT_IDO}/${OTRA}/suya.webp`, OTRA);
  s.poner("review-media", `${OTRA}/${VENTA_IDA}/suya.jpg`, OTRA);
  s.poner("review-media", `${VENTA_IDA}/de-la-otra.jpg`, OTRA);
  s.poner("community-media", `${COMUNIDAD}/${OTRA}/comentario.webp`, OTRA);

  // Lo de otras personas que NO se toca.
  s.poner("chat-media", `${CHAT_AJENO}/${OTRA}/ajena.webp`, OTRA);
  s.poner("chat-media", `${U}/${TERCERA}/de-otro-chat.webp`, TERCERA);
  s.poner("review-media", `${OTRA}/${VENTA_AJENA}/ajena.jpg`, OTRA);
  s.poner("community-media", `${COMUNIDAD}/${OTRA}/suya.webp`, OTRA);
  s.poner("avatars", `${OTRA}/avatar.jpg`, OTRA);
  s.poner("product-media", `${OTRA}/foto.jpg`, OTRA);
  s.poner("product-media", `temp/9999-0.jpg`, OTRA);

  const db = new BaseFalsa(mundo, s);
  return { s, db };
}

const INTOCABLES = [
  `avatars/${OTRA}/avatar.jpg`,
  `chat-media/${U}/${TERCERA}/de-otro-chat.webp`,
  `chat-media/${CHAT_AJENO}/${OTRA}/ajena.webp`,
  `community-media/${COMUNIDAD}/${OTRA}/suya.webp`,
  `product-media/${OTRA}/foto.jpg`,
  `product-media/temp/9999-0.jpg`,
  `review-media/${OTRA}/${VENTA_AJENA}/ajena.jpg`,
];

test("de punta a punta: no queda ni un archivo de la cuenta, se va lo que dejo sin uso y lo ajeno se queda", async () => {
  const { s, db } = mundoCompleto();
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  const resumen = await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos });

  assert.deepEqual(s.objetos.map((o) => `${o.bucket}/${o.name}`).sort(), INTOCABLES);
  assert.deepEqual(s.de(U), []);
  assert.deepEqual(db.pendientes, []);
  assert.equal(resumen.restantes, 0);
  assert.equal(resumen.pendientes, 0);
  assert.equal(resumen.borrados, 19);
  assert.equal(resumen.sinComprobar, false);
});

test("de punta a punta sin la migracion: barre por carpetas y deja constancia de lo que no pudo buscar", async () => {
  const { s, db } = mundoCompleto();
  db.sinFuncionDeArchivos = true;
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  const resumen = await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos });

  // Solo sobrevive lo que unicamente se encuentra por dueno: temp/ de
  // product-media y la convencion vieja {usuario}/ de chat-media.
  assert.deepEqual(
    s.objetos.map((o) => `${o.bucket}/${o.name}`).sort(),
    [...INTOCABLES, `product-media/temp/1712345678-0.jpg`, `chat-media/${U}/muy-vieja.webp`].sort(),
  );
  assert.equal(db.pendientes.length, 1);
  assert.equal(db.pendientes[0].path, `owner:${U}`);
  assert.equal(resumen.sinComprobar, true);
});

test("de punta a punta: lo que sigue en storage despues del barrido queda anotado una sola vez", async () => {
  const { s, db } = mundoCompleto();
  s.fallaRemove.add("avatars");
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  const resumen = await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos });
  assert.deepEqual(s.de(U), [`avatars/${U}/avatar-1.jpg`]);
  assert.equal(resumen.restantes, 1);
  const delAvatar = db.pendientes.filter((p) => p.path === `${U}/avatar-1.jpg`);
  assert.equal(delAvatar.length, 1, "ni repetido ni perdido");
  assert.equal(delAvatar[0].bucket, "avatars");
});

test("de punta a punta: si se acaba el tiempo, para, anota cada carpeta que faltó y lo del dueño", async () => {
  const { s, db } = mundoCompleto();
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  // Alcanza para lo que se encuentra por dueño, y nada mas.
  const hayTiempo = () => s.borrados.length < 8;
  const resumen = await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos, hayTiempo });

  const anotadas = db.pendientes.map((p) => `${p.bucket}/${p.path}`);
  // Lo que quedo, sea de quien sea, cuelga de una ruta anotada: nada se queda sin que alguien lo sepa.
  const quedaron = s.objetos.map((o) => `${o.bucket}/${o.name}`).filter((ruta) => !INTOCABLES.includes(ruta));
  assert.ok(quedaron.length > 0, "la prueba tiene que cortar a la mitad");
  for (const ruta of quedaron) assert.ok(anotadas.some((a) => ruta === a || (a.endsWith("/") && ruta.startsWith(a))), `sin anotar: ${ruta}`);
  assert.ok(anotadas.includes(`*/owner:${U}`), "sin tiempo para comprobar el final, queda dicho");
  assert.equal(resumen.sinComprobar, true);
  assert.deepEqual(INTOCABLES.filter((ruta) => !s.objetos.some((o) => `${o.bucket}/${o.name}` === ruta)), []);
});

test("de punta a punta: sin nada de tiempo no borra ni lista nada, y lo deja todo anotado", async () => {
  const { s, db } = mundoCompleto();
  const antes = s.objetos.length;
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos, hayTiempo: () => false });
  assert.deepEqual([s.objetos.length, s.borrados.length, s.listados.length], [antes, 0, 0]);
  const anotadas = db.pendientes.map((p) => `${p.bucket}/${p.path}`);
  for (const esperada of [`*/owner:${U}`, `product-media/${U}/`, `chat-media/${CHAT_IDO}/`, `review-media/${OTRA}/${VENTA_IDA}/`, `community-media/${COMUNIDAD}/${OTRA}/comentario.webp`]) {
    assert.ok(anotadas.includes(esperada), esperada);
  }
});

test("de punta a punta: lo que no se pudo anotar sale en el resumen, para intentarlo al final", async () => {
  const { s, db } = mundoCompleto();
  s.fallaRemove.add("avatars");
  db.anotarFalla = 99;
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  const resumen = await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos, esperar: async () => {} });
  assert.deepEqual(resumen.sinAnotar.map((f) => f.path), [`${U}/avatar-1.jpg`]);
  assert.deepEqual(db.pendientes, []);

  db.anotarFalla = 0;
  await barrerRezagados({ almacen: s, consultas: db, usuario: U, anteriores: resumen });
  assert.deepEqual(db.pendientes.map((p) => p.path), [`${U}/avatar-1.jpg`], "una sola vez, aunque la segunda pasada tampoco lo pudo borrar");
});

// Lo sube el proceso de video (workers/product-media) con la service role: sin dueno.
const VIDEO_TARDIO = [
  ["product-media", `${U}/processed/${uuid(1)}.mp4`],
  ["product-media", `${U}/processed/${uuid(1)}_thumb.jpg`],
  ["media-processing", `${U}/${uuid(1)}/source`],
] as const;

test("un video que se termino de convertir despues del barrido tambien se va, y lo ajeno se queda", async () => {
  const s = new StorageFalso();
  const db = new BaseFalsa(mundoVacio(), s);
  await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos: await recolectar(db, U) });
  for (const [bucket, ruta] of VIDEO_TARDIO) s.poner(bucket, ruta);
  s.poner("product-media", `${OTRA}/processed/${uuid(2)}.mp4`);
  s.poner("media-processing", `${OTRA}/${uuid(2)}/source`);

  assert.deepEqual(await barrerRezagados({ almacen: s, consultas: db, usuario: U }), { borrados: 3, pendientes: 0, sinAnotar: 0 });
  assert.deepEqual(s.objetos.map((o) => o.name).sort(), [`${OTRA}/processed/${uuid(2)}.mp4`, `${OTRA}/${uuid(2)}/source`].sort());
  assert.deepEqual(db.pendientes, []);
});

test("lo que se subio desde otra pestana mientras se borraba la cuenta tambien se va, este donde este", async () => {
  const s = new StorageFalso();
  const db = new BaseFalsa(mundoVacio(), s);
  s.poner("avatars", `${U}/avatar-tarde.jpg`, U);
  s.poner("chat-media", `${CHAT_AJENO}/${U}/tarde.webp`, U);
  s.poner("avatars", `${OTRA}/avatar.jpg`, OTRA);
  assert.deepEqual(await barrerRezagados({ almacen: s, consultas: db, usuario: U }), { borrados: 2, pendientes: 0, sinAnotar: 0 });
  assert.deepEqual(s.objetos.map((o) => o.name), [`${OTRA}/avatar.jpg`]);
});

test("la segunda pasada no repite lo que la primera ya anoto", async () => {
  const { s, db } = mundoCompleto();
  s.fallaRemove.add("avatars");
  const previos = await recolectar(db, U);
  db.borrarDatosDe(U);
  const anteriores = await borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: U, previos });
  await barrerRezagados({ almacen: s, consultas: db, usuario: U, anteriores });
  assert.deepEqual(db.pendientes.map((p) => `${p.bucket}/${p.path}`), [`avatars/${U}/avatar-1.jpg`]);
});

test("un video tardio que no se pudo quitar queda anotado", async () => {
  const s = new StorageFalso();
  const db = new BaseFalsa(mundoVacio(), s);
  for (const [bucket, ruta] of VIDEO_TARDIO) s.poner(bucket, ruta);
  s.fallaRemove.add("product-media");
  s.fallaList.add(`media-processing/${U}`);
  const { pendientes } = await barrerRezagados({ almacen: s, consultas: db, usuario: U });
  assert.equal(pendientes, 3);
  assert.deepEqual(db.pendientes.map((p) => `${p.bucket}/${p.path}`).sort(), [
    `media-processing/${U}/`, `product-media/${VIDEO_TARDIO[0][1]}`, `product-media/${VIDEO_TARDIO[1][1]}`,
  ].sort());
});

test("la funcion da esa segunda pasada con la cuenta de Auth ya borrada", () => {
  const fuente = readFileSync(new URL("../supabase/functions/delete-account/index.ts", import.meta.url), "utf8");
  const lugares = ["borrarArchivosDeLaCuenta({", "auth.admin.deleteUser(", 'code: "auth_delete_failed"', "barrerRezagados({",
    "EdgeRuntime.waitUntil(segundaPasada)", "else await segundaPasada", "success: true"]
    .map((texto) => fuente.indexOf(texto));
  assert.ok(lugares.every((lugar) => lugar > 0), `falta un paso: ${lugares}`);
  assert.deepEqual(lugares, [...lugares].sort((a, b) => a - b));
});

test("de punta a punta: un usuario que no es uuid no toca storage", async () => {
  const { s, db } = mundoCompleto();
  const antes = s.objetos.length;
  await assert.rejects(
    borrarArchivosDeLaCuenta({ almacen: s, consultas: db, usuario: "", previos: { datos: { chats: [], ventas: [], comunidades: [], comentarios: [] }, fallos: [] } }),
    /usuario/,
  );
  await assert.rejects(barrerRezagados({ almacen: s, consultas: db, usuario: "" }), /usuario/);
  assert.equal(s.objetos.length, antes);
  assert.equal(s.listados.length, 0);
});
