/**
 * delete-account: que carpetas y archivos de storage le tocan a una cuenta
 * que se borra. Es el modulo puro (sin red), asi que aqui se prueba la regla
 * entera: cada convencion de ruta de cada bucket, la vieja y la nueva, y lo
 * que se queda sin dueno cuando delete_user_data borra un chat, una venta o
 * una publicacion con comentarios de otras personas.
 *
 * Al final van los contratos: todo bucket que crea una migracion o que usa el
 * codigo tiene que estar declarado en BUCKETS, y cada llamada que sube
 * archivos, con su ruta, en SUBIDAS, que el plan tiene que cubrir. Un bucket
 * o una ruta que nadie declara es exactamente como se quedaron sin barrer las
 * fotos de chat y las de resenas.
 *
 *   pnpm exec tsx --test scripts/test-delete-account-rutas.ts
 */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUCKETS,
  esCarpetaSegura,
  planDeBarrido,
  type DatosPrevios,
  type Plan,
  type Supervivientes,
} from "../supabase/functions/delete-account/rutas.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

// La cuenta que se borra y las demas. Todo inventado.
const U = "11111111-1111-4111-8111-111111111111";
const OTRA = "22222222-2222-4222-8222-222222222222";
const TERCERA = "33333333-3333-4333-8333-333333333333";
const CHAT_IDO = "44444444-4444-4444-8444-444444444444";
const CHAT_VIVO = "55555555-5555-4555-8555-555555555555";
const VENTA_IDA = "66666666-6666-4666-8666-666666666666";
const VENTA_VIVA = "77777777-7777-4777-8777-777777777777";
const COMUNIDAD = "88888888-8888-4888-8888-888888888888";
const OTRA_COMUNIDAD = "99999999-9999-4999-8999-999999999999";
const COMENTARIO_IDO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMENTARIO_VIVO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
// Con letras: en mayusculas deja de ser un uuid valido.
const CON_LETRAS = "abcdefab-cdef-4abc-8def-abcdefabcdef";

const NADA: DatosPrevios = { chats: [], ventas: [], comunidades: [], comentarios: [] };
const NADA_SIGUE: Supervivientes = { chats: new Set(), ventas: new Set(), comentarios: new Set() };

const carpetas = (plan: Plan) => plan.carpetas.map((c) => `${c.bucket}/${c.carpeta}/`).sort();
const archivos = (plan: Plan) => plan.archivos.map((a) => `${a.bucket}/${a.ruta}`).sort();

// chat-media no esta: su primera carpeta es un chat (ver la prueba de abajo).
const PROPIAS = [
  `avatars/${U}/`,
  `media-processing/${U}/`,
  `product-media/${U}/`,
  `review-media/${U}/`,
  `verification-documents/${U}/`,
];

test("sin nada mas: la carpeta {usuario}/ de cada bucket que la usa, y nada fuera de ella", () => {
  const plan = planDeBarrido(U, NADA, NADA_SIGUE);
  assert.deepEqual(carpetas(plan), PROPIAS);
  assert.deepEqual(plan.archivos, []);
  assert.deepEqual(plan.descartados, []);
});

test("un usuario que no es un uuid en minusculas no produce plan: lanza", () => {
  // Una carpeta vacia listaria la raiz del bucket y la recursion se llevaria
  // los archivos de TODOS. Por eso no se tolera, se corta.
  for (const malo of ["", " ", "..", ".", "a/b", `${U}/`, `/${U}`, `${U}/x`, CON_LETRAS.toUpperCase(), `${U} `]) {
    assert.throws(() => planDeBarrido(malo, NADA, NADA_SIGUE), /usuario/, JSON.stringify(malo));
  }
  for (const malo of [null, undefined, 42, {}]) {
    assert.throws(() => planDeBarrido(malo as unknown as string, NADA, NADA_SIGUE), /usuario/);
  }
});

test("chat que desaparecio: su carpeta entera, con las fotos de las dos partes", () => {
  const plan = planDeBarrido(U, { ...NADA, chats: [CHAT_IDO] }, NADA_SIGUE);
  assert.deepEqual(carpetas(plan), [...PROPIAS, `chat-media/${CHAT_IDO}/`].sort());
});

