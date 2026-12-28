/**
 * Lo que se oculto y ya no tiene un reporte abierto no sale en ninguna cola.
 * Esta pagina lo ensena, por tipo, para poder restaurarlo. Las cuentas y los
 * mensajes son solo de un admin, igual que restaurar lo de seguridad infantil.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TipoQueSeOculta } from "../../../../lib/admin/contenido-oculto";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../../../../lib/pruebas/supabase-falso";

const QUIEN_MODERA = "00000000-0000-4000-8000-000000000001";
const UNO = "00000000-0000-4000-8000-00000000000a";
const DOS = "00000000-0000-4000-8000-00000000000b";
const TRES = "00000000-0000-4000-8000-00000000000d";
const COMUNIDAD = "00000000-0000-4000-8000-00000000000c";
const AUTOR = "00000000-0000-4000-8000-00000000000e";
const RUTA = `${COMUNIDAD}/00000000-0000-4000-8000-000000000002/foto.webp`;
const FOTO_DE_GRUPO = `${UNO}/00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000003.webp`;
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
const FOTO_DE_RESENA = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/review-media/u1/v1/1-0.jpg`;
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo sintetico" } };
const ANA = { nombre: "Ana Ruiz", user_id: "ana", es_vendedor: false, seller_type: null, nombre_negocio: null };

interface Caso {
  tabla: string;
  fila: Fila;
  /** Lo que tiene que leerse de el. */
  dice: string[];
  soloAdmin?: boolean;
}

/** Una solicitud no esta: no se oculta, se cierra. */
const CASOS: Record<TipoQueSeOculta, Caso> = {
  listing: {
    tabla: "products_services",
    fila: {
      id: UNO, titulo: "Pastel de tres leches", descripcion: "Para diez personas", estatus: "pausado",
      imagen_principal: "https://fotos.invalid/pastel.webp", creador_id: AUTOR, creador: ANA,
    },
    dice: ["Pastel de tres leches", "Para diez personas", "Ana Ruiz", "pausado", "https://fotos.invalid/pastel.webp"],
  },
  user: {
    tabla: "profiles",
    fila: { ...ANA, id: UNO, username: "anita", created_at: "2026-01-01T00:00:00Z" },
    dice: ["Ana Ruiz", "@anita"],
    soloAdmin: true,
  },
  message: {
    tabla: "messages",
    fila: { id: UNO, texto: "Te veo en el centro", attachments: [{ path: RUTA, tipo: "image" }], autor_id: AUTOR, autor: ANA },
    dice: ["Te veo en el centro", "Ana Ruiz", `https://firmadas.invalid/${RUTA}`],
    soloAdmin: true,
  },
  review: {
    tabla: "reviews",
    fila: {
      id: UNO, rating: 2, comentario: "Llego tarde", reviewer_id: AUTOR, reviewer: ANA,
      reviewed: { ...ANA, nombre: "Beto Paz" }, fotos: [null, "https://otro.invalid/a.jpg", FOTO_DE_RESENA],
    },
    dice: ["Llego tarde", "Ana Ruiz", "Beto Paz", "2 de 5", FOTO_DE_RESENA],
  },
  community_post: {
    tabla: "community_posts",
    fila: {
      id: UNO, cuerpo: "Se vende todo", imagenes: [RUTA], parent_post_id: null, author_id: AUTOR, autor: ANA,
      comunidad: { nombre: "Cholula corre" },
    },
    dice: ["Se vende todo", "Ana Ruiz", "Cholula corre", `https://firmadas.invalid/${RUTA}`],
  },
  community_event: {
    tabla: "community_events",
    fila: {
      id: UNO, post_id: DOS, titulo: "Carrera nocturna", descripcion: "Cinco kilometros", foto_path: RUTA,
      inicia_at: "2027-01-10T02:00:00Z", termina_at: null, creado_por: AUTOR, creador: ANA,
      comunidad: { nombre: "Cholula corre" },
    },
    dice: ["Carrera nocturna", "Cinco kilometros", "Ana Ruiz", "Cholula corre", `https://firmadas.invalid/${RUTA}`],
  },
  community: {
    tabla: "communities",
    fila: {
      id: UNO, nombre: "Cholula corre", descripcion: "Salimos los domingos", foto_path: FOTO_DE_GRUPO, owner_id: AUTOR,
      administra: ANA, archived_at: null,
    },
    dice: ["Cholula corre", "Salimos los domingos", "Ana Ruiz", `https://firmadas.invalid/${FOTO_DE_GRUPO}`],
  },
};
const TIPOS = Object.keys(CASOS) as TipoQueSeOculta[];

