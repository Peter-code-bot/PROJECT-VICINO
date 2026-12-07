// supabase/functions/delete-account/rutas.ts
//
// Que carpetas y archivos de storage le tocan a una cuenta que se borra.
//
// Modulo PURO: sin red ni imports remotos, para que lo usen Deno (index.ts) y
// node (scripts/test-delete-account-rutas.ts) por igual.
//
// Por que existe: el barrido original solo miraba {usuario}/ en cuatro
// buckets, y ni las fotos de resena (que el formulario guarda en
// {usuario}/{venta}/ y antes en {venta}/) ni las de chat ({chat}/{usuario}/)
// estaban ahi. Cada convencion queda ahora escrita en BUCKETS, y una prueba de
// contrato obliga a declarar aqui todo bucket que cree una migracion o que use
// el codigo.

/** uuid en minusculas, como lo escribe Postgres (uuid::text) y como va en las rutas. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Largo maximo de una ruta de imagen de comunidad: comunidades_limite('ruta_imagen_caracteres'). */
const LARGO_MAX_RUTA = 512;

export interface InfoBucket {
  /** Guarda lo de cada persona en una carpeta {usuario}/ en la raiz. */
  readonly carpetaDeUsuario: boolean;
  /** Donde va cada cosa, para quien lea esto despues. */
  readonly rutas: string;
}

/**
 * Todos los buckets del proyecto. Ademas de estas carpetas, delete-account
 * borra todo objeto cuyo dueno sea la cuenta (archivos_de_la_cuenta), este
 * donde este: asi caen las fotos viejas de product-media/temp/.
 */
export const BUCKETS: Readonly<Record<string, InfoBucket>> = {
  "avatars": {
    carpetaDeUsuario: true,
    rutas: "{usuario}/avatar-{ts}.jpg",
  },
  "product-media": {
    carpetaDeUsuario: true,
    rutas:
      "{usuario}/{uuid}.{ext} y {uuid}_thumb.jpg; {usuario}/solicitudes-{op}.{ext}; " +
      "{usuario}/processed/{id}.mp4 y _thumb.jpg (los sube el worker, sin dueno); " +
      "temp/{ts}-{i}.{ext} hasta abril de 2026 (solo se encuentran por dueno)",
  },
  "media-processing": {
    carpetaDeUsuario: true,
    rutas: "{usuario}/{job}/source (video original de la subida reanudable)",
  },
  "verification-documents": {
    carpetaDeUsuario: true,
    rutas: "{usuario}/{documento}",
  },
  "review-media": {
    carpetaDeUsuario: true,
    rutas: "{usuario}/{venta}/{ts}-{i}.{ext}; antes {venta}/{ts}-{i}.{ext}",
  },
  // Sin carpeta {usuario}/: aqui la primera carpeta es el id de un chat, y
  // barrer {usuario}/ entera podria llevarse fotos de otra conversacion. La
  // convencion vieja {usuario}/ tenia 0 objetos cuando se dejo
  // (20260826262000); si algo de la cuenta quedara ahi, cae por dueno.
  "chat-media": {
    carpetaDeUsuario: false,
    rutas: "{chat}/{usuario}/{uuid}.webp; antes {usuario}/ (solo se encuentra por dueno)",
  },
  "community-media": {
    carpetaDeUsuario: false,
    rutas: "{comunidad}/{usuario}/{archivo} (publicaciones y comentarios)",
  },
  "community-photos": {
    carpetaDeUsuario: false,
    rutas: "{comunidad}/{usuario}/{uuid}.webp (foto del grupo)",
  },
};

export interface Venta {
  readonly id: string;
  readonly buyer_id: string | null;
  readonly seller_id: string | null;
}

/** Comentario de OTRA persona en una publicacion de la cuenta, con sus imagenes. */
export interface ComentarioAjeno {
  readonly id: string;
  readonly community_id: string;
  readonly author_id: string;
  readonly imagenes: readonly string[] | null;
}

/** Lo que hay que leer ANTES de delete_user_data: despues esas filas ya no estan. */
export interface DatosPrevios {
  readonly chats: readonly string[];
  readonly ventas: readonly Venta[];
  readonly comunidades: readonly string[];
  readonly comentarios: readonly ComentarioAjeno[];
}

/** Ids de esas filas que siguen en la base DESPUES de delete_user_data. */
export interface Supervivientes {
  readonly chats: ReadonlySet<string>;
  readonly ventas: ReadonlySet<string>;
  readonly comentarios: ReadonlySet<string>;
}

export interface Carpeta {
  readonly bucket: string;
  /** Sin "/" al final. */
  readonly carpeta: string;
}

export interface Archivo {
  readonly bucket: string;
  readonly ruta: string;
}

export interface Plan {
  readonly carpetas: readonly Carpeta[];
  readonly archivos: readonly Archivo[];
  /** Por que se ignoro cada entrada rara. Sin ids ni rutas: van al log. */
  readonly descartados: readonly string[];
}

const esUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/**
 * Una carpeta que se puede barrer entera: uno o dos uuid separados por "/".
 * Nunca la raiz (que se llevaria los archivos de todos), nunca "..".
 */
export function esCarpetaSegura(carpeta: string): boolean {
  if (typeof carpeta !== "string") return false;
  const partes = carpeta.split("/");
  return partes.length <= 2 && partes.every((p) => UUID_RE.test(p));
}

/** Una imagen de comentario es de su autor solo si cuelga directo de {comunidad}/{autor}/. */
function esImagenDe(ruta: unknown, prefijo: string): ruta is string {
  if (typeof ruta !== "string" || ruta.length > LARGO_MAX_RUTA || !ruta.startsWith(prefijo)) return false;
  const archivo = ruta.slice(prefijo.length);
  return archivo !== "" && archivo !== "." && archivo !== ".." && !archivo.includes("/");
}

/**
 * Las carpetas y los archivos que hay que borrar.
 *
 * Lo de la cuenta: su carpeta {usuario}/ en cada bucket que la usa, sus
 * carpetas {chat}/{usuario}/ y {comunidad}/{usuario}/.
 *
 * Lo de la otra parte que se queda sin nada que lo use, porque delete_user_data
 * borro la fila que lo sostenia (decision anotada para Pedro en el PR):
 *   - el chat entero ({chat}/), si el chat ya no existe: sus mensajes, los de
 *     las dos partes, se fueron con el;
 *   - las fotos de resena de la venta ({venta}/ y {otra}/{venta}/), si la venta
 *     ya no existe: sus resenas se borran en cascada;
 *   - las imagenes de los comentarios de otras personas en publicaciones de la
 *     cuenta, si el comentario ya no existe (cascada desde la publicacion).
 * Si la fila sigue, lo de la otra parte no se toca.
 *
 * Un id que no es uuid se descarta: en una ruta podria apuntar a otra carpeta.
 * Con un usuario invalido no hay plan: lanza.
 */
export function planDeBarrido(usuario: string, previos: DatosPrevios, siguen: Supervivientes): Plan {
  if (!esUuid(usuario)) throw new Error("planDeBarrido: usuario invalido");

  const carpetas = new Map<string, Carpeta>();
  const archivos = new Map<string, Archivo>();
  const descartados: string[] = [];
  const carpeta = (bucket: string, ...partes: string[]) => {
    const c = partes.join("/");
    carpetas.set(`${bucket}/${c}`, { bucket, carpeta: c });
  };

  for (const [bucket, info] of Object.entries(BUCKETS)) {
    if (info.carpetaDeUsuario) carpeta(bucket, usuario);
  }

  for (const chat of previos.chats) {
    if (!esUuid(chat)) {
      descartados.push("chat con id invalido");
      continue;
    }
    if (siguen.chats.has(chat)) carpeta("chat-media", chat, usuario);
    else carpeta("chat-media", chat);
  }

  for (const venta of previos.ventas) {
    if (!esUuid(venta.id)) {
      descartados.push("venta con id invalido");
      continue;
    }
    if (siguen.ventas.has(venta.id)) continue;
    carpeta("review-media", venta.id);
    for (const parte of [venta.buyer_id, venta.seller_id]) {
      if (parte === null || parte === usuario) continue;
      if (!esUuid(parte)) {
        descartados.push("venta con una parte invalida");
        continue;
      }
      carpeta("review-media", parte, venta.id);
    }
  }

  for (const comunidad of previos.comunidades) {
    if (!esUuid(comunidad)) {
      descartados.push("comunidad con id invalido");
      continue;
    }
    carpeta("community-media", comunidad, usuario);
    carpeta("community-photos", comunidad, usuario);
  }

  for (const c of previos.comentarios) {
    if (!esUuid(c.id) || !esUuid(c.community_id) || !esUuid(c.author_id)) {
      descartados.push("comentario con id invalido");
      continue;
    }
    if (c.author_id === usuario || siguen.comentarios.has(c.id)) continue;
    const prefijo = `${c.community_id}/${c.author_id}/`;
    for (const ruta of c.imagenes ?? []) {
      if (!esImagenDe(ruta, prefijo)) {
        descartados.push("imagen de comentario fuera de la carpeta de su autor");
        continue;
      }
      archivos.set(`community-media/${ruta}`, { bucket: "community-media", ruta });
    }
  }

  // Una carpeta dentro de otra del mismo bucket sobra: la de fuera ya la barre.
  const todas = [...carpetas.values()];
  const sinAnidadas = todas.filter(
    (c) => !todas.some((o) => o !== c && o.bucket === c.bucket && c.carpeta.startsWith(`${o.carpeta}/`)),
  );

  return { carpetas: sinAnidadas, archivos: [...archivos.values()], descartados };
}
