/**
 * Lo que lee quien ya tiene su verificación aprobada.
 *
 * A todo el mundo le decía «Verificación aprobada automáticamente por IA», sin
 * saber quién la aprobó. La aprobación automática nace apagada
 * (VERIFICACION_APROBACION_AUTOMATICA, en app/actions/verify-document.ts).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

test("a quien ya está aprobado no le dice que lo aprobó la IA", async () => {
  const { VerificationUpload } = await cargarReal<{ VerificationUpload: ComponentType<Record<string, unknown>> }>(
    "app/seller/verificacion/verification-upload.tsx",
    {
      stubs: {
        "next/navigation": { useRouter: () => ({ refresh: espia() }) },
        "@/lib/supabase/client": { createClient: () => ({}) },
      },
      aislarEntrada: { reales: ["react", "lucide-react", "@vicino/shared", "@/lib/utils"] },
    },
  );
  const html = renderToStaticMarkup(createElement(VerificationUpload, {
    userId: "00000000-0000-4000-8000-0000000000b1",
    yaConsintio: true,
    verification: null,
    sellerVerification: { id: "fila", status: "approved" },
  }));
  assert.match(html, />Verificación aprobada<\/span>/);
});

const reposo = (ms = 5) => new Promise((seguir) => setTimeout(seguir, ms));

/** Lo que cada subida le añade a su ruta para no repetirla. */
const SUFIJO = /-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const SIN_FOTOS = { selfie_url: null, ine_front_url: null, ine_back_url: null };
const LAS_FOTOS = "selfie_url, ine_front_url, ine_back_url";
const LO_QUE_LEE = `status, ${LAS_FOTOS}`;

type Fotos = Record<keyof typeof SIN_FOTOS, string | null>;
type Solicitud = Partial<Fotos> & Record<string, unknown>;

const fotosDe = ({ selfie_url = null, ine_front_url = null, ine_back_url = null }: Partial<Fotos>): Fotos =>
  ({ selfie_url, ine_front_url, ine_back_url });

interface Escritura {
  eq: (columna: string, valor: unknown) => Escritura;
  filter: (columna: string, operador: string, valor: unknown) => Escritura;
  select: () => Promise<object>;
}

/**
 * La pantalla montada; `consentir` es lo que hace la acción del consentimiento y
 * `fila`, lo que ya trae la solicitud al abrirla (null: todavía no hay).
 *
 * `base` hace de base y de almacén. Empieza igual que la pantalla, y la prueba la
 * cambia para resolver la verificación con la pantalla abierta o para que falle.
 */
