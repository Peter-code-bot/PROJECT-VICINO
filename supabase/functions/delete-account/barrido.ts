// supabase/functions/delete-account/barrido.ts
//
// El barrido de storage de delete-account. Sin imports remotos: index.ts le
// pasa el cliente de Supabase envuelto en Almacen y Consultas, y las pruebas
// (scripts/test-delete-account-barrido.ts) le pasan un storage y una base
// falsos.
//
// Orden, y por que:
//   1. ANTES de delete_user_data, recolectar(): los chats, ventas, comunidades
//      y comentarios ajenos de la cuenta. Despues esas filas ya no estan y no
//      hay forma de saber que carpetas eran suyas.
//   2. DESPUES, borrarArchivosDeLaCuenta():
//      a. que filas sobrevivieron (lo de la otra parte solo se borra si su
//         fila ya no existe, y ante la duda no se borra);
//      b. todo objeto cuyo dueno es la cuenta, este donde este;
//      c. las carpetas de la convencion de cada bucket (ahi esta tambien lo que
//         sube el worker de video sin dueno);
//      d. las imagenes sueltas de comentarios ajenos que se fueron;
//      e. otra vez por dueno: lo que siga ahi se anota.
//   3. Con la cuenta de Auth YA borrada, barrerVideosRezagados().
//   Todo lo que no se pudo borrar o comprobar queda en storage_cleanup_pending:
//   despues se borra la cuenta de Auth y, sin esa fila, nadie sabria que falta.

import {
  esCarpetaSegura,
  planDeBarrido,
  UUID_RE,
  type Archivo,
  type ComentarioAjeno,
  type DatosPrevios,
  type Supervivientes,
  type Venta,
} from "./rutas.ts";

export interface ErrorSimple {
  readonly message: string;
}

export interface Resultado<T> {
  readonly data: T | null;
  readonly error: ErrorSimple | null;
}

export interface EntradaListado {
  readonly name: string;
  /** null en una subcarpeta: list() solo devuelve los hijos inmediatos. */
  readonly id: string | null;
}

export interface Almacen {
  list(
    bucket: string,
    carpeta: string,
    opciones: { limit: number; offset: number },
  ): PromiseLike<Resultado<readonly EntradaListado[]>>;
  remove(bucket: string, rutas: string[]): PromiseLike<Resultado<readonly unknown[]>>;
}

export type TablaConId = "chats" | "sale_confirmations" | "community_posts";

export interface FilaPendiente {
  readonly bucket: string;
  readonly path: string;
  readonly motivo: string;
}

/** Lecturas a la base con la service role. desde/hasta son el .range() de PostgREST. */
export interface Consultas {
  chats(usuario: string, desde: number, hasta: number): PromiseLike<Resultado<readonly { id: string }[]>>;
  ventas(usuario: string, desde: number, hasta: number): PromiseLike<Resultado<readonly Venta[]>>;
  membresias(usuario: string, desde: number, hasta: number): PromiseLike<Resultado<readonly { community_id: string }[]>>;
  comunidadesPropias(usuario: string, desde: number, hasta: number): PromiseLike<Resultado<readonly { id: string }[]>>;
  publicaciones(usuario: string, desde: number, hasta: number): PromiseLike<Resultado<readonly { id: string }[]>>;
  /** Comentarios con imagenes de OTRAS personas cuyo padre esta en `padres`. */
  comentariosAjenos(
    usuario: string,
    padres: string[],
    desde: number,
    hasta: number,
  ): PromiseLike<Resultado<readonly ComentarioAjeno[]>>;
  existentes(tabla: TablaConId, ids: string[]): PromiseLike<Resultado<readonly { id: string }[]>>;
  /** public.archivos_de_la_cuenta: una pagina por cursor "bucket/ruta". */
  archivosDelDueno(usuario: string, despues: string): PromiseLike<Resultado<readonly { bucket: string; ruta: string }[]>>;
  anotar(usuario: string, filas: FilaPendiente[]): PromiseLike<Resultado<unknown>>;
}

