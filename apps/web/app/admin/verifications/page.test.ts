/**
 * Cada tarjeta decide con lo que ensena: el tipo de documento, la universidad y, de cada
 * foto, la ruta guardada y la version del archivo. La que no se pudo ensenar o comprobar
 * va sin version.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { approveVerificationSchema, type FotosMostradas } from "@vicino/shared";
import { buscarElementos, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

const ADMIN = "00000000-0000-4000-8000-000000000001";
const VENDEDOR = "00000000-0000-4000-8000-000000000002";
const VERIFICACION = "00000000-0000-4000-8000-000000000003";
const NOMBRES = { selfie: "selfie-1", frente: "ine_front-1", reverso: "ine_back-1" };
const VERSIONES: Record<string, string> = {
  "selfie-1": "2026-12-23T18:00:00.123Z",
  "ine_front-1": "2026-12-23T18:00:01.456Z",
  "ine_back-1": "2026-12-23T18:00:02.789Z",
};
const RUTAS = {
  selfie_url: `${VENDEDOR}/${NOMBRES.selfie}`,
  ine_front_url: `${VENDEDOR}/${NOMBRES.frente}`,
  ine_back_url: `${VENDEDOR}/${NOMBRES.reverso}`,
};
const COMPLETAS: FotosMostradas = {
  selfie: { ruta: RUTAS.selfie_url, version: "2026-12-23T18:00:00.123Z" },
  frente: { ruta: RUTAS.ine_front_url, version: "2026-12-23T18:00:01.456Z" },
  reverso: { ruta: RUTAS.ine_back_url, version: "2026-12-23T18:00:02.789Z" },
  tipo: "INE",
  universidad: null,
};

const RevisarSolicitud = () => null;
const VisorDeImagenes = () => null;

interface Escena {
  /** Lo que cambia de la fila guardada. */
  fila?: Partial<Record<keyof typeof RUTAS | "document_type" | "university_name", string | null>> & { user_id?: string };
  /** Los archivos que no se pueden firmar. */
  sinFirma?: string[];
  /** Los archivos que no salen en el listado; con "todos", el listado falla. */
  sinListar?: string[] | "todos";
  /** La fecha de un archivo, escrita de otra forma. */
  fechas?: Record<string, string>;
}

/** Pinta la cola con una sola solicitud. */
async function pintarCola({ fila = {}, sinFirma = [], sinListar = [], fechas = {} }: Escena = {}) {
  const dueno = fila.user_id ?? VENDEDOR;
  const falso = crearSupabaseFalso({
    usuario: null,
    tablas: {
      seller_verification: [{
        id: VERIFICACION, user_id: dueno, status: "pending", document_type: "INE", university_name: null,
        ...RUTAS, ai_analysis_raw: null, ai_vigente: false, ai_analizado_en: null, reviewed_at: null,
        reviewer_note: null, profiles: { nombre: "Persona Sintetica", email: null }, ...fila,
      }],
    },
  });
  const storage = {
    from: (cubo: string) => {
      assert.equal(cubo, "verification-documents");
      return {
        createSignedUrl: async (ruta: string) =>
          sinFirma.some((nombre) => ruta.endsWith(`/${nombre}`))
            ? { data: null, error: new Error("sin firma") }
            : { data: { signedUrl: `https://firmadas.invalid/${ruta}` }, error: null },
        list: async (carpeta: string) => {
          assert.equal(carpeta, dueno);
          if (sinListar === "todos") return { data: null, error: new Error("almacen caido") };
          return {
            data: Object.entries(VERSIONES)
              .filter(([name]) => !sinListar.includes(name))
              .map(([name, updated_at]) => ({ name, updated_at: fechas[name] ?? updated_at })),
            error: null,
          };
        },
      };
    },
  };
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>("app/admin/verifications/page.tsx", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/auth/require-admin-page": { requireAdminPage: async () => ({ user: { id: ADMIN } }) },
      "@/lib/supabase/admin": { createAdminClient: () => ({ ...falso.cliente, storage }) },
      "@/components/admin/visor-de-imagenes": { VisorDeImagenes },
      "./revisar-solicitud": { RevisarSolicitud },
    },
  });
  return Pagina();
}

async function fotosDeLaTarjeta(escena?: Escena): Promise<FotosMostradas> {
  const [props, ...resto] = buscarElementos(await pintarCola(escena), RevisarSolicitud).map((tarjeta) => tarjeta.props);
  assert.deepEqual(resto, []);
  assert.deepEqual([props?.id, props?.userId], [VERIFICACION, VENDEDOR]);
  // Lo que arma la pagina es lo que acepta la accion.
  approveVerificationSchema.parse({ verification_id: props?.id, user_id: props?.userId, fotos: props?.fotos });
  return props?.fotos as FotosMostradas;
}

test("los botones reciben la ruta y la version de las tres fotos, haya o no nota de la IA", async () => {
  assert.deepEqual(await fotosDeLaTarjeta(), COMPLETAS);
});