const reporte = (target_id: string, cambios: Fila = {}): Fila => ({
  target_id, reason: "spam", status: "resolved", reviewed_at: "2026-12-21T18:00:00Z", ...cambios,
});

interface Escena {
  rol?: "admin" | "moderator";
  /** Lo oculto, por tabla. */
  ocultos?: Record<string, Fila[]>;
  reportes?: Fila[];
  /** Lo reportado por seguridad infantil. */
  infantiles?: string[];
  /** Las publicaciones de comunidad que ya se eliminaron y se conservan. */
  conservadas?: string[] | RespuestaFalsa;
  /** Las cuentas de demo, del equipo y de prueba. */
  internas?: string[];
  fallan?: string[];
  /** Lo que falla solo con el cliente de servidor. */
  fallanEnElServidor?: string[];
  /** Se leen los cerrados, pero no si queda alguno abierto. */
  sinSaberSiHayAbiertos?: boolean;
  sinFirmas?: boolean;
}

async function abrir({
  rol = "admin", ocultos = {}, reportes = [reporte(UNO)], infantiles = [], conservadas = [], internas = [], fallan = [],
  fallanEnElServidor = [], sinFirmas = false, sinSaberSiHayAbiertos = false,
}: Escena = {}) {
  const cliente = (usuario: { id: string } | null, tablas: Record<string, Fila[]>, rotas = fallan) => {
    const firmadas: string[] = [];
    const falso = crearSupabaseFalso({
      usuario, tablas, errores: Object.fromEntries(rotas.map((tabla) => [tabla, FALLO])),
      alPedir: ({ url }) => {
        if (new URL(url).searchParams.get("eliminada_at") !== "not.is.null") return undefined;
        return Array.isArray(conservadas) ? { status: 200, body: conservadas.map((id) => ({ id })) } : conservadas;
      },
    });
    const storage = {
      from: () => ({
        createSignedUrls: async (rutas: string[]) => {
          firmadas.push(...rutas);
          if (sinFirmas) return { data: null, error: new Error("almacen caido") };
          return { data: rutas.map((path) => ({ path, signedUrl: `https://firmadas.invalid/${path}` })), error: null };
        },
      }),
    };
    return { cliente: { ...falso.cliente, storage }, peticiones: falso.peticiones, firmadas };
  };
  // community_events no se puede leer con ninguna sesion, y communities solo lo suyo: los tiene el servidor.
  const sesion = cliente({ id: QUIEN_MODERA }, {
    user_roles: [{ role: rol }], reports: reportes, ...ocultos, community_events: [], communities: [],
  });
  const servidor = cliente(null, {
    reports: infantiles.map((target_id) => ({ target_id })), community_events: ocultos.community_events ?? [],
    communities: ocultos.communities ?? [], cuentas_internas: internas.map((user_id) => ({ user_id, tipo: "sintetica" })),
  }, [...fallan, ...fallanEnElServidor]);
  if (sinSaberSiHayAbiertos) {
    const roto = crearSupabaseFalso({ usuario: null, errores: { reports: FALLO } }).cliente;
    const { from } = sesion.cliente;
    sesion.cliente.from = ((tabla: string) => {
      const consulta = from(tabla);
      const select = consulta.select.bind(consulta);
      consulta.select = ((columnas: string) =>
        tabla === "reports" && columnas.includes("status") ? roto.from(tabla).select(columnas) : select(columnas)
      ) as typeof consulta.select;
      return consulta;
    }) as typeof from;
  }
  const sentry = sentryEspia();
  const { default: Pagina } = await cargarReal<{ default: () => Promise<ReactNode> }>(
    "app/admin/moderation/hidden/page.tsx",
    {
      aislarEntrada: {
        reales: [
          "@vicino/shared",
          "@/lib/admin/contenido-oculto",
          "@/lib/admin/publicaciones-conservadas",
          "@/lib/auth/require-admin-or-moderator-page",
        ],
      },
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => sesion.cliente },
        "@/lib/supabase/admin": { createAdminClient: () => servidor.cliente },
        "./restaurar-oculto": {
          RestaurarOculto: ({ tipo, id }: { tipo: string; id: string }) =>
            createElement("button", null, `RESTAURAR ${tipo} ${id}`),
        },
        "next/link": {
          default: ({ href, children }: { href: string; children?: ReactNode }) => createElement("a", { href }, children),
        },
      },
    },
  );
  const arbol = await Pagina();
  return {
    html: renderToStaticMarkup(arbol),
    /** Lo que la pagina le pasa a cada componente, se pinte o no. */
    arbol: inspect(arbol, { depth: null }),
    peticiones: [...sesion.peticiones, ...servidor.peticiones],
    firmadas: { sesion: sesion.firmadas, servidor: servidor.firmadas },
    avisados: sentry.captureException.llamadas.map(([, contexto]) => (contexto?.tags as { action: string }).action),
  };
}