async function montar(
  status: string,
  consentir: () => Promise<object> = async () => ({ success: true }),
  fila: Solicitud | null = {},
) {
  const pintor = pintorDeCliente();
  /** De qué ranura es cada subida; la ruta completa va en `rutas`. */
  const subidas = espia<[string]>();
  const rutas: string[] = [];
  const lecturas = espia<[string, string, string]>();
  const guardados: Solicitud[] = [];
  const borradas = espia<[string[]]>();
  const refrescos = espia();
  const analisis = espia();
  const fotos = fotosDe(fila ?? {});
  const base = {
    id: (fila ? "fila" : null) as string | null,
    status: status as string | null,
    fotos,
    /** Las demás solicitudes de la persona, que esta pantalla no conoce. */
    otras: [] as object[],
    /** Las fotos que hay en el almacén. */
    almacen: Object.values(fotos).filter((ruta): ruta is string => ruta !== null),
    contestar: async (): Promise<object> => ({ data: base.id && { status: base.status, ...base.fotos }, error: null }),
    solicitudes: async (): Promise<object> => ({ data: [...(base.id ? [base.fotos] : []), ...base.otras], error: null }),
    /** Lo que pasa en la base mientras la foto sube. */
    alSubir: () => {},
    /** Lo que contesta el almacén al subir; `llegar` deja ahí la foto. */
    subir: async (llegar: () => object): Promise<object> => llegar(),
    /** Lo que tarda el almacén en retirar una foto. */
    alBorrar: async () => {},
    /** Lo que contesta el guardado; `escribir` lo hace de verdad. */
    guardar: async (escribir: () => object): Promise<object> => escribir(),
  };
  const aplicar = (id: string, datos: Solicitud) => {
    guardados.push(datos);
    base.id = id;
    base.status = String(datos.status);
    base.fotos = fotosDe({ ...base.fotos, ...datos });
    return { data: [{ id }], error: null };
  };
  const { VerificationUpload } = await cargarReal<{ VerificationUpload: (props: object) => unknown }>(
    "app/seller/verificacion/verification-upload.tsx",
    {
      stubs: {
        react: pintor.react,
        "next/navigation": { useRouter: () => ({ refresh: refrescos }) },
        "@/lib/supabase/client": {
          createClient: () => ({
            storage: {
              from: () => ({
                upload: async (ruta: string) => {
                  rutas.push(ruta);
                  subidas(ruta.replace(SUFIJO, ""));
                  base.alSubir();
                  return base.subir(() => {
                    base.almacen = [...base.almacen, ruta];
                    return { error: null };
                  });
                },
                // Como Storage: contesta solo con las que sí estaban.
                remove: async (pedidas: string[]) => {
                  borradas(pedidas);
                  await base.alBorrar();
                  const data = base.almacen.filter((ruta) => pedidas.includes(ruta)).map((name) => ({ name }));
                  base.almacen = base.almacen.filter((ruta) => !pedidas.includes(ruta));
                  return { data, error: null };
                },
                list: async (carpeta: string) => ({
                  data: base.almacen.map((ruta) => ({ name: ruta.slice(carpeta.length + 1) })),
                  error: null,
                }),
              }),
            },
            from: () => ({
              select: (columnas: string) => ({
                eq: (columna: string, valor: string) => ({
                  maybeSingle: () => { lecturas(columnas, columna, valor); return base.contestar(); },
                  then: (bien: (respuesta: object) => void, mal: (motivo: unknown) => void) => {
                    assert.deepEqual([columnas, columna, valor], [LAS_FOTOS, "user_id", "u1"]);
                    return base.solicitudes().then(bien, mal);
                  },
                }),
              }),
              update: (datos: Solicitud) => {
                const filtros = new Map<string, string>();
                const escritura: Escritura = {
                  eq: (columna, valor) => escritura.filter(columna, "eq", valor),
                  filter: (columna, operador, valor) => {
                    filtros.set(columna, `${operador}.${String(valor)}`);
                    return escritura;
                  },
                  // Como PostgREST: si la fila no casa, toca 0 y no da error. Un estado vacío
                  // solo casa con IS NULL. Y sin el id tocaría todas: aquí no se acepta.
                  select: () => base.guardar(() => {
                    const estado = base.status === null ? "is.null" : `eq.${base.status}`;
                    const casa = filtros.get("id") === `eq.${base.id}` && (filtros.get("status") ?? estado) === estado;
                    return casa ? aplicar(String(base.id), datos) : { data: [], error: null };
                  }),
                };
                return escritura;
              },
              insert: (datos: Solicitud) => ({ select: () => base.guardar(() => aplicar("nueva", datos)) }),
            }),
          }),
        },
        "@/app/actions/consentimiento": { registrarConsentimientoBiometrico: consentir },
        "@/app/actions/verify-document": {
          verifyDocument: async () => { analisis(); return { success: true, status: "pending" }; },
        },
        // El tope real espera 20 segundos.
        "@/lib/auth/con-tope": {
          esTope: () => true,
          conTope: (promesa: Promise<unknown>) =>
            Promise.race([promesa, new Promise((_, no) => { setTimeout(() => no(new Error("tope")), 20); })]),
        },
      },
      aislarEntrada: { reales: ["lucide-react", "@vicino/shared", "@/lib/utils"] },
      globales: { URL: { createObjectURL: () => "blob:x", revokeObjectURL: () => {} } },
    },
  );
  const props = {
    userId: "u1",
    yaConsintio: status !== "none",
    verification: null,
    sellerVerification: fila && { id: "fila", status, ...fila },
  };
  const { arbol, tocar } = pintor.montar(VerificationUpload, props);
  const casilla = () => buscarPorProp(arbol(), "type", "checkbox")[0]!;
  const campo = (id = "file-upload-selfie") => buscarPorProp(arbol(), "id", id)[0]!;
  return {
    leer: () => textoDe(arbol()),
    tocar,
    base,
    subidas,
    rutas,
    borradas,
    refrescos,
    analisis,
    lecturas,
    guardados,
    casilla,
    campo,
    /** Las fotos que quedan guardadas, en el orden en que llegaron. */
    enElAlmacen: () => base.almacen,
    marcar: () => (casilla().onChange as (evento: object) => Promise<void>)({ target: { checked: true } }),
    elegir: async (archivo: object = { type: "image/jpeg", size: 1000 }, id?: string) => {
      (campo(id).onChange as (evento: object) => void)({ target: { files: [archivo], value: "" } });
      await reposo();
    },
    eliminarFoto: async () => {
      (buscarPorProp(arbol(), "title", "Eliminar")[0]!.onClick as () => void)();
      await reposo();
    },
    cambiarUniversidad: async (value: string) => {
      (buscarElementos(arbol(), "select")[0]!.props!.onChange as (evento: object) => void)({ target: { value } });
      await reposo();
    },
    aviso: (textoConfirmar = "Sí, subir la foto") => buscarPorProp(arbol(), "textoConfirmar", textoConfirmar)[0] as
      | { cuerpo: string; advertenciaExtra: string; onCancelar: () => void; onConfirmar: () => Promise<void> }
      | undefined,
    /** Lo que trae router.refresh(): el servidor manda la solicitud otra vez. */
    llegaDelServidor: (nueva: object) => { props.sellerVerification = { id: "fila", status, ...nueva }; },
  };
}