test("chat que sigue vivo: solo las fotos de la cuenta, nunca las de la otra parte", () => {
  const plan = planDeBarrido(U, { ...NADA, chats: [CHAT_VIVO] }, { ...NADA_SIGUE, chats: new Set([CHAT_VIVO]) });
  assert.deepEqual(carpetas(plan), [...PROPIAS, `chat-media/${CHAT_VIVO}/${U}/`].sort());
});

test("chat-media nunca barre {usuario}/ entera: ahi la primera carpeta es un chat, que puede ser ajeno", () => {
  // Si una conversacion de otras dos personas tuviera el mismo id que la
  // cuenta, sus fotos vivirian en chat-media/{U}/{otra}/ y no serian suyas.
  const sinChats = planDeBarrido(U, NADA, NADA_SIGUE);
  assert.deepEqual(carpetas(sinChats).filter((c) => c.startsWith("chat-media/")), []);
  // Si la cuenta si es parte de ese chat y sigue vivo: solo su carpeta dentro de el.
  const vivo = planDeBarrido(U, { ...NADA, chats: [U] }, { ...NADA_SIGUE, chats: new Set([U]) });
  assert.deepEqual(carpetas(vivo).filter((c) => c.startsWith("chat-media/")), [`chat-media/${U}/${U}/`]);
});

test("venta que desaparecio: la carpeta vieja {venta}/ y la de la otra parte {otra}/{venta}/", () => {
  const plan = planDeBarrido(
    U,
    { ...NADA, ventas: [{ id: VENTA_IDA, buyer_id: OTRA, seller_id: U }] },
    NADA_SIGUE,
  );
  // La de la propia cuenta ({U}/{venta}/) ya va dentro de review-media/{U}/.
  assert.deepEqual(
    carpetas(plan),
    [...PROPIAS, `review-media/${VENTA_IDA}/`, `review-media/${OTRA}/${VENTA_IDA}/`].sort(),
  );
});

test("venta que sigue viva: no se toca nada de la otra parte", () => {
  const plan = planDeBarrido(
    U,
    { ...NADA, ventas: [{ id: VENTA_VIVA, buyer_id: U, seller_id: OTRA }] },
    { ...NADA_SIGUE, ventas: new Set([VENTA_VIVA]) },
  );
  assert.deepEqual(carpetas(plan), PROPIAS);
});

test("venta con la otra parte ya borrada (null): solo la carpeta vieja", () => {
  const plan = planDeBarrido(U, { ...NADA, ventas: [{ id: VENTA_IDA, buyer_id: null, seller_id: U }] }, NADA_SIGUE);
  assert.deepEqual(carpetas(plan), [...PROPIAS, `review-media/${VENTA_IDA}/`].sort());
});

test("comunidades: {comunidad}/{usuario}/ en community-media y en community-photos", () => {
  const plan = planDeBarrido(U, { ...NADA, comunidades: [COMUNIDAD, OTRA_COMUNIDAD] }, NADA_SIGUE);
  assert.deepEqual(
    carpetas(plan),
    [
      ...PROPIAS,
      `community-media/${COMUNIDAD}/${U}/`,
      `community-media/${OTRA_COMUNIDAD}/${U}/`,
      `community-photos/${COMUNIDAD}/${U}/`,
      `community-photos/${OTRA_COMUNIDAD}/${U}/`,
    ].sort(),
  );
});

test("comentarios de otras personas que se fueron con la publicacion: solo sus imagenes", () => {
  const plan = planDeBarrido(
    U,
    {
      ...NADA,
      comentarios: [
        {
          id: COMENTARIO_IDO,
          community_id: COMUNIDAD,
          author_id: OTRA,
          imagenes: [`${COMUNIDAD}/${OTRA}/uno.webp`, `${COMUNIDAD}/${OTRA}/dos.webp`],
        },
      ],
    },
    NADA_SIGUE,
  );
  assert.deepEqual(carpetas(plan), PROPIAS, "no barre la carpeta de la otra persona");
  assert.deepEqual(archivos(plan), [
    `community-media/${COMUNIDAD}/${OTRA}/dos.webp`,
    `community-media/${COMUNIDAD}/${OTRA}/uno.webp`,
  ]);
});

test("comentario que sigue vivo: sus imagenes no se tocan", () => {
  const plan = planDeBarrido(
    U,
    {
      ...NADA,
      comentarios: [
        { id: COMENTARIO_VIVO, community_id: COMUNIDAD, author_id: OTRA, imagenes: [`${COMUNIDAD}/${OTRA}/uno.webp`] },
      ],
    },
    { ...NADA_SIGUE, comentarios: new Set([COMENTARIO_VIVO]) },
  );
  assert.deepEqual(plan.archivos, []);
});