for (const tipo of TIPOS) {
  const { tabla, fila, dice } = CASOS[tipo];

  test(`${tipo}: lo oculto con su reporte cerrado sale, con su motivo, y se puede restaurar`, async () => {
    const { html, peticiones, avisados } = await abrir({ ocultos: { [tabla]: [fila] } });
    for (const texto of [...dice, "Spam", `RESTAURAR ${tipo} ${UNO}`]) {
      assert.ok(html.includes(texto), `falta «${texto}» en ${html}`);
    }
    assert.doesNotMatch(html, /✅/);
    const lectura = peticiones.find(({ recurso, url }) => recurso === tabla && url.includes("&id=in."));
    assert.match(String(lectura?.url), /(is_hidden|oculto_por_moderacion)=eq\.true/);
    // Lo que borro su vendedor no lo revive nadie: no se ofrece restaurarlo.
    if (tipo === "listing") assert.match(String(lectura?.url), /estatus=neq\.eliminado/);
    assert.deepEqual(avisados, []);
  });

  test(`${tipo}: si no se puede leer, lo dice y no da la lista por vacia`, async () => {
    const otro = tipo === "review" ? CASOS.listing : CASOS.review;
    const { html, avisados } = await abrir({ ocultos: { [otro.tabla]: [otro.fila] }, fallan: [tabla] });
    assert.match(html, /role="alert"[^>]*>[^<]*No se pudo leer esta lista/);
    assert.doesNotMatch(html, /✅/);
    assert.ok(html.includes(otro.dice[0] ?? "?"), "lo demas sigue saliendo");
    assert.ok(avisados.includes(`ocultos_${tipo}@moderation`), `Sentry recibio: ${avisados.join(", ")}`);
  });
}

test("de una resena oculta solo se cargan las fotos de nuestro almacen", async () => {
  const { html } = await abrir({ ocultos: { reviews: [CASOS.review.fila] } });
  assert.equal(html.match(/<img/g)?.length, 1);
  assert.doesNotMatch(html, /otro\.invalid|Foto no disponible/);
});

test("sin poder leer los reportes no se sabe que esta cerrado: lo dice y no ofrece restaurar", async () => {
  const { html } = await abrir({ ocultos: { products_services: [CASOS.listing.fila] }, fallan: ["reports"] });
  assert.match(html, /No se pudo leer esta lista/);
  assert.doesNotMatch(html, /✅|RESTAURAR|Pastel/);
});

test("sin saber si queda un reporte abierto, lo dice y no ofrece restaurar", async () => {
  const { html, avisados } = await abrir({
    ocultos: { products_services: [CASOS.listing.fila] }, sinSaberSiHayAbiertos: true,
  });
  assert.match(html, /No se pudo leer esta lista/);
  assert.doesNotMatch(html, /✅|RESTAURAR|Pastel/);
  assert.deepEqual(avisados, ["ocultos_listing@moderation"]);
});