type Pantalla = Awaited<ReturnType<typeof montar>>;
type Base = Pantalla["base"];

test("a quien ya está aprobado no le pide las fotos que borramos nosotros", async () => {
  const aprobada = await montar("approved");
  assert.doesNotMatch(aprobada.leer(), /Documento requerido/);
  // Sin decir que la revisamos: puede ser un documento que nunca envió.
  assert.equal(aprobada.leer().match(/Tu cuenta ya está verificada: no hace falta subirla/g)?.length, 3);
  const pendiente = await montar("pending");
  assert.equal(pendiente.leer().match(/Documento requerido/g)?.length, 3);
});

test("subir una foto con la verificación aprobada avisa antes que se pierde la insignia", async () => {
  const pantalla = await montar("approved");
  await pantalla.elegir();
  assert.deepEqual([pantalla.subidas.llamadas, pantalla.guardados], [[], []], "primero pregunta");
  assert.match(pantalla.aviso()!.cuerpo, /insignia hasta que estén las tres fotos/);
  assert.match(pantalla.aviso()!.advertenciaExtra, /volverá a revisión/);
  pantalla.aviso()!.onCancelar();
  assert.equal(pantalla.aviso(), undefined);
  assert.deepEqual([pantalla.subidas.llamadas, pantalla.guardados], [[], []], "cancelar no sube nada");

  await pantalla.elegir();
  await pantalla.aviso()!.onConfirmar();
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
  assert.equal(pantalla.guardados[0]?.status, "pending");
  assert.equal(pantalla.aviso(), undefined, "el aviso se cierra");
});

for (const id of ["file-camera-selfie", "file-upload-ine_front", "file-camera-ine_front", "file-upload-ine_back", "file-camera-ine_back"]) {
  test(`con la verificación aprobada también avisa ${id}`, async () => {
    const pantalla = await montar("approved");
    await pantalla.elegir(undefined, id);
    assert.ok(pantalla.aviso());
    assert.deepEqual(pantalla.subidas.llamadas, []);
  });
}

test("una foto que no se puede subir se rechaza sin preguntar", async () => {
  const pantalla = await montar("approved");
  await pantalla.elegir({ type: "application/pdf", size: 1000 });
  assert.equal(pantalla.aviso(), undefined);
  assert.match(pantalla.leer(), /no tiene un formato que podamos revisar/);
});

test("sin estar aprobada, la foto se sube sin preguntar", async () => {
  const pantalla = await montar("rejected");
  await pantalla.elegir();
  assert.equal(pantalla.aviso(), undefined);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
});

// Con la pantalla abierta, una verificación recién aprobada se sigue viendo «en revisión».

test("si aprueban la verificación con la pantalla abierta, subir una foto también pregunta antes", async () => {
  const pantalla = await montar("pending");
  pantalla.base.status = "approved";
  await pantalla.elegir();
  assert.deepEqual([pantalla.subidas.llamadas, pantalla.guardados], [[], []], "primero pregunta");
  assert.match(pantalla.aviso()?.advertenciaExtra ?? "", /volverá a revisión/);
  assert.match(pantalla.leer(), /Verificación aprobada/, "la pantalla enseña el estado nuevo");
  assert.deepEqual(pantalla.lecturas.llamadas, [[LO_QUE_LEE, "id", "fila"]]);

  pantalla.aviso()!.onCancelar();
  assert.equal(pantalla.campo().disabled, false, "cancelar no deja el botón trabado");
  await pantalla.elegir();
  assert.deepEqual(pantalla.subidas.llamadas, [], "vuelve a preguntar");
  await pantalla.aviso()!.onConfirmar();
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
  assert.equal(pantalla.guardados[0]?.status, "pending");

  // La insignia ya se fue: la siguiente foto no vuelve a preguntar por ella.
  await pantalla.elegir(undefined, "file-upload-ine_front");
  assert.equal(pantalla.aviso(), undefined);
  assert.equal(pantalla.subidas.llamadas.length, 2);
});

test("al llegar la solicitud del servidor, la pantalla enseña su estado y no el que había leído", async () => {
  const pantalla = await montar("pending");
  pantalla.base.status = "approved";
  await pantalla.elegir();
  assert.match(pantalla.leer(), /Verificación aprobada/);
  pantalla.llegaDelServidor({ selfie_url: "u1/selfie" });
  assert.doesNotMatch(pantalla.leer(), /Verificación aprobada/);
  assert.match(pantalla.leer(), /Falta subir: ine \(frente\), ine \(reverso\)/);
});