test("una imagen de comentario solo se borra si esta en la carpeta de su autor y de su comunidad", () => {
  const malas = [
    `${COMUNIDAD}/${TERCERA}/ajena.webp`, // otra persona
    `${OTRA_COMUNIDAD}/${OTRA}/otra-comunidad.webp`, // otra comunidad
    `${COMUNIDAD}/${OTRA}/../${TERCERA}/sube.webp`, // sube de carpeta
    `${COMUNIDAD}/${OTRA}/sub/anidada.webp`, // mas niveles
    `${COMUNIDAD}/${OTRA}/`, // sin archivo
    `${COMUNIDAD}/${OTRA}/..`,
    `${COMUNIDAD}/${OTRA}/.`,
    `${COMUNIDAD}/${OTRA}`,
    "",
    `x`.repeat(600),
  ];
  const plan = planDeBarrido(
    U,
    {
      ...NADA,
      comentarios: [
        {
          id: COMENTARIO_IDO,
          community_id: COMUNIDAD,
          author_id: OTRA,
          imagenes: [...malas, `${COMUNIDAD}/${OTRA}/buena.webp`],
        },
      ],
    },
    NADA_SIGUE,
  );
  assert.deepEqual(archivos(plan), [`community-media/${COMUNIDAD}/${OTRA}/buena.webp`]);
  assert.equal(plan.descartados.length, malas.length);
});

test("un comentario de la propia cuenta no es ajeno: lo cubren sus carpetas y el barrido por dueno", () => {
  const plan = planDeBarrido(
    U,
    {
      ...NADA,
      comentarios: [
        { id: COMENTARIO_IDO, community_id: COMUNIDAD, author_id: U, imagenes: [`${COMUNIDAD}/${U}/mia.webp`] },
      ],
    },
    NADA_SIGUE,
  );
  assert.deepEqual(plan.archivos, []);
});

test("ids que no son uuid se descartan y no generan ninguna carpeta", () => {
  const raros = ["", "..", ".", "a/b", CON_LETRAS.toUpperCase(), `${CHAT_IDO}/`, " "];
  const plan = planDeBarrido(
    U,
    {
      chats: raros,
      ventas: raros.map((id) => ({ id, buyer_id: OTRA, seller_id: U })),
      comunidades: raros,
      comentarios: raros.map((id) => ({ id, community_id: COMUNIDAD, author_id: OTRA, imagenes: [`${COMUNIDAD}/${OTRA}/x.webp`] })),
    },
    NADA_SIGUE,
  );
  assert.deepEqual(carpetas(plan), PROPIAS);
  assert.deepEqual(plan.archivos, []);
  assert.equal(plan.descartados.length, raros.length * 4);

  // Lo mismo con la otra parte de una venta y con el autor o la comunidad de un comentario.
  const plan2 = planDeBarrido(
    U,
    {
      ...NADA,
      ventas: [{ id: VENTA_IDA, buyer_id: "../..", seller_id: U }],
      comentarios: [
        { id: COMENTARIO_IDO, community_id: "..", author_id: OTRA, imagenes: [`../${OTRA}/x.webp`] },
        { id: COMENTARIO_VIVO, community_id: COMUNIDAD, author_id: "", imagenes: [`${COMUNIDAD}//x.webp`] },
      ],
    },
    NADA_SIGUE,
  );
  assert.deepEqual(carpetas(plan2), [...PROPIAS, `review-media/${VENTA_IDA}/`].sort());
  assert.deepEqual(plan2.archivos, []);
});

test("no repite carpetas ni archivos, ni deja una carpeta dentro de otra", () => {
  const plan = planDeBarrido(
    U,
    {
      chats: [CHAT_IDO, CHAT_IDO],
      ventas: [
        { id: VENTA_IDA, buyer_id: OTRA, seller_id: U },
        { id: VENTA_IDA, buyer_id: OTRA, seller_id: U },
      ],
      comunidades: [COMUNIDAD, COMUNIDAD],
      comentarios: [
        { id: COMENTARIO_IDO, community_id: COMUNIDAD, author_id: OTRA, imagenes: [`${COMUNIDAD}/${OTRA}/a.webp`, `${COMUNIDAD}/${OTRA}/a.webp`] },
      ],
    },
    NADA_SIGUE,
  );
  const lista = carpetas(plan);
  assert.equal(new Set(lista).size, lista.length, "sin repetidas");
  for (const a of lista) {
    for (const b of lista) {
      if (a !== b) assert.ok(!b.startsWith(a), `${b} queda dentro de ${a}`);
    }
  }
  assert.equal(plan.archivos.length, 1);
});