test("un evento y su hilo cuentan como uno: con un reporte abierto en cualquiera, ninguno sale", async () => {
  const evento = CASOS.community_event.fila;
  const hilo = { ...CASOS.community_post.fila, id: DOS };
  const ocultos = { community_events: [evento], community_posts: [hilo] };
  for (const [cerrado, abierto] of [[UNO, DOS], [DOS, UNO]] as const) {
    const { html } = await abrir({
      ocultos, reportes: [reporte(cerrado), reporte(abierto, { status: "pending", reviewed_at: null })],
    });
    assert.doesNotMatch(html, /RESTAURAR/, `el abierto es ${abierto}`);
  }

  // Los dos cerrados: salen, y cada uno con los motivos de ambos.
  const { html, peticiones } = await abrir({ ocultos, reportes: [reporte(UNO), reporte(DOS, { reason: "harassment" })] });
  for (const tipo of ["community_event", "community_post"]) assert.match(html, new RegExp(`RESTAURAR ${tipo}`));
  assert.equal(html.split("Spam").length, 3);
  assert.equal(html.split("Acoso").length, 3);
  // El cliente falso no aplica filtros: lo que se pide tiene que alcanzar a los dos.
  const pedidos = peticiones
    .filter(({ recurso }) => recurso === "reports")
    .map(({ url }) => new URL(url).searchParams)
    .filter((cada) => cada.get("select")?.includes("status"));
  assert.deepEqual(pedidos.map((cada) => cada.get("target_id")).sort(), [`in.(${DOS},${UNO})`, `in.(${UNO},${DOS})`].sort());
  assert.ok(pedidos.every((cada) => !cada.has("target_type")), "el reporte del otro es de otro tipo");

  // Sin poder leer cual es su evento, no se sabe si tiene uno abierto.
  const aCiegas = await abrir({ ocultos: { community_posts: [hilo] }, reportes: [reporte(DOS)], fallan: ["community_events"] });
  assert.match(aCiegas.html, /No se pudo leer esta lista/);
  assert.doesNotMatch(aCiegas.html, /RESTAURAR/);
});

test("solo se busca lo reportado, y lo que tiene otro reporte abierto se queda en su cola", async () => {
  const producto = (id: string, titulo: string) => ({ ...CASOS.listing.fila, id, titulo });
  const { html, peticiones } = await abrir({
    ocultos: { products_services: [producto(UNO, "Cerrado"), producto(DOS, "Con uno abierto"), producto(TRES, "En revision")] },
    reportes: [
      reporte(UNO), reporte(UNO, { status: "dismissed" }),
      reporte(DOS), reporte(DOS, { status: "pending", reviewed_at: null }),
      reporte(TRES), reporte(TRES, { status: "reviewed" }),
    ],
  });
  assert.match(html, /Cerrado/);
  assert.doesNotMatch(html, /Con uno abierto|En revision/);
  const lectura = peticiones.find(({ recurso }) => recurso === "products_services");
  assert.equal(new URL(String(lectura?.url)).searchParams.get("id"), `in.(${UNO},${DOS},${TRES})`);
});

test("parte de los ultimos reportes cerrados: lo que se oculto hoy sale aunque sea viejo", async () => {
  const { peticiones } = await abrir();
  for (const tipo of TIPOS) {
    const filtros = peticiones
      .filter(({ recurso }) => recurso === "reports")
      .map(({ url }) => new URL(url).searchParams)
      .find((cada) => cada.get("target_type") === `eq.${tipo}`);
    assert.deepEqual(
      ["status", "order", "limit"].map((filtro) => filtros?.get(filtro)),
      ["in.(resolved,dismissed)", "reviewed_at.desc.nullslast", "100"],
      tipo,
    );
  }
});