const conError = async () => ({ data: null, error: { message: "sintético" } });
const noContesta = () => new Promise<never>(() => {});

for (const [caso, contestar] of [
  ["da un error", conError],
  ["se corta", async () => { throw new TypeError("Failed to fetch"); }],
  ["no contesta nunca", noContesta],
  ["no encuentra la solicitud", async () => ({ data: null, error: null })],
] as const) {
  test(`si leer el estado ${caso}, la foto no se sube, lo dice y se puede repetir`, async () => {
    const pantalla = await montar("pending");
    const contestarBien = pantalla.base.contestar;
    pantalla.base.contestar = contestar;
    await pantalla.elegir();
    await reposo(30);
    assert.deepEqual([pantalla.subidas.llamadas, pantalla.guardados], [[], []], "sin saber el estado no se sube");
    assert.match(pantalla.leer(), /No pudimos comprobar cómo va tu verificación, así que no cambiamos nada/);
    assert.equal(pantalla.aviso(), undefined);
    assert.equal(pantalla.campo().disabled, false, "el botón no queda trabado");

    pantalla.base.contestar = contestarBien;
    await pantalla.elegir();
    assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
  });
}

test("la primera foto no lee nada; la segunda lee la solicitud recién creada", async () => {
  const pantalla = await montar("none", undefined, null);
  await pantalla.marcar();
  await pantalla.elegir();
  assert.deepEqual([pantalla.subidas.llamadas, pantalla.lecturas.llamadas], [[["u1/selfie"]], []]);
  await pantalla.elegir(undefined, "file-upload-ine_front");
  assert.deepEqual(pantalla.lecturas.llamadas, [[LO_QUE_LEE, "id", "nueva"]]);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"], ["u1/ine_front"]]);
});

test("las tres fotos seguidas van a la misma solicitud, y con la tercera se pide el análisis", async () => {
  const pantalla = await montar("none", undefined, null);
  await pantalla.marcar();
  for (const [ranura, analisis] of [["selfie", 0], ["ine_front", 0], ["ine_back", 1]] as const) {
    await pantalla.elegir(undefined, `file-upload-${ranura}`);
    assert.equal(pantalla.analisis.llamadas.length, analisis, ranura);
  }
  assert.deepEqual(Object.values(pantalla.base.fotos), pantalla.rutas);
  assert.deepEqual(pantalla.enElAlmacen(), pantalla.rutas, "no sobra ni falta ninguna");
  assert.match(pantalla.leer(), /pendiente de revisión manual/);
});

test("si sigue en revisión, la foto se sube directo", async () => {
  const pantalla = await montar("pending");
  await pantalla.elegir();
  assert.equal(pantalla.aviso(), undefined);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
});

// También pueden resolverla entre la última lectura y el guardado: ese solo pisa el estado leído.

const CON_SELFIE = { selfie_url: "u1/selfie" };
const CAMBIO = /Tu verificación cambió mientras guardábamos, así que no la tocamos/;

for (const [estado, comoQuedo] of [
  ["approved", /Verificación aprobada/],
  ["rejected", /Verificación rechazada/],
] as const) {
  test(`si la verificación pasa a ${estado} mientras sube la foto, no se guarda nada y se ve cómo quedó`, async () => {
    const pantalla = await montar("pending", undefined, CON_SELFIE);
    pantalla.base.alSubir = () => { pantalla.base.status = estado; };
    await pantalla.elegir();
    assert.equal(pantalla.guardados.length, 0);
    assert.match(pantalla.leer(), CAMBIO);
    assert.match(pantalla.leer(), comoQuedo);
    assert.deepEqual(pantalla.enElAlmacen(), [CON_SELFIE.selfie_url], "la que revisó el equipo sigue en su sitio");
    assert.equal(pantalla.refrescos.llamadas.length, 1, "trae del servidor la solicitud completa");

    // Con el estado nuevo ya en pantalla, otro intento es como cualquier otro.
    pantalla.base.alSubir = () => {};
    await pantalla.elegir();
    if (estado === "approved") await pantalla.aviso()!.onConfirmar();
    await reposo();
    assert.deepEqual(pantalla.guardados.map((guardado) => [guardado.status, guardado.selfie_url]), [["pending", pantalla.rutas[1]]]);
    assert.deepEqual(pantalla.enElAlmacen(), [pantalla.rutas[1]]);
  });
}