test("esCarpetaSegura: solo uno o dos uuid en minusculas separados por /", () => {
  assert.equal(esCarpetaSegura(U), true);
  assert.equal(esCarpetaSegura(`${CHAT_IDO}/${U}`), true);
  for (const mala of ["", "/", "..", ".", `${U}/`, `/${U}`, `${U}/..`, `${U}/${U}/${U}`, `${U}/x`, CON_LETRAS.toUpperCase(), "temp"]) {
    assert.equal(esCarpetaSegura(mala), false, JSON.stringify(mala));
  }
});

test("el plan nunca contiene una carpeta insegura", () => {
  const plan = planDeBarrido(
    U,
    {
      chats: [CHAT_IDO, CHAT_VIVO],
      ventas: [
        { id: VENTA_IDA, buyer_id: OTRA, seller_id: U },
        { id: VENTA_VIVA, buyer_id: U, seller_id: TERCERA },
      ],
      comunidades: [COMUNIDAD],
      comentarios: [],
    },
    { chats: new Set([CHAT_VIVO]), ventas: new Set([VENTA_VIVA]), comentarios: new Set() },
  );
  for (const c of plan.carpetas) assert.ok(esCarpetaSegura(c.carpeta), c.carpeta);
  for (const c of plan.carpetas) assert.ok(c.bucket in BUCKETS, c.bucket);
});

// ---------------------------------------------------------------------------
// Contrato: ningun bucket se queda sin declarar
// ---------------------------------------------------------------------------

async function archivosBajo(dir: string, extensiones: RegExp): Promise<string[]> {
  const fuera = new Set(["node_modules", ".next", ".turbo", "dist", "build", "android", "ios"]);
  const salida: string[] = [];
  const entradas = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entradas) {
    if (fuera.has(e.name)) continue;
    const completo = path.join(dir, e.name);
    if (e.isDirectory()) salida.push(...(await archivosBajo(completo, extensiones)));
    else if (extensiones.test(e.name)) salida.push(completo);
  }
  return salida;
}

async function bucketsDeLasMigraciones(): Promise<Set<string>> {
  const dir = path.join(root, "supabase/migrations");
  const buckets = new Set<string>();
  const insert = /insert\s+into\s+storage\.buckets\s*\([^)]*\)\s*values\s*\(\s*'([a-z0-9._-]+)'/gi;
  for (const nombre of await readdir(dir)) {
    if (!nombre.endsWith(".sql")) continue;
    const sql = await readFile(path.join(dir, nombre), "utf8");
    for (const m of sql.matchAll(insert)) buckets.add(m[1]);
  }
  return buckets;
}