test("lo ultimo que se cerro va primero", async () => {
  const producto = (id: string, titulo: string) => ({ ...CASOS.listing.fila, id, titulo });
  const { html } = await abrir({
    ocultos: { products_services: [producto(UNO, "El de antes"), producto(DOS, "El de hoy")] },
    reportes: [
      reporte(UNO, { reviewed_at: "2026-12-10T18:00:00Z" }),
      reporte(DOS, { reviewed_at: "2026-12-01T18:00:00Z" }),
      reporte(DOS, { reviewed_at: "2026-12-22T18:00:00Z" }),
    ],
  });
  assert.ok(html.indexOf("El de hoy") < html.indexOf("El de antes"));
});

test("a un moderador no se le leen mensajes ni cuentas, y se le dice", async () => {
  const ocultos = Object.fromEntries(TIPOS.map((tipo) => [CASOS[tipo].tabla, [CASOS[tipo].fila]]));
  const { html, peticiones } = await abrir({ rol: "moderator", ocultos });
  const leidas = new Set(peticiones.map(({ recurso }) => recurso));
  for (const tipo of TIPOS) {
    const { tabla, soloAdmin = false } = CASOS[tipo];
    assert.equal(leidas.has(tabla), !soloAdmin, tabla);
    assert.equal(html.includes(`RESTAURAR ${tipo} `), !soloAdmin, tipo);
  }
  assert.match(html, /solo los ve un admin/);
  assert.doesNotMatch((await abrir({ ocultos })).html, /solo los ve un admin/);
});

for (const tipo of TIPOS.filter((cada) => cada !== "user")) {
  test(`${tipo}: lo de seguridad infantil lo ve y lo decide un admin, y sus fotos no se abren solas`, async () => {
    const { tabla, fila, dice, soloAdmin } = CASOS[tipo];
    const escena = { ocultos: { [tabla]: [fila] }, infantiles: [UNO] };
    const admin = await abrir(escena);
    for (const texto of dice) assert.ok(admin.html.includes(texto), `el admin no ve «${texto}»`);
    assert.match(admin.html, /RESTAURAR/);
    assert.doesNotMatch(admin.html, /<details[^>]* open/);
    const comun = await abrir({ ...escena, infantiles: [] });
    assert.match(comun.html, /<details[^>]* open/);
    if (soloAdmin) return;
    // Tampoco cuando no se puede saber cuales son; entonces no dice que se reporto por eso.
    const casos: Array<[Escena, RegExp]> = [
      [{}, /Hay 1 que, por seguridad infantil, solo ve y decide un admin\./],
      [{ infantiles: [], fallanEnElServidor: ["reports"] }, /No se pudo leer esta lista/],
    ];
    for (const [cambio, aviso] of casos) {
      const modera = await abrir({ ...escena, ...cambio, rol: "moderator" });
      assert.match(modera.html, aviso);
      assert.equal(/seguridad infantil/.test(modera.html), !cambio.infantiles);
      assert.doesNotMatch(modera.html, /RESTAURAR|<img|<details/);
      // Ni en la pantalla ni en lo que React manda con ella, y sus fotos ni se firman.
      for (const dato of [...dice, UNO, RUTA]) {
        assert.ok(!modera.html.includes(dato), `la pantalla trae «${dato}»`);
        assert.ok(!modera.arbol.includes(dato), `la pagina lleva «${dato}»`);
      }
      assert.deepEqual(modera.firmadas, { sesion: [], servidor: [] });
    }
  });
}

test("un moderador sigue viendo y restaurando lo demas, y se le dice cuantos no", async () => {
  const publicacion = (id: string, cuerpo: string, foto: string) => ({
    ...CASOS.community_post.fila, id, cuerpo, imagenes: [foto],
  });
  const { html, firmadas } = await abrir({
    rol: "moderator",
    ocultos: {
      community_posts: [
        publicacion(UNO, "Se vende todo", RUTA), publicacion(DOS, "Esto no", RUTA.replace("foto", "dos")),
        publicacion(TRES, "Ni esto", RUTA.replace("foto", "tres")),
      ],
    },
    reportes: [reporte(UNO), reporte(DOS), reporte(TRES)],
    infantiles: [DOS, TRES],
  });
  assert.match(html, new RegExp(`Se vende todo.*RESTAURAR community_post ${UNO}`, "s"));
  assert.doesNotMatch(html, /Esto no|Ni esto/);
  assert.match(html, /Hay 2 que, por seguridad infantil, solo ve y decide un admin\./);
  assert.deepEqual(firmadas, { sesion: [], servidor: [RUTA] });
});