/** Filas por pagina: el max_rows de PostgREST en Supabase, y lo que se le pide a list(). */
export const PAGINA = 1000;
/** Ids por consulta .in(): van en la URL, y 100 uuid son unos 3,7 KB. */
export const LOTE_IDS = 100;
/** Rutas por remove(): el tope de la API de Storage por llamada. */
export const LOTE_BORRADO = 1000;
/** Filas de storage_cleanup_pending por insert. */
const LOTE_ANOTAR = 500;
/** 100 paginas: 100 000 filas o entradas. Pasado eso se anota y se para. */
const PAGINAS_MAX = 100;
const PROFUNDIDAD_MAX = 5;
/** Carpetas que se barren a la vez: una cuenta con cientos de chats cabe en el tiempo de la funcion. */
const CARPETAS_A_LA_VEZ = 4;

export interface Barrido {
  readonly borrados: number;
  readonly pendientes: readonly FilaPendiente[];
}

export interface ResumenBarrido {
  readonly borrados: number;
  /** Filas que quedaron en storage_cleanup_pending (o que se intentaron anotar). */
  readonly pendientes: number;
  /** Objetos de la cuenta que seguian en storage al terminar. */
  readonly restantes: number;
  /** No se pudo buscar por dueno: ni se borro lo de fuera de las carpetas ni se comprobo el final. */
  readonly sinComprobar: boolean;
  /** No se pudo escribir storage_cleanup_pending. */
  readonly anotacionFallida: boolean;
  /** Entradas raras que el plan ignoro (ids que no son uuid, rutas fuera de su carpeta). */
  readonly descartados: number;
}

const esUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

function trozos<T>(lista: readonly T[], tamano: number): T[][] {
  const salida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

function mensaje(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** El cliente de Supabase devuelve los errores, pero un fallo de red puede lanzar. */
async function intentar<T>(fn: () => PromiseLike<Resultado<T>>): Promise<Resultado<T>> {
  try {
    const r = await fn();
    return { data: r.data ?? null, error: r.error ? { message: r.error.message } : null };
  } catch (e) {
    return { data: null, error: { message: mensaje(e) } };
  }
}

async function enParalelo<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let siguiente = 0;
  const trabajadores = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (siguiente < items.length) {
      const item = items[siguiente++];
      await fn(item);
    }
  });
  await Promise.all(trabajadores);
}

function porBucket(archivos: readonly Archivo[]): Map<string, string[]> {
  const grupos = new Map<string, string[]>();
  for (const a of archivos) grupos.set(a.bucket, [...(grupos.get(a.bucket) ?? []), a.ruta]);
  return grupos;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** Borra rutas exactas de un bucket, por lotes. Lo que falla se devuelve como pendiente. */
export async function borrarRutas(almacen: Almacen, bucket: string, rutas: readonly string[]): Promise<Barrido> {
  let borrados = 0;
  const pendientes: FilaPendiente[] = [];
  for (const lote of trozos(rutas, LOTE_BORRADO)) {
    const { data, error } = await intentar(() => almacen.remove(bucket, lote));
    if (error) {
      for (const path of lote) pendientes.push({ bucket, path, motivo: `remove: ${error.message}` });
      continue;
    }
    borrados += Array.isArray(data) ? data.length : lote.length;
  }
  return { borrados, pendientes };
}

async function listarTodo(
  almacen: Almacen,
  bucket: string,
  carpeta: string,
): Promise<{ entradas: EntradaListado[]; pendientes: FilaPendiente[] }> {
  const entradas: EntradaListado[] = [];
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const { data, error } = await intentar(() =>
      almacen.list(bucket, carpeta, { limit: PAGINA, offset: pagina * PAGINA }),
    );
    if (error) return { entradas, pendientes: [{ bucket, path: `${carpeta}/`, motivo: `list: ${error.message}` }] };
    const lote = data ?? [];
    entradas.push(...lote);
    if (lote.length < PAGINA) return { entradas, pendientes: [] };
  }
  return { entradas, pendientes: [{ bucket, path: `${carpeta}/`, motivo: "demasiadas entradas: se barrio solo una parte" }] };
}

const nombreDeCarpetaValido = (nombre: string) =>
  typeof nombre === "string" && nombre !== "" && nombre !== "." && nombre !== ".." && !nombre.includes("/");

