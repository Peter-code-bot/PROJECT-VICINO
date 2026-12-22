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
import { buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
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

/** La pantalla montada; `consentir` es lo que hace la acción del consentimiento. */
async function montar(status: string, consentir: () => Promise<object> = async () => ({ success: true })) {
  const pintor = pintorDeCliente();
  const subidas = espia<[string]>();
  const guardados: Record<string, unknown>[] = [];
  const { VerificationUpload } = await cargarReal<{ VerificationUpload: (props: object) => unknown }>(
    "app/seller/verificacion/verification-upload.tsx",
    {
      stubs: {
        react: pintor.react,
        "next/navigation": { useRouter: () => ({ refresh: espia() }) },
        "@/lib/supabase/client": {
          createClient: () => ({
            storage: { from: () => ({ upload: async (ruta: string) => { subidas(ruta); return { error: null }; } }) },
            from: () => ({
              update: (datos: Record<string, unknown>) => {
                guardados.push(datos);
                return { eq: () => ({ select: async () => ({ data: [{ id: "fila" }], error: null }) }) };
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
  const { arbol } = pintor.montar(VerificationUpload, {
    userId: "u1",
    yaConsintio: status !== "none",
    verification: null,
    sellerVerification: { id: "fila", status },
  });
  const casilla = () => buscarPorProp(arbol(), "type", "checkbox")[0]!;
  return {
    leer: () => textoDe(arbol()),
    subidas,
    guardados,
    casilla,
    marcar: () => (casilla().onChange as (evento: object) => Promise<void>)({ target: { checked: true } }),
    elegir: async (archivo: object = { type: "image/jpeg", size: 1000 }, id = "file-upload-selfie") => {
      const campo = buscarPorProp(arbol(), "id", id)[0]!;
      (campo.onChange as (evento: object) => void)({ target: { files: [archivo], value: "" } });
      await new Promise((seguir) => setTimeout(seguir, 5));
    },
    aviso: () => buscarPorProp(arbol(), "textoConfirmar", "Sí, subir la foto")[0] as
      | { cuerpo: string; advertenciaExtra: string; onCancelar: () => void; onConfirmar: () => Promise<void> }
      | undefined,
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