test("una publicacion que ya se elimino y se conserva sale marcada y sin nada que restaurar", async () => {
  const publicacion = (id: string, cuerpo: string) => ({ ...CASOS.community_post.fila, id, cuerpo });
  const escena = {
    ocultos: { community_posts: [publicacion(UNO, "La que se conserva"), publicacion(DOS, "Solo oculta")] },
    reportes: [reporte(UNO), reporte(DOS)],
    infantiles: [UNO],
  };
  const { html, avisados } = await abrir({ ...escena, conservadas: [UNO] });
  assert.match(html, /La que se conserva/);
  assert.equal(html.split("Ya se eliminó de la comunidad").length, 2);
  assert.ok(!html.includes(`RESTAURAR community_post ${UNO}`));
  assert.ok(html.includes(`RESTAURAR community_post ${DOS}`));
  assert.deepEqual(avisados, []);

  // Sin poder saber cuales son, no se ofrece restaurar ninguna.
  const aCiegas = await abrir({ ...escena, conservadas: FALLO });
  assert.match(aCiegas.html, /No se pudo leer esta lista/);
  assert.doesNotMatch(aCiegas.html, /RESTAURAR|Solo oculta/);
  assert.deepEqual(aCiegas.avisados, ["ocultos_community_post@moderation"]);
});

for (const tipo of TIPOS) {
  test(`${tipo}: lo de una cuenta interna no sale, porque se oculto a proposito`, async () => {
    const { tabla, fila, dice } = CASOS[tipo];
    const escena = { ocultos: { [tabla]: [fila] }, internas: [tipo === "user" ? UNO : AUTOR] };
    const { html, avisados } = await abrir(escena);
    assert.match(html, /✅/);
    assert.deepEqual(avisados, []);
    // Sin poder leer cuales son no se sabe que se puede restaurar: lo dice, como en las demas lecturas.
    const aCiegas = await abrir({ ...escena, fallanEnElServidor: ["cuentas_internas"] });
    assert.match(aCiegas.html, /No se pudo leer esta lista/);
    assert.doesNotMatch(aCiegas.html, /✅|RESTAURAR/);
    assert.ok(!aCiegas.html.includes(dice[0] ?? "?"));
    assert.deepEqual(aCiegas.avisados, ["admin.cuentas_internas"]);
  });
}

test("la foto que no se pudo firmar se anuncia, y solo se firma lo que sale", async () => {
  const publicacion = (id: string, foto: string) => ({ ...CASOS.community_post.fila, id, imagenes: [foto] });
  const ajena = RUTA.replace("foto", "ajena");
  const ocultos = { community_posts: [publicacion(UNO, RUTA), publicacion(DOS, ajena)] };
  const reportes = [reporte(UNO), reporte(DOS), reporte(DOS, { status: "pending" })];
  const { html, firmadas, avisados } = await abrir({ ocultos, reportes, sinFirmas: true });
  assert.match(html, /Foto no disponible/);
  assert.deepEqual(avisados, ["ocultos_community_post@moderation"]);
  // Con el cliente de servidor: a quien modera, su sesion no le firma lo de una comunidad privada.
  assert.deepEqual(firmadas, { sesion: [], servidor: [RUTA] });
});

test("sin nada oculto lo dice, y con cien reportes o mas no promete que sea todo", async () => {
  assert.match((await abrir({ reportes: [] })).html, /✅/);
  // Los dos reportes del mismo producto cuentan una vez: ya no esta oculto y no hay nada mas.
  assert.match((await abrir({ reportes: [reporte(UNO), reporte(UNO)] })).html, /✅/);
  const llena = await abrir({ reportes: Array.from({ length: 100 }, () => reporte(UNO)) });
  assert.doesNotMatch(llena.html, /✅/);
  assert.match(llena.html, /Aquí solo sale lo de los últimos 100 reportes cerrados/);
});