async function bucketsDelCodigo(): Promise<Map<string, string>> {
  const patrones = [
    // supabase.storage.from("x"), aunque el .from vaya en la linea siguiente
    /storage\s*\.\s*from\(\s*(["'`])([a-z0-9-]+)\1/g,
    // const CHAT_BUCKET = "chat-media"
    /\b[A-Z_]*BUCKET[A-Z_]*\s*=\s*(["'`])([a-z0-9-]+)\1/g,
    // subida reanudable: bucketName: "media-processing"
    /bucketName\s*:\s*(["'`])([a-z0-9-]+)\1/g,
    // worker de video: api.remove('media-processing', ...)
    /\bapi\.\w+\(\s*(["'`])([a-z0-9-]+)\1/g,
  ];
  const encontrados = new Map<string, string>();
  const dirs = ["apps/web/app", "apps/web/lib", "apps/web/components", "workers", "supabase/functions"];
  for (const d of dirs) {
    for (const archivo of await archivosBajo(path.join(root, d), /\.(ts|tsx|js|mjs|cjs)$/)) {
      if (/\.test\.|test-/.test(path.basename(archivo))) continue;
      const fuente = await readFile(archivo, "utf8");
      for (const patron of patrones) {
        for (const m of fuente.matchAll(patron)) {
          if (!encontrados.has(m[2])) encontrados.set(m[2], path.relative(root, archivo));
        }
      }
    }
  }
  return encontrados;
}

test("contrato: cada bucket que crean las migraciones esta declarado en BUCKETS, y al reves", async () => {
  const creados = await bucketsDeLasMigraciones();
  assert.ok(creados.size >= 8, `se esperaban al menos los 8 buckets de hoy, salieron ${[...creados]}`);
  for (const b of creados) {
    assert.ok(b in BUCKETS, `el bucket ${b} lo crea una migracion y delete-account no sabe donde guarda lo de cada persona`);
  }
  for (const b of Object.keys(BUCKETS)) {
    assert.ok(creados.has(b), `BUCKETS declara ${b}, que ninguna migracion crea`);
  }
});

test("contrato: cada bucket que usa el codigo esta declarado en BUCKETS", async () => {
  const usados = await bucketsDelCodigo();
  assert.ok(usados.size >= 6, `el escaner encontro muy pocos buckets: ${[...usados.keys()]}`);
  for (const [b, donde] of usados) {
    assert.ok(b in BUCKETS, `${donde} usa el bucket ${b} y delete-account no lo conoce`);
  }
});

// ---------------------------------------------------------------------------
// Contrato: cada subida de archivos esta declarada y el barrido la cubre
// ---------------------------------------------------------------------------

/**
 * Un sitio del codigo que sube archivos de una persona. Asi se quedaron sin
 * borrar los adjuntos del chat y las fotos de resena: la subida cambio de ruta
 * y el borrado de cuenta siguio barriendo la de antes. Con este contrato, si
 * una subida cambia su ruta o aparece una nueva, la prueba falla hasta que se
 * declare aqui y el plan de barrido la cubra.
 */
interface Subida {
  /** El archivo que sube. */
  readonly archivo: string;
  /**
   * La llamada que sube, copiada tal cual de `archivo`. Va una entrada por
   * llamada: si un archivo sube en dos sitios, lleva dos. Una entrada sin
   * llamada solo fija otra plantilla de una subida ya declarada.
   */
  readonly llamada?: string;
  readonly bucket: string;
  /** Como se arma la ruta, copiado tal cual del codigo. */
  readonly plantilla: string;
  /** Donde esta la plantilla, si no esta en el archivo que sube. */
  readonly plantillaEn?: string;
  /** Una ruta de la cuenta U con esa forma. */
  readonly ejemplo: string;
}

const SUBIDAS: readonly Subida[] = [
  {
    archivo: "apps/web/app/(account)/historial/review/review-form.tsx",
    llamada: ".upload(path, m.file,",
    bucket: "review-media",
    plantilla: "`${userId}/${saleConfirmationId}/${ts}-${i}.jpg`",
    ejemplo: `${U}/${VENTA_VIVA}/1712345678-0.jpg`,
  },
  {
    archivo: "apps/web/app/(marketplace)/vender/product-form.tsx",
    llamada: "bucket.upload(path, item.file,",
    bucket: "product-media",
    plantilla: "`${userId}/${crypto.randomUUID()}.${extension}`",
    ejemplo: `${U}/${CON_LETRAS}.jpg`,
  },
  {
    archivo: "apps/web/app/(marketplace)/vender/product-form.tsx",
    llamada: "bucket.upload(thumbPath, thumb,",
    bucket: "product-media",
    plantilla: 'const thumbPath = path.replace(/\\.[^.]+$/, "_thumb.jpg");',
    ejemplo: `${U}/${CON_LETRAS}_thumb.jpg`,
  },
  {
    archivo: "apps/web/app/seller/verificacion/verification-upload.tsx",
    llamada: ".upload(path, file, { contentType: file.type })",
    bucket: "verification-documents",
    plantilla: "`${userId}/${key}-${crypto.randomUUID()}`",
    ejemplo: `${U}/ine_front-${CON_LETRAS}`,
  },
  {
    archivo: "apps/web/components/profile/avatar-inline-upload.tsx",
    llamada: ".upload(path, uploadBlob,",
    bucket: "avatars",
    plantilla: "`${user.id}/avatar-${Date.now()}.jpg`",
    ejemplo: `${U}/avatar-1712345678.jpg`,
  },
  {
    archivo: "apps/web/lib/perfil/save-avatar.server.ts",
    llamada: "storage.upload(path, bytes, {",
    bucket: "avatars",
    plantilla: "`${userId}/avatar-${randomUUID()}.jpg`",
    ejemplo: `${U}/avatar-${CON_LETRAS}.jpg`,
  },
  {
    archivo: "apps/web/components/profile/avatar-with-upload.tsx",
    llamada: ".upload(path, blob, {",
    bucket: "avatars",
    plantilla: "`${userId}/avatar-${Date.now()}.jpg`",
    ejemplo: `${U}/avatar-1712345678.jpg`,
  },
  {
    archivo: "apps/web/components/solicitudes/create-request-drawer.tsx",
    llamada: '.from("product-media").upload(path, foto,',
    bucket: "product-media",
    plantilla: 'user.id + "/solicitudes-" + attempt.input.operation_id',
    ejemplo: `${U}/solicitudes-${CON_LETRAS}.jpg`,
  },
  {
    archivo: "apps/web/lib/chat/attachments.ts",
    llamada: '.upload(path, blob, { contentType: "image/webp"',
    bucket: "chat-media",
    plantilla: "`${chatId}/${userId}/${crypto.randomUUID()}.webp`",
    ejemplo: `${CHAT_VIVO}/${U}/${CON_LETRAS}.webp`,
  },
  {
    archivo: "apps/web/lib/comunidades/group-photo.ts",
    llamada: ".from(COMMUNITY_PHOTO_BUCKET).upload(path, blob,",
    bucket: "community-photos",
    plantilla: "`${communityId}/${userId}/${crypto.randomUUID()}.webp`",
    ejemplo: `${COMUNIDAD}/${U}/${CON_LETRAS}.webp`,
  },
  {
    archivo: "apps/web/lib/comunidades/media.ts",
    llamada: ".upload(ruta, blob,",
    bucket: "community-media",
    plantilla: "`${prefijoImagenesComunidad(communityId, userId)}${nuevoUuid()}.webp`",
    ejemplo: `${COMUNIDAD}/${U}/${CON_LETRAS}.webp`,
  },
  {
    archivo: "apps/web/lib/comunidades/media.ts",
    bucket: "community-media",
    plantilla: "return `${communityId}/${userId}/`;",
    ejemplo: `${COMUNIDAD}/${U}/${CON_LETRAS}.webp`,
  },
  // Subida reanudable del video original: la ruta la fija la base, con un
  // CHECK en media_processing_jobs, y el worker rechaza cualquier otra.
  {
    archivo: "apps/web/lib/media/prepare-product-video.ts",
    llamada: 'bucketName: "media-processing", objectName: path',
    bucket: "media-processing",
    plantillaEn: "supabase/migrations/20261022181937_product_media_processing.sql",
    plantilla: "check (input_path = user_id::text || '/' || id::text || '/source')",
    ejemplo: `${U}/${CON_LETRAS}/source`,
  },
  // El worker sube el video procesado y su miniatura con la clave de servicio,
  // sin dueno: solo los encuentra el barrido por carpeta.
  {
    archivo: "workers/product-media/worker.mjs",
    llamada: "api.upload('product-media', paths.output,",
    bucket: "product-media",
    plantillaEn: "workers/product-media/api.mjs",
    plantilla: "const output = `${job.user_id}/processed/${job.id}.mp4`;",
    ejemplo: `${U}/processed/${CON_LETRAS}.mp4`,
  },
  {
    archivo: "workers/product-media/worker.mjs",
    llamada: "api.upload('product-media', paths.thumb,",
    bucket: "product-media",
    plantillaEn: "workers/product-media/api.mjs",
    plantilla: "thumb: output.replace(/\\.mp4$/, '_thumb.jpg')",
    ejemplo: `${U}/processed/${CON_LETRAS}_thumb.jpg`,
  },
];

const SUBE = /\.upload\(|\.uploadToSignedUrl\(|\bbucketName\s*:/;
const SUBE_TODAS = new RegExp(SUBE.source, "g");

/** Cada archivo que sube a storage, con cuantas llamadas que suben tiene. */
async function llamadasQueSuben(): Promise<Map<string, number>> {
  const encontradas = new Map<string, number>();
  const dirs = ["apps/web/app", "apps/web/lib", "apps/web/components", "workers", "supabase/functions"];
  for (const d of dirs) {
    for (const archivo of await archivosBajo(path.join(root, d), /\.(ts|tsx|js|mjs|cjs)$/)) {
      if (/\.test\.|test-/.test(path.basename(archivo))) continue;
      const n = (await readFile(archivo, "utf8")).match(SUBE_TODAS)?.length ?? 0;
      if (n > 0) encontradas.set(path.relative(root, archivo).split(path.sep).join("/"), n);
    }
  }
  return encontradas;
}

/** Cae en alguna carpeta del plan: el barrido la borra. */
const cubre = (plan: Plan, bucket: string, ruta: string) =>
  plan.carpetas.some((c) => c.bucket === bucket && ruta.startsWith(`${c.carpeta}/`));

test("contrato: cada llamada que sube a storage esta declarada en SUBIDAS, una por una, y al reves", async () => {
  const suben = await llamadasQueSuben();
  const declaradas = new Map<string, number>();
  for (const s of SUBIDAS) {
    declaradas.set(s.archivo, (declaradas.get(s.archivo) ?? 0) + (s.llamada ? 1 : 0));
  }
  const total = [...suben.values()].reduce((a, n) => a + n, 0);
  assert.ok(suben.size >= 10 && total >= 12, `el escaner encontro muy pocas subidas: ${[...suben.keys()]}`);
  for (const [archivo, n] of suben) {
    assert.equal(
      declaradas.get(archivo) ?? 0,
      n,
      `${archivo} sube archivos en ${n} llamadas y SUBIDAS declara ${declaradas.get(archivo) ?? 0}: declara cada una con su ruta y comprueba que delete-account la borra`,
    );
  }
  for (const archivo of declaradas.keys()) {
    assert.ok(suben.has(archivo), `SUBIDAS declara ${archivo}, que ya no sube nada`);
  }
});

test("contrato: cada subida arma su ruta como dice SUBIDAS", async () => {
  for (const s of SUBIDAS) {
    assert.ok(s.bucket in BUCKETS, `${s.archivo} sube a ${s.bucket}, que BUCKETS no declara`);
    if (s.llamada !== undefined) {
      assert.ok(SUBE.test(s.llamada), `la llamada declarada de ${s.archivo} no es una subida: ${s.llamada}`);
      const codigo = await readFile(path.join(root, s.archivo), "utf8");
      assert.ok(codigo.includes(s.llamada), `${s.archivo} ya no sube con ${s.llamada}: actualiza SUBIDAS y el barrido`);
    }
    const donde = s.plantillaEn ?? s.archivo;
    const fuente = await readFile(path.join(root, donde), "utf8");
    assert.ok(
      fuente.includes(s.plantilla),
      `${donde} ya no arma la ruta de ${s.bucket} como ${s.plantilla}: actualiza SUBIDAS y el barrido`,
    );
  }
});

test("contrato: el barrido cubre la ruta de cada subida, aunque el chat, la venta y la comunidad sigan", () => {
  const plan = planDeBarrido(
    U,
    {
      chats: [CHAT_VIVO],
      ventas: [{ id: VENTA_VIVA, buyer_id: U, seller_id: OTRA }],
      comunidades: [COMUNIDAD],
      comentarios: [],
    },
    { chats: new Set([CHAT_VIVO]), ventas: new Set([VENTA_VIVA]), comentarios: new Set() },
  );
  for (const s of SUBIDAS) {
    assert.ok(cubre(plan, s.bucket, s.ejemplo), `${s.bucket}/${s.ejemplo} (${s.archivo}) no cae en ninguna carpeta del plan`);
  }
});

test("los adjuntos del chat (attachments.ts) se borran siga o no el chat; los de la otra persona, solo si el chat se fue", () => {
  const adjunto = (chat: string, autor: string) => `${chat}/${autor}/${CON_LETRAS}.webp`;
  const plan = planDeBarrido(U, { ...NADA, chats: [CHAT_VIVO, CHAT_IDO] }, { ...NADA_SIGUE, chats: new Set([CHAT_VIVO]) });
  assert.equal(cubre(plan, "chat-media", adjunto(CHAT_VIVO, U)), true);
  assert.equal(cubre(plan, "chat-media", adjunto(CHAT_IDO, U)), true);
  assert.equal(cubre(plan, "chat-media", adjunto(CHAT_IDO, OTRA)), true);
  assert.equal(cubre(plan, "chat-media", adjunto(CHAT_VIVO, OTRA)), false);
});