for (const [cuando, rechazar] of [
  ["con la pregunta abierta", (base: Base) => { base.status = "rejected"; }],
  ["después de confirmar", (base: Base) => { base.alSubir = () => { base.status = "rejected"; }; }],
] as const) {
  test(`si la rechazan ${cuando}, la foto tampoco se guarda`, async () => {
    const pantalla = await montar("approved");
    await pantalla.elegir();
    rechazar(pantalla.base);
    await pantalla.aviso()!.onConfirmar();
    assert.deepEqual(pantalla.guardados, []);
    assert.match(pantalla.leer(), CAMBIO);
    assert.match(pantalla.leer(), /Verificación rechazada/);
  });
}

test("una solicitud antigua, sin estado, también se guarda", async () => {
  const pantalla = await montar("pending");
  pantalla.base.status = null;
  await pantalla.elegir();
  assert.equal(pantalla.guardados[0]?.status, "pending");
  assert.match(pantalla.leer(), /Documento guardado/);
});

// Cada foto lleva su propia ruta: al terminar, en el almacén solo queda la que nombra la solicitud.

const FALLO = { data: null, error: { code: "57014" } };
const NO_SE_GUARDO = /No se pudo guardar el documento\. Intenta de nuevo\./;
const DIRECCION_COMPLETA = "https://x.test/sign/verification-documents/u1/selfie?token=t";

type Queda = "la anterior" | "la nueva" | "las dos";
type Caso = readonly [caso: string, queda: Queda, preparar: (base: Base) => void];

const lasQueQuedan = (queda: Queda, { rutas }: Pantalla) => ({
  "la anterior": [CON_SELFIE.selfie_url],
  "la nueva": rutas,
  "las dos": [CON_SELFIE.selfie_url, ...rutas],
})[queda];

const AL_REEMPLAZAR: readonly Caso[] = [
  ["ninguna otra solicitud nombra la anterior", "la nueva", () => {}],
  ["otra solicitud nombra la anterior", "las dos", (base) => { base.otras = [CON_SELFIE]; }],
  ["otra la nombra con la dirección completa", "las dos", (base) => { base.otras = [{ selfie_url: DIRECCION_COMPLETA }]; }],
  ["las solicitudes no se pueden leer", "las dos", (base) => { base.solicitudes = conError; }],
  ["esa lectura no contesta", "las dos", (base) => { base.solicitudes = noContesta; }],
];

for (const [caso, queda, preparar] of AL_REEMPLAZAR) {
  test(`al reemplazar una foto, si ${caso}, se queda ${queda}`, async () => {
    const pantalla = await montar("pending", undefined, CON_SELFIE);
    preparar(pantalla.base);
    await pantalla.elegir();
    await reposo(40);
    assert.deepEqual(pantalla.guardados.map((guardado) => guardado.selfie_url), pantalla.rutas);
    assert.deepEqual(pantalla.enElAlmacen(), lasQueQuedan(queda, pantalla));
    assert.match(pantalla.leer(), /Documento guardado/);
  });
}

const SI_FALLA_EL_GUARDADO: readonly Caso[] = [
  ["no se aplicó", "la anterior", (base) => { base.guardar = async () => FALLO; }],
  ["solo se perdió la respuesta", "la nueva", (base) => { base.guardar = async (escribir) => { escribir(); return FALLO; }; }],
  ["las solicitudes no se pueden leer", "las dos", (base) => { base.guardar = async () => FALLO; base.solicitudes = conError; }],
  ["esa lectura no contesta", "las dos", (base) => { base.guardar = async () => FALLO; base.solicitudes = noContesta; }],
];

for (const [caso, queda, preparar] of SI_FALLA_EL_GUARDADO) {
  test(`si el guardado falla y ${caso}, se queda ${queda}`, async () => {
    const pantalla = await montar("pending", undefined, CON_SELFIE);
    preparar(pantalla.base);
    await pantalla.elegir();
    await reposo(40);
    assert.deepEqual(pantalla.enElAlmacen(), lasQueQuedan(queda, pantalla));
    assert.match(pantalla.leer(), NO_SE_GUARDO);
  });
}

test("si la primera foto no se pudo guardar, no se queda suelta", async () => {
  const pantalla = await montar("none", undefined, null);
  await pantalla.marcar();
  pantalla.base.guardar = async () => FALLO;
  await pantalla.elegir();
  assert.match(pantalla.leer(), NO_SE_GUARDO);
  assert.deepEqual([pantalla.rutas.length, pantalla.enElAlmacen()], [1, []]);
});

test("si la solicitud desaparece mientras sube la foto, lo dice y no se queda ninguna suelta", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  pantalla.base.alSubir = () => { pantalla.base.id = null; };
  await pantalla.elegir();
  assert.match(pantalla.leer(), /No encontramos tu verificación/);
  assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[], []]);
});