// RECURSIVO a proposito: list() devuelve solo los hijos inmediatos, y una
// subcarpeta (id null) pasada a remove() no borra nada y tampoco falla. Las
// fotos de chat ({chat}/{usuario}/) y los videos procesados
// ({usuario}/processed/) viven justo ahi.
async function barrer(almacen: Almacen, bucket: string, carpeta: string, nivel: number): Promise<Barrido> {
  // Tope de profundidad: una estructura inesperada no deja la cuenta a medio borrar.
  if (nivel > PROFUNDIDAD_MAX) {
    return { borrados: 0, pendientes: [{ bucket, path: `${carpeta}/`, motivo: "demasiada profundidad" }] };
  }
  const { entradas, pendientes: alListar } = await listarTodo(almacen, bucket, carpeta);
  const pendientes: FilaPendiente[] = [...alListar];
  let borrados = 0;

  for (const sub of entradas.filter((e) => e.id === null)) {
    if (!nombreDeCarpetaValido(sub.name)) {
      pendientes.push({ bucket, path: `${carpeta}/`, motivo: "subcarpeta con nombre invalido" });
      continue;
    }
    const r = await barrer(almacen, bucket, `${carpeta}/${sub.name}`, nivel + 1);
    borrados += r.borrados;
    pendientes.push(...r.pendientes);
  }

  const rutas = entradas.filter((e) => e.id !== null).map((e) => `${carpeta}/${e.name}`);
  const r = await borrarRutas(almacen, bucket, rutas);
  return { borrados: borrados + r.borrados, pendientes: [...pendientes, ...r.pendientes] };
}

/**
 * Borra todo lo que hay bajo una carpeta del plan. Solo acepta carpetas de
 * uno o dos uuid: una carpeta vacia listaria la raiz del bucket y la
 * recursion se llevaria los archivos de todas las cuentas.
 */
export async function barrerCarpeta(almacen: Almacen, bucket: string, carpeta: string): Promise<Barrido> {
  if (!esCarpetaSegura(carpeta)) {
    return {
      borrados: 0,
      pendientes: [{ bucket, path: `${carpeta}/`, motivo: "carpeta fuera de la convencion: no se barrio" }],
    };
  }
  return barrer(almacen, bucket, carpeta, 0);
}

// ---------------------------------------------------------------------------
// Base
// ---------------------------------------------------------------------------

/**
 * Pagina hasta una pagina VACIA, avanzando por lo que de verdad llego: si
 * max_rows de PostgREST fuera menor que PAGINA, parar en la primera pagina
 * corta dejaria filas sin leer.
 */
async function leerPaginado<T>(
  fn: (desde: number, hasta: number) => PromiseLike<Resultado<readonly T[]>>,
): Promise<{ filas: T[]; error: ErrorSimple | null }> {
  const filas: T[] = [];
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const desde = filas.length;
    const { data, error } = await intentar(() => fn(desde, desde + PAGINA - 1));
    if (error) return { filas, error };
    const lote = data ?? [];
    if (lote.length === 0) return { filas, error: null };
    filas.push(...lote);
  }
  return { filas, error: { message: "demasiadas paginas" } };
}

/** Todos los objetos cuyo dueno es la cuenta, por cursor, hasta una pagina vacia. */
export async function archivosDelDueno(
  consultas: Consultas,
  usuario: string,
): Promise<{ archivos: Archivo[]; error: ErrorSimple | null }> {
  const archivos: Archivo[] = [];
  let despues = "";
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const { data, error } = await intentar(() => consultas.archivosDelDueno(usuario, despues));
    if (error) return { archivos, error };
    const lote = data ?? [];
    if (lote.length === 0) return { archivos, error: null };
    for (const f of lote) archivos.push({ bucket: f.bucket, ruta: f.ruta });
    const ultimo = lote[lote.length - 1];
    const siguiente = `${ultimo.bucket}/${ultimo.ruta}`;
    if (siguiente === despues) return { archivos, error: { message: "el cursor no avanza" } };
    despues = siguiente;
  }
  return { archivos, error: { message: "demasiadas paginas" } };
}

/**
 * Lo que hay que saber ANTES de delete_user_data. Nunca lanza por una lectura
 * fallida: sigue con las demas y devuelve el fallo para anotarlo.
 */
