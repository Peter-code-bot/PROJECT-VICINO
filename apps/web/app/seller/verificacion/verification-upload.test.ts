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

/**
 * La pantalla montada; `consentir` es lo que hace la acción del consentimiento y
 * `fila`, lo que ya trae la solicitud al abrirla (null: todavía no hay).
 *
 * `base` es lo que contesta la base: empieza igual que la pantalla, y la prueba
 * lo cambia para aprobar la verificación con la pantalla abierta.
 */
async function montar(
  status: string,
  consentir: () => Promise<object> = async () => ({ success: true }),
  fila: object | null = {},
) {
  const pintor = pintorDeCliente();
  const subidas = espia<[string]>();
  const lecturas = espia<[string, string, string]>();
  const guardados: Record<string, unknown>[] = [];
  const borradas = espia<[string[]]>();
  const base = {
    status,
    contestar: async (): Promise<object> => ({ data: { status: base.status }, error: null }),
    /** Lo que pasa en la base mientras la foto sube. */
    alSubir: () => {},
    /** Lo que tarda el almacén en retirar una foto. */
    alBorrar: async () => {},
    guardar: async (id: string): Promise<object> => ({ data: [{ id }], error: null }),
    /** Todas las solicitudes de la persona, también las que esta pantalla no conoce. */
    solicitudes: async (): Promise<object> => ({ data: [], error: null }),
  };
  const { VerificationUpload } = await cargarReal<{ VerificationUpload: (props: object) => unknown }>(
    "app/seller/verificacion/verification-upload.tsx",
    {
      stubs: {
        react: pintor.react,
        "next/navigation": { useRouter: () => ({ refresh: espia() }) },
        "@/lib/supabase/client": {
          createClient: () => ({
            storage: {
              from: () => ({
                upload: async (ruta: string) => { subidas(ruta); base.alSubir(); return { error: null }; },
                remove: async (rutas: string[]) => { borradas(rutas); await base.alBorrar(); return { data: rutas.map((name) => ({ name })), error: null }; },
              }),
            },
            from: () => ({
              select: (columnas: string) => ({
                eq: (columna: string, valor: string) => ({
                  maybeSingle: () => { lecturas(columnas, columna, valor); return base.contestar(); },
                  then: (bien: (respuesta: object) => void, mal: (motivo: unknown) => void) => {
                    assert.deepEqual([columnas, columna, valor], ["selfie_url, ine_front_url, ine_back_url", "user_id", "u1"]);
                    return base.solicitudes().then(bien, mal);
                  },
                }),
              }),
              update: (datos: Record<string, unknown>) => {
                guardados.push(datos);
                base.status = String(datos.status);
                return { eq: () => ({ select: () => base.guardar("fila") }) };
              },
              insert: (datos: Record<string, unknown>) => {
                guardados.push(datos);
                base.status = String(datos.status);
                return { select: () => base.guardar("nueva") };
              },
            }),
          }),
        },
        "@/app/actions/consentimiento": { registrarConsentimientoBiometrico: consentir },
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
    borradas,
    lecturas,
    guardados,
    casilla,
    campo,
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
  assert.deepEqual(pantalla.lecturas.llamadas, [["status", "id", "fila"]]);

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

for (const [caso, contestar] of [
  ["da un error", conError],
  ["se corta", async () => { throw new TypeError("Failed to fetch"); }],
  ["no contesta nunca", () => new Promise<object>(() => {})],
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
  assert.deepEqual(pantalla.lecturas.llamadas, [["status", "id", "nueva"]]);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"], ["u1/ine_front"]]);
});

test("si sigue en revisión, la foto se sube directo", async () => {
  const pantalla = await montar("pending");
  await pantalla.elegir();
  assert.equal(pantalla.aviso(), undefined);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
});

test("si aprueban la verificación mientras sube la foto, vuelve a revisión con la nueva y no se borra nada", async () => {
  // La ruta es la misma: la foto nueva ya reemplazó a la aprobada, aunque esta pantalla no la conociera.
  const pantalla = await montar("pending");
  pantalla.base.alSubir = () => { pantalla.base.status = "approved"; };
  await pantalla.elegir();
  assert.deepEqual(pantalla.guardados.map(({ status, selfie_url }) => [status, selfie_url]), [["pending", "u1/selfie"]]);
  assert.match(pantalla.leer(), /Documento guardado/);
  assert.deepEqual(pantalla.borradas.llamadas, []);
});

const SIN_FOTOS = { selfie_url: null, ine_front_url: null, ine_back_url: null };
const LA_NOMBRA = { ...SIN_FOTOS, ine_front_url: "u1/ine_front" };
const FALLO = { data: null, error: { code: "57014" } };
const NO_SE_GUARDO = /No se pudo guardar el documento\. Intenta de nuevo\./;
const hay = (...solicitudes: object[]) => async () => ({ data: solicitudes, error: null });

for (const { caso, alta = false, respuesta = FALLO, solicitudes, seRetira = false } of [
  { caso: "ninguna solicitud la nombra", solicitudes: hay({ ...SIN_FOTOS, selfie_url: "u1/selfie" }), seRetira: true },
  { caso: "la nombra una solicitud anterior", solicitudes: hay(SIN_FOTOS, LA_NOMBRA) },
  { caso: "la nombra con la dirección completa", solicitudes: hay({ ...SIN_FOTOS, ine_front_url: "https://x.test/sign/verification-documents/u1/ine_front?token=t" }) },
  { caso: "la nombra otra, porque la de esta pantalla ya no está", respuesta: { data: [], error: null }, solicitudes: hay(LA_NOMBRA) },
  { caso: "la nombra otra, porque esta iba a ser nueva", alta: true, solicitudes: hay(LA_NOMBRA) },
  { caso: "las solicitudes no se pueden leer", solicitudes: async () => FALLO },
  { caso: "la lectura no contesta", solicitudes: () => new Promise<never>(() => {}) },
]) {
  test(`si la foto no se pudo guardar y ${caso}, ${seRetira ? "se retira" : "se queda"}`, async () => {
    const pantalla = await montar(alta ? "none" : "pending", undefined, alta ? null : {});
    if (alta) await pantalla.marcar();
    pantalla.base.guardar = async () => respuesta;
    pantalla.base.solicitudes = solicitudes;
    await pantalla.elegir(undefined, "file-upload-ine_front");
    await reposo(40);
    assert.deepEqual(pantalla.borradas.llamadas, seRetira ? [[["u1/ine_front"]]] : []);
    assert.match(pantalla.leer(), respuesta === FALLO ? NO_SE_GUARDO : /No encontramos tu verificación/);
  });
}

test("el error se lee mientras se retira la foto, y otro intento espera a que termine", async () => {
  const pantalla = await montar("pending");
  let terminar = () => {};
  pantalla.base.guardar = async () => FALLO;
  pantalla.base.alBorrar = () => new Promise<void>((bien) => { terminar = bien; });
  await pantalla.elegir();
  assert.match(pantalla.leer(), NO_SE_GUARDO);
  // Ni pasado el tope: la foto del segundo intento usa la misma ruta, y el borrado se la llevaría.
  await reposo(40);
  await pantalla.elegir();
  assert.equal(pantalla.subidas.llamadas.length, 1);
  terminar();
  await reposo();
  await pantalla.elegir();
  assert.equal(pantalla.subidas.llamadas.length, 2);
});

test("dos toques seguidos suben una sola foto", async () => {
  const pantalla = await montar("pending");
  await Promise.all([pantalla.elegir(), pantalla.elegir(undefined, "file-camera-selfie")]);
  assert.deepEqual(pantalla.subidas.llamadas, [["u1/selfie"]]);
});

// Eliminar una foto y cambiar de documento también devuelven la solicitud a revisión.

const CON_SELFIE = { selfie_url: "u1/selfie" };
const SIN_LA_SELFIE = { selfie_url: null, status: "pending" };

test("si aprueban la verificación con la pantalla abierta, eliminar una foto también pregunta antes", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  pantalla.base.status = "approved";
  await pantalla.eliminarFoto();
  assert.deepEqual(pantalla.guardados, [], "primero pregunta");
  assert.match(pantalla.aviso("Sí, eliminar la foto")?.advertenciaExtra ?? "", /volverá a revisión/);
  await pantalla.aviso("Sí, eliminar la foto")!.onConfirmar();
  assert.deepEqual(pantalla.guardados, [SIN_LA_SELFIE]);
});

test("si sigue en revisión, la foto se elimina directo", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  await pantalla.eliminarFoto();
  assert.equal(pantalla.aviso("Sí, eliminar la foto"), undefined);
  assert.deepEqual(pantalla.guardados, [SIN_LA_SELFIE]);
});

test("si no se puede leer el estado, la foto no se elimina y lo dice", async () => {
  const pantalla = await montar("pending", undefined, CON_SELFIE);
  pantalla.base.contestar = conError;
  await pantalla.eliminarFoto();
  assert.deepEqual(pantalla.guardados, []);
  assert.match(pantalla.leer(), /No pudimos comprobar cómo va tu verificación/);
  assert.equal(pantalla.campo().disabled, false);
});

type Pantalla = Awaited<ReturnType<typeof montar>>;

for (const [que, cambiar, destino] of [
  ["tipo de documento", (p: Pantalla) => p.tocar("🪪INE Oficial"), { document_type: "INE", university_name: null }],
  ["universidad", (p: Pantalla) => p.cambiarUniversidad("UDLAP"), { document_type: "Credencial Universitaria", university_name: "UDLAP" }],
] as const) {
  const DE_LA_BUAP = { ...CON_SELFIE, document_type: "Credencial Universitaria", university_name: "BUAP" };
  const SIN_FOTOS = { ...SIN_LA_SELFIE, ine_front_url: null, ine_back_url: null, ...destino };
  const pregunta = (p: Pantalla) => p.aviso("Sí, eliminar y cambiar");

  test(`si aprueban la verificación con la pantalla abierta, cambiar de ${que} avisa que vuelve a revisión`, async () => {
    const pantalla = await montar("pending", undefined, DE_LA_BUAP);
    pantalla.base.status = "approved";
    await cambiar(pantalla);
    await reposo();
    assert.match(pregunta(pantalla)?.advertenciaExtra ?? "", /volverá a revisión/);
    await pregunta(pantalla)!.onConfirmar();
    assert.deepEqual(pantalla.guardados, [SIN_FOTOS]);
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
    assert.deepEqual(pantalla.guardados, [SIN_FOTOS]);
    assert.equal(pregunta(pantalla), undefined);
  });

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
}

for (const [caso, falla] of [
  ["se corta", async () => { throw new TypeError("Failed to fetch"); }],
  ["no contesta nunca", () => new Promise<object>(() => {})],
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