test("si la subida da error pero la foto llegó, tampoco se queda suelta", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  pantalla.base.subir = async (llegar) => { llegar(); return { error: { message: "sintético" } }; };
  await pantalla.elegir();
  assert.match(pantalla.leer(), /No pudimos subir la foto/);
  assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[], [CON_SELFIE.selfie_url]]);
});

// Pasado el tope la pantalla deja de esperar, pero lo que iba en camino todavía puede llegar.

const SI_LLEGA_TARDE: readonly Caso[] = [
  ["la subida llega después", "la anterior", (base) => { base.subir = async (llegar) => { await reposo(60); return llegar(); }; }],
  ["el guardado se aplica después", "la nueva", (base) => { base.guardar = async (escribir) => { await reposo(60); return escribir(); }; }],
  ["la conexión se corta con el guardado ya hecho", "la nueva", (base) => {
    base.guardar = async (escribir) => { escribir(); throw new TypeError("Failed to fetch"); };
  }],
  ["el guardado llega con la verificación ya aprobada", "la anterior", (base) => {
    base.guardar = async (escribir) => { await reposo(60); base.status = "approved"; return escribir(); };
  }],
];

for (const [caso, queda, preparar] of SI_LLEGA_TARDE) {
  test(`si la pantalla deja de esperar y ${caso}, se queda ${queda}`, async () => {
    const pantalla = await montar("pending", undefined, CON_SELFIE);
    preparar(pantalla.base);
    await pantalla.elegir();
    await reposo(30);
    assert.match(pantalla.leer(), /La solicitud tardó demasiado/);
    assert.equal(pantalla.campo().disabled, false, "se puede volver a intentar");
    await reposo(80);
    assert.deepEqual(pantalla.enElAlmacen(), lasQueQuedan(queda, pantalla));
  });
}

for (const [cual, falla, dice] of [
  ["la foto que no se guardó", true, NO_SE_GUARDO],
  ["la foto anterior", false, /Documento guardado/],
] as const) {
  test(`si el almacén no contesta al retirar ${cual}, el aviso sale igual y se puede subir otra`, async () => {
    const pantalla = await montar("pending", undefined, CON_SELFIE);
    if (falla) pantalla.base.guardar = async () => FALLO;
    pantalla.base.alBorrar = noContesta;
    await pantalla.elegir();
    assert.deepEqual(pantalla.borradas.llamadas, [[[falla ? pantalla.rutas[0] : CON_SELFIE.selfie_url]]]);
    assert.match(pantalla.leer(), dice);
    // La siguiente lleva otra ruta: el borrado que sigue pendiente no se la puede llevar.
    await pantalla.elegir();
    assert.equal(new Set(pantalla.rutas).size, 2);
    await reposo(40);
    assert.match(pantalla.leer(), dice, "el tope del borrado no cambia el aviso");
  });
}

test("dos toques seguidos suben una sola foto", async () => {
  const pantalla = await montar("pending");
  await Promise.all([pantalla.elegir(), pantalla.elegir(undefined, "file-camera-selfie")]);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
});

// Eliminar una foto y cambiar de documento también devuelven la solicitud a revisión.

const SIN_LA_SELFIE = { selfie_url: null, status: "pending" };

test("si aprueban la verificación con la pantalla abierta, eliminar una foto también pregunta antes", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  pantalla.base.status = "approved";
  await pantalla.eliminarFoto();
  assert.deepEqual(pantalla.guardados, [], "primero pregunta");
  assert.match(pantalla.aviso("Sí, eliminar la foto")?.advertenciaExtra ?? "", /volverá a revisión/);
  await pantalla.aviso("Sí, eliminar la foto")!.onConfirmar();
  assert.deepEqual(pantalla.guardados, [SIN_LA_SELFIE]);
  assert.deepEqual(pantalla.enElAlmacen(), []);
});

test("si sigue en revisión, la foto se elimina directo", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  await pantalla.eliminarFoto();
  assert.equal(pantalla.aviso("Sí, eliminar la foto"), undefined);
  assert.deepEqual(pantalla.guardados, [SIN_LA_SELFIE]);
  assert.deepEqual(pantalla.enElAlmacen(), []);
  assert.match(pantalla.leer(), /Eliminamos el documento/);
});

test("si no se puede leer el estado, la foto no se elimina y lo dice", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  pantalla.base.contestar = conError;
  await pantalla.eliminarFoto();
  assert.deepEqual(pantalla.guardados, []);
  assert.match(pantalla.leer(), /No pudimos comprobar cómo va tu verificación/);
  assert.equal(pantalla.campo().disabled, false);
});

/** El equipo la aprueba justo después de que la pantalla lee el estado. */
function apruebanTrasLeer({ base }: Pantalla) {
  const contestar = base.contestar;
  base.contestar = async () => {
    const respuesta = await contestar();
    base.status = "approved";
    return respuesta;
  };
}