export async function recolectar(
  consultas: Consultas,
  usuario: string,
): Promise<{ datos: DatosPrevios; fallos: FilaPendiente[] }> {
  if (!esUuid(usuario)) throw new Error("recolectar: usuario invalido");
  const fallos: FilaPendiente[] = [];
  const leer = async <T>(
    que: string,
    donde: { bucket: string; path: string },
    fn: (desde: number, hasta: number) => PromiseLike<Resultado<readonly T[]>>,
  ): Promise<T[]> => {
    const { filas, error } = await leerPaginado(fn);
    if (error) fallos.push({ ...donde, motivo: `no se pudieron leer ${que}: ${error.message}` });
    return filas;
  };

  const chats = await leer("los chats", { bucket: "chat-media", path: `{chat}/${usuario}/` }, (d, h) =>
    consultas.chats(usuario, d, h),
  );
  const ventas = await leer("las ventas", { bucket: "review-media", path: "{venta}/" }, (d, h) =>
    consultas.ventas(usuario, d, h),
  );
  const membresias = await leer("las membresias", { bucket: "community-media", path: `{comunidad}/${usuario}/` }, (d, h) =>
    consultas.membresias(usuario, d, h),
  );
  const propias = await leer("las comunidades propias", { bucket: "community-photos", path: `{comunidad}/${usuario}/` }, (d, h) =>
    consultas.comunidadesPropias(usuario, d, h),
  );
  const publicaciones = await leer("las publicaciones", { bucket: "community-media", path: "{comunidad}/{autor}/" }, (d, h) =>
    consultas.publicaciones(usuario, d, h),
  );

  const comentarios: ComentarioAjeno[] = [];
  const padres = publicaciones.map((p) => p.id).filter(esUuid);
  for (const lote of trozos(padres, LOTE_IDS)) {
    comentarios.push(
      ...(await leer("los comentarios", { bucket: "community-media", path: "{comunidad}/{autor}/" }, (d, h) =>
        consultas.comentariosAjenos(usuario, lote, d, h),
      )),
    );
  }

  const comunidades = [...new Set([...membresias.map((m) => m.community_id), ...propias.map((c) => c.id)])];
  return {
    datos: { chats: chats.map((c) => c.id), ventas, comunidades, comentarios },
    fallos,
  };
}

/**
 * Que chats, ventas y comentarios siguen en la base despues de
 * delete_user_data. Si no se puede saber, se dan TODOS por vivos: lo de la
 * otra parte nunca se borra a ciegas.
 */
export async function supervivientes(
  consultas: Consultas,
  datos: DatosPrevios,
): Promise<{ siguen: Supervivientes; fallos: FilaPendiente[] }> {
  const fallos: FilaPendiente[] = [];
  const vivos = async (tabla: TablaConId, ids: readonly string[], donde: { bucket: string; path: string }) => {
    const unicos = [...new Set(ids.filter(esUuid))];
    const encontrados = new Set<string>();
    for (const lote of trozos(unicos, LOTE_IDS)) {
      const { data, error } = await intentar(() => consultas.existentes(tabla, lote));
      if (error) {
        fallos.push({
          ...donde,
          motivo: `no se pudo comprobar que quedo en ${tabla}, no se borro nada de la otra parte: ${error.message}`,
        });
        return new Set(unicos);
      }
      for (const fila of data ?? []) encontrados.add(fila.id);
    }
    return encontrados;
  };

  const chats = await vivos("chats", datos.chats, { bucket: "chat-media", path: "{chat}/" });
  const ventas = await vivos("sale_confirmations", datos.ventas.map((v) => v.id), { bucket: "review-media", path: "{venta}/" });
  const comentarios = await vivos("community_posts", datos.comentarios.map((c) => c.id), {
    bucket: "community-media",
    path: "{comunidad}/{autor}/",
  });
  return { siguen: { chats, ventas, comentarios }, fallos };
}

async function anotarTodo(consultas: Consultas, usuario: string, filas: readonly FilaPendiente[]): Promise<boolean> {
  let bien = true;
  for (const lote of trozos(filas, LOTE_ANOTAR)) {
    const { error } = await intentar(() =>
      consultas.anotar(
        usuario,
        lote.map((f) => ({ ...f, motivo: f.motivo.slice(0, 500) })),
      ),
    );
    if (error) bien = false;
  }
  return bien;
}

/** Una fila por bucket y ruta: la primera razon es la que cuenta. */
function sinRepetir(filas: readonly FilaPendiente[]): FilaPendiente[] {
  const unicas = new Map<string, FilaPendiente>();
  for (const f of filas) {
    const clave = `${f.bucket}/${f.path}`;
    if (!unicas.has(clave)) unicas.set(clave, f);
  }
  return [...unicas.values()];
}