test("con las fotos van el tipo de documento y la universidad que la tarjeta ensena", async () => {
  const fila = { document_type: "Credencial Universitaria", university_name: "BUAP" };
  const texto = textoDe(await pintarCola({ fila }));
  assert.ok(texto.includes(fila.document_type) && texto.includes(fila.university_name));
  assert.deepEqual(await fotosDeLaTarjeta({ fila }), {
    ...COMPLETAS, tipo: fila.document_type, universidad: fila.university_name,
  });
  assert.deepEqual(
    await fotosDeLaTarjeta({ fila: { document_type: null } }),
    { ...COMPLETAS, tipo: null },
    "va lo guardado, aunque la insignia diga INE",
  );
});

test("la tarjeta recibe las imagenes que se pudieron firmar, y nombra la que no", async () => {
  const documentos = async (escena?: Escena) =>
    buscarElementos(await pintarCola(escena), RevisarSolicitud)[0]?.props?.documentos;
  const todas = [
    { etiqueta: "Selfie", url: `https://firmadas.invalid/${RUTAS.selfie_url}` },
    { etiqueta: "Frente", url: `https://firmadas.invalid/${RUTAS.ine_front_url}` },
    { etiqueta: "Reverso", url: `https://firmadas.invalid/${RUTAS.ine_back_url}` },
  ];
  assert.deepEqual(await documentos(), todas);
  assert.deepEqual(await documentos({ sinFirma: [NOMBRES.frente] }), [todas[0], todas[2]]);
  assert.match(textoDe(await pintarCola({ sinFirma: [NOMBRES.frente] })), /Frente: no se pudo generar URL firmada/);
});

test("una ruta guardada como enlace completo viaja tal cual, con la version de su archivo", async () => {
  const base = "https://sintetico.invalid/storage/v1/object";
  const publica = `${base}/public/verification-documents`;
  const firmada = `${base}/sign/verification-documents`;
  for (const fila of [
    { selfie_url: `${publica}/${RUTAS.selfie_url}`, ine_front_url: `${firmada}/${RUTAS.ine_front_url}?token=sintetico` },
    // Con dos nombres cuenta el mismo que en la base (20261226000200).
    {
      selfie_url: `${publica}/${RUTAS.selfie_url}?de=/object/sign/verification-documents/${RUTAS.ine_back_url}`,
      ine_front_url: `${firmada}/${RUTAS.ine_back_url}?de=/object/public/verification-documents/${RUTAS.ine_front_url}`,
    },
  ]) {
    assert.deepEqual(await fotosDeLaTarjeta({ fila }), {
      ...COMPLETAS,
      selfie: { ...COMPLETAS.selfie, ruta: fila.selfie_url },
      frente: { ...COMPLETAS.frente, ruta: fila.ine_front_url },
    });
  }
});

test("la version viaja en ISO, escriba como escriba Storage la fecha", async () => {
  const fechas = {
    [NOMBRES.selfie]: "2026-12-23 12:00:00.123456-06",
    [NOMBRES.frente]: "2026-12-23T18:00:01.456789+00:00",
  };
  assert.deepEqual(await fotosDeLaTarjeta({ fechas }), COMPLETAS);
});

test("sin version va solo la foto que no se pudo ensenar o comprobar", async () => {
  const sinReverso = { ...COMPLETAS, reverso: { ...COMPLETAS.reverso, version: null } };
  assert.deepEqual(await fotosDeLaTarjeta({ sinFirma: [NOMBRES.reverso] }), sinReverso, "no se pudo firmar");
  assert.deepEqual(await fotosDeLaTarjeta({ sinListar: [NOMBRES.reverso] }), sinReverso, "no esta en el listado");

  const ajena = `${ADMIN}/${NOMBRES.reverso}`;
  assert.deepEqual(
    await fotosDeLaTarjeta({ fila: { ine_back_url: ajena } }),
    { ...COMPLETAS, reverso: { ruta: ajena, version: null } },
    "no es de su carpeta",
  );
  assert.deepEqual(
    await fotosDeLaTarjeta({ fila: { ine_back_url: null } }),
    { ...COMPLETAS, reverso: { ruta: null, version: null } },
    "no la trae",
  );
});

test("si no se pueden listar los archivos, ninguna lleva version", async () => {
  assert.deepEqual(await fotosDeLaTarjeta({ sinListar: "todos" }), {
    ...COMPLETAS,
    selfie: { ...COMPLETAS.selfie, version: null },
    frente: { ...COMPLETAS.frente, version: null },
    reverso: { ...COMPLETAS.reverso, version: null },
  });
});

test("en la solicitud propia se ven las imagenes, sin botones para decidir", async () => {
  const cola = await pintarCola({ fila: { user_id: ADMIN, selfie_url: `${ADMIN}/${NOMBRES.selfie}` } });
  assert.deepEqual(buscarElementos(cola, RevisarSolicitud), []);
  assert.deepEqual(buscarElementos(cola, VisorDeImagenes).map((visor) => visor.props), [
    { documentos: [{ etiqueta: "Selfie", url: `https://firmadas.invalid/${ADMIN}/${NOMBRES.selfie}` }] },
  ]);
});