test("si la aprueban justo antes de eliminar una foto, la foto se queda y se ve cómo quedó", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  apruebanTrasLeer(pantalla);
  await pantalla.eliminarFoto();
  assert.deepEqual([pantalla.guardados, pantalla.borradas.llamadas], [[], []]);
  assert.match(pantalla.leer(), CAMBIO);
  assert.match(pantalla.leer(), /Verificación aprobada/);
});

test("si la rechazan con la pregunta abierta, la foto se queda y se ve cómo quedó", async () => {
  const pantalla = await montar("approved", undefined, CON_SELFIE);
  await pantalla.eliminarFoto();
  pantalla.base.status = "rejected";
  await pantalla.aviso("Sí, eliminar la foto")!.onConfirmar();
  assert.deepEqual([pantalla.guardados, pantalla.borradas.llamadas], [[], []]);
  assert.match(pantalla.leer(), CAMBIO);
  assert.match(pantalla.leer(), /Verificación rechazada/);
});

// Se borra la foto que tiene la solicitud, no la que recuerda la pantalla.

/** Desde otro teléfono la reemplazan con esta pantalla abierta. */
function laReemplazan({ base }: Pantalla) {
  base.fotos = { ...base.fotos, selfie_url: "u1/selfie-otra" };
  base.almacen = ["u1/selfie-otra"];
}

test("si la foto se reemplazó desde otro teléfono, al eliminarla se borra la que hay", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  laReemplazan(pantalla);
  await pantalla.eliminarFoto();
  assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[SIN_LA_SELFIE], []]);
  assert.match(pantalla.leer(), /Eliminamos el documento/);
});

test("si el guardado de la foto contestó tarde, al eliminarla se borra la que hay", async () => {
  const pantalla = await montar("pending");
  await pantalla.elegir();
  const guardarBien = pantalla.base.guardar;
  pantalla.base.guardar = async (escribir) => { await reposo(60); return escribir(); };
  await pantalla.elegir();
  await reposo(110);
  assert.deepEqual(pantalla.enElAlmacen(), [pantalla.rutas[1]]);
  pantalla.base.guardar = guardarBien;
  await pantalla.eliminarFoto();
  assert.deepEqual(pantalla.enElAlmacen(), []);
});

test("una foto guardada con su dirección completa también se borra, al reemplazarla y al eliminarla", async () => {
  for (const [accion, quedan] of [["elegir", 1], ["eliminarFoto", 0]] as const) {
    const pantalla = await montar("pending", undefined, { selfie_url: DIRECCION_COMPLETA });
    pantalla.base.almacen = [CON_SELFIE.selfie_url];
    await pantalla[accion]();
    assert.deepEqual([pantalla.enElAlmacen(), pantalla.rutas.length], [pantalla.rutas, quedan]);
  }
});

const SE_QUEDA_EL_ARCHIVO = [
  ["otra solicitud la nombra", (base: Base) => { base.otras = [CON_SELFIE]; }],
  ["las solicitudes no se pueden leer", (base: Base) => { base.solicitudes = conError; }],
] as const;

for (const [caso, preparar] of SE_QUEDA_EL_ARCHIVO) {
  test(`al eliminar una foto, si ${caso}, el archivo se queda y lo dice`, async () => {
    const pantalla = await montar("pending", undefined, CON_SELFIE);
    preparar(pantalla.base);
    await pantalla.eliminarFoto();
    assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[SIN_LA_SELFIE], [CON_SELFIE.selfie_url]]);
    assert.match(pantalla.leer(), /se eliminó de tu perfil, pero el archivo no pudo borrarse del almacenamiento/);
  });
}