/**
 * Borra de storage todo lo de la cuenta, y lo que la otra parte deja sin uso
 * al irse los chats, las ventas y las publicaciones de la cuenta. Se llama
 * DESPUES de delete_user_data, con lo que recolectar() leyo antes.
 */
export async function borrarArchivosDeLaCuenta(args: {
  almacen: Almacen;
  consultas: Consultas;
  usuario: string;
  previos: { datos: DatosPrevios; fallos: readonly FilaPendiente[] };
}): Promise<ResumenBarrido> {
  const { almacen, consultas, usuario, previos } = args;
  if (!esUuid(usuario)) throw new Error("borrarArchivosDeLaCuenta: usuario invalido");

  const pendientes: FilaPendiente[] = [...previos.fallos];
  let borrados = 0;
  const sumar = (b: Barrido) => {
    borrados += b.borrados;
    pendientes.push(...b.pendientes);
  };

  const { siguen, fallos } = await supervivientes(consultas, previos.datos);
  pendientes.push(...fallos);
  const plan = planDeBarrido(usuario, previos.datos, siguen);

  // b. Todo lo que subio la cuenta, este donde este.
  const porDueno = { bucket: "*", path: `owner:${usuario}` };
  const propios = await archivosDelDueno(consultas, usuario);
  if (propios.error) pendientes.push({ ...porDueno, motivo: `archivos_de_la_cuenta: ${propios.error.message}` });
  for (const [bucket, rutas] of porBucket(propios.archivos)) sumar(await borrarRutas(almacen, bucket, rutas));

  // c. Las carpetas de la convencion de cada bucket.
  await enParalelo(plan.carpetas, CARPETAS_A_LA_VEZ, async (c) => {
    sumar(await barrerCarpeta(almacen, c.bucket, c.carpeta));
  });

  // d. Imagenes sueltas de comentarios ajenos que se fueron con la publicacion.
  for (const [bucket, rutas] of porBucket(plan.archivos)) sumar(await borrarRutas(almacen, bucket, rutas));

  // e. Comprobacion final: no debe quedar nada con su dueno.
  let restantes = 0;
  let sinComprobar = propios.error !== null;
  if (!sinComprobar) {
    const quedan = await archivosDelDueno(consultas, usuario);
    if (quedan.error) {
      sinComprobar = true;
      pendientes.push({ ...porDueno, motivo: `no se pudo comprobar el final: ${quedan.error.message}` });
    } else {
      restantes = quedan.archivos.length;
      for (const a of quedan.archivos) {
        pendientes.push({ bucket: a.bucket, path: a.ruta, motivo: "sigue en storage despues del barrido" });
      }
    }
  }

  const unicas = sinRepetir(pendientes);
  const anotacionFallida = unicas.length > 0 && !(await anotarTodo(consultas, usuario, unicas));
  return {
    borrados,
    pendientes: unicas.length,
    restantes,
    sinComprobar,
    anotacionFallida,
    descartados: plan.descartados.length,
  };
}

/**
 * El proceso de video (workers/product-media) sube con la service role y puede
 * terminar uno mientras se borra la cuenta, despues del barrido. Se llama con
 * la cuenta de Auth ya borrada: su trabajo se fue con ella, y el mismo proceso
 * retira lo que suba a partir de aqui.
 */
export async function barrerVideosRezagados(args: {
  almacen: Almacen;
  consultas: Consultas;
  usuario: string;
}): Promise<Pick<ResumenBarrido, "borrados" | "pendientes" | "anotacionFallida">> {
  const { almacen, consultas, usuario } = args;
  if (!esUuid(usuario)) throw new Error("barrerVideosRezagados: usuario invalido");
  const barridos = [
    await barrerCarpeta(almacen, "product-media", usuario),
    await barrerCarpeta(almacen, "media-processing", usuario),
  ];
  const pendientes = barridos.flatMap((b) => b.pendientes);
  return {
    borrados: barridos.reduce((suma, b) => suma + b.borrados, 0),
    pendientes: pendientes.length,
    anotacionFallida: pendientes.length > 0 && !(await anotarTodo(consultas, usuario, pendientes)),
  };
}