for (const [que, cambiar, destino] of [
  ["tipo de documento", (p: Pantalla) => p.tocar("🪪INE Oficial"), { document_type: "INE", university_name: null }],
  ["universidad", (p: Pantalla) => p.cambiarUniversidad("UDLAP"), { document_type: "Credencial Universitaria", university_name: "UDLAP" }],
] as const) {
  const DE_LA_BUAP = { ...CON_SELFIE, document_type: "Credencial Universitaria", university_name: "BUAP" };
  const TRAS_EL_CAMBIO = { ...SIN_FOTOS, status: "pending", ...destino };
  const pregunta = (p: Pantalla) => p.aviso("Sí, eliminar y cambiar");

  test(`si aprueban la verificación con la pantalla abierta, cambiar de ${que} avisa que vuelve a revisión`, async () => {
    const pantalla = await montar("pending", undefined, DE_LA_BUAP);
    pantalla.base.status = "approved";
    await cambiar(pantalla);
    await reposo();
    assert.match(pregunta(pantalla)?.advertenciaExtra ?? "", /volverá a revisión/);
    await pregunta(pantalla)!.onConfirmar();
    assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[TRAS_EL_CAMBIO], []]);
  });

  test(`si aprueban la verificación con la pregunta abierta, cambiar de ${que} vuelve a preguntar`, async () => {
    const pantalla = await montar("pending", undefined, DE_LA_BUAP);
    await cambiar(pantalla);
    await reposo();
    assert.equal(pregunta(pantalla)?.advertenciaExtra, null);
    pantalla.base.status = "approved";
    await pregunta(pantalla)!.onConfirmar();
    assert.deepEqual(pantalla.guardados, [], "la pregunta no decía que vuelve a revisión");
    assert.match(pregunta(pantalla)?.advertenciaExtra ?? "", /volverá a revisión/);
    await pregunta(pantalla)!.onConfirmar();
    assert.deepEqual(pantalla.guardados, [TRAS_EL_CAMBIO]);
    assert.equal(pregunta(pantalla), undefined);
  });

  for (const [caso, estado, preparar, comoQuedo] of [
    ["la aprueban justo al confirmar", "pending", apruebanTrasLeer, /Verificación aprobada/],
    ["la rechazan con la pregunta abierta", "approved", ({ base }: Pantalla) => { base.status = "rejected"; }, /Verificación rechazada/],
  ] as const) {
    test(`si ${caso}, cambiar de ${que} no borra las fotos y se ve cómo quedó`, async () => {
      const pantalla = await montar(estado, undefined, DE_LA_BUAP);
      await cambiar(pantalla);
      await reposo();
      preparar(pantalla);
      await pregunta(pantalla)!.onConfirmar();
      assert.deepEqual([pantalla.guardados, pantalla.borradas.llamadas], [[], []]);
      assert.equal(pregunta(pantalla), undefined, "la pregunta no tapa el aviso");
      assert.match(pantalla.leer(), CAMBIO);
      assert.match(pantalla.leer(), comoQuedo);
    });
  }

  test(`si no se puede leer el estado, cambiar de ${que} no borra las fotos y lo dice`, async () => {
    const pantalla = await montar("pending", undefined, DE_LA_BUAP);
    pantalla.base.contestar = conError;
    await cambiar(pantalla);
    await reposo();
    await pregunta(pantalla)?.onConfirmar();
    assert.deepEqual(pantalla.guardados, []);
    assert.equal(pregunta(pantalla), undefined, "la pregunta no tapa el aviso");
    assert.match(pantalla.leer(), /No pudimos comprobar cómo va tu verificación/);
    assert.equal(pantalla.campo().disabled, false);
  });

  test(`si la foto se reemplazó desde otro teléfono, cambiar de ${que} borra la que hay`, async () => {
    const pantalla = await montar("pending", undefined, DE_LA_BUAP);
    laReemplazan(pantalla);
    await cambiar(pantalla);
    await pregunta(pantalla)!.onConfirmar();
    assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[TRAS_EL_CAMBIO], []]);
    assert.match(pantalla.leer(), /Eliminamos tus imágenes/);
  });

  for (const [caso, preparar] of SE_QUEDA_EL_ARCHIVO) {
    test(`al cambiar de ${que}, si ${caso}, el archivo se queda y lo dice`, async () => {
      const pantalla = await montar("pending", undefined, DE_LA_BUAP);
      preparar(pantalla.base);
      await cambiar(pantalla);
      await pregunta(pantalla)!.onConfirmar();
      assert.deepEqual([pantalla.guardados, pantalla.enElAlmacen()], [[TRAS_EL_CAMBIO], [CON_SELFIE.selfie_url]]);
      assert.match(pantalla.leer(), /alguna no pudo borrarse del almacenamiento/);
    });
  }
}

for (const [caso, falla] of [
  ["se corta", async () => { throw new TypeError("Failed to fetch"); }],
  ["no contesta nunca", noContesta],
] as const) {
  test(`aceptar el uso de la selfie: si la llamada ${caso}, lo dice y la casilla vuelve`, { timeout: 5_000 }, async () => {
    let intentos = 0;
    const pantalla = await montar("none", () => (++intentos === 1 ? falla() : Promise.resolve({ success: true })));
    await pantalla.marcar();
    // Next manda las acciones en fila: con la primera colgada, repetir no basta y hay que salir.
    assert.match(pantalla.leer(), /No pudimos confirmar tu autorización.*sal de esta pantalla y vuelve a entrar/);
    assert.deepEqual([pantalla.casilla().disabled, pantalla.casilla().checked], [false, false]);
    await pantalla.marcar();
    assert.equal(pantalla.casilla().checked, true);
  });
}
