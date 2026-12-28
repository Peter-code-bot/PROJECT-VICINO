/**
 * Quien ya salió del formulario no cambia de pantalla cuando su publicación termina de guardarse:
 * se le dice que quedó y sigue en lo suyo. Next manda las acciones de una en una y abre la ficha
 * al llegar la respuesta, también la de un segundo toque que hacía fila.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { esTope } from "../../../lib/auth/con-tope";

const VALORES = {
  id: "p1", titulo: "Pan de prueba", descripcion: "", precio: 25, tipo: "producto", tipo_entrega: "punto_encuentro",
  categories: [{ slug: "comida", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  galeria_imagenes: ["https://proyecto.invalid/pan.jpg"],
};
const aLaFicha = () => Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/comida/pan?from=publication&nueva=1;307;" });
const aEntrar = () => Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/login?next=/vender;307;" });
const seguir = () => new Promise((listo) => setImmediate(listo));

type Respuesta = { bien: (valor?: object) => void; mal: (error: unknown) => void };

async function montar(mode: "create" | "edit" = "create") {
  const pintor = pintorDeCliente();
  const efectos = conEfectos(pintor.react);
  const recibidos: FormData[] = [];
  const respuestas: Respuesta[] = [];
  const envios: Promise<unknown>[] = [];
  const topes: Array<() => void> = [];
  const avisos = espia<[string]>();
  const terminado = espia();
  const accion = (formData: FormData) => new Promise((bien, mal) => {
    recibidos.push(formData);
    respuestas.push({ bien, mal });
  });
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...efectos.react,
        startTransition: (hacer: () => Promise<unknown>) => { envios.push(hacer()); },
        useId: () => "id",
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => ({}) } }) },
      sonner: { toast: Object.assign(avisos, { success: avisos, error: avisos }) },
      "./actions": { createProduct: accion, updateProductFull: (_id: string, formData: FormData) => accion(formData) },
      "./use-respaldo": { useRespaldo: () => ({ recuperado: null, alEscribir: () => {}, apuntarEnvio: () => {}, olvidarEnvio: () => {}, terminar: terminado, empezarDeNuevo: () => {} }) },
      // El tope vence cuando la prueba lo dice.
      "@/lib/auth/con-tope": {
        esTope,
        conTope: (promesa: Promise<unknown>) => Promise.race([promesa, new Promise((_, mal) => { topes.push(() => mal(new Error("tope"))); })]),
      },
      "@/lib/auth/sesion-cerrada": { seCerroLaSesion: async () => false, irAEntrar: () => {} },
    },
    aislarEntrada: {
      reales: ["./renta-o-inmueble", "@/lib/next-navigation-error", "@vicino/shared", "@/lib/accion-de-otra-version", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
    globales: { FormData: class { constructor() { return new FormData(); } } },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", mode, decimalesAproximada: 2, initialValues: VALORES });
  pantalla.arbol();
  efectos.correr();
  return {
    recibidos, respuestas, terminado,
    avisos: () => avisos.llamadas.map(([dice]) => dice),
    leer: () => textoDe(pantalla.arbol()),
    salir: () => efectos.salir(),
    venceElTope: async () => { topes.at(-1)!(); await seguir(); },
    enviar: async () => {
      (buscarElementos(pantalla.arbol(), "form")[0]?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
      await seguir();
    },
    /** Lo que le llega a Next de cada envío: con una redirección sin atrapar, abre esa pantalla. */
    termina: (envio: number) => envios[envio]!.then(() => "sin cambiar de pantalla", (error: { digest?: string }) => error.digest),
  };
}

test("si sigue en el formulario, al terminar se abre la ficha", async () => {
  const formulario = await montar();
  await formulario.enviar();
  formulario.respuestas[0]!.mal(aLaFicha());
  assert.match(String(await formulario.termina(0)), /from=publication/);
  assert.equal(formulario.recibidos[0]!.get("sin_abrir"), null);
  assert.deepEqual(formulario.avisos(), []);
});

for (const [mode, dice] of [["create", "Tu publicación ya salió."], ["edit", "Tus cambios ya se guardaron."]] as const) {
  test(`si ya salió del formulario, la respuesta que llega después no cambia de pantalla (${mode})`, async () => {
    const formulario = await montar(mode);
    await formulario.enviar();
    formulario.salir();
    formulario.respuestas[0]!.mal(aLaFicha());
    assert.equal(await formulario.termina(0), "sin cambiar de pantalla");
    assert.deepEqual(formulario.avisos(), [dice]);
  });
}

test("si ya salió y la sesión se había cerrado, tampoco cambia de pantalla ni dice que salió", async () => {
  const formulario = await montar();
  await formulario.enviar();
  formulario.salir();
  formulario.respuestas[0]!.mal(aEntrar());
  assert.equal(await formulario.termina(0), "sin cambiar de pantalla");
  assert.deepEqual(formulario.avisos(), []);
});

test("un segundo toque en fila espera su turno, y si la persona ya salió pide que no se abra la ficha", async () => {
  const formulario = await montar();
  await formulario.enviar();
  await formulario.venceElTope();
  assert.match(formulario.leer(), /Vuelve a tocar «Publicar»: no saldrá repetida/);
  await formulario.enviar();
  assert.equal(formulario.recibidos.length, 1, "el segundo no se le entrega a Next mientras el primero sigue en camino");

  formulario.salir();
  await seguir();
  assert.equal(formulario.recibidos.length, 2, "al salir no se queda sin mandar");
  assert.equal(formulario.recibidos[1]!.get("sin_abrir"), "1");
  formulario.respuestas[1]!.bien({ guardada: true });
  assert.equal(await formulario.termina(1), "sin cambiar de pantalla");
  assert.deepEqual(formulario.avisos(), ["Tu publicación ya salió."]);
  assert.equal(formulario.terminado.llamadas.length, 1, "lo escrito ya no vuelve a ofrecerse");
});

test("si no salió, el segundo toque se manda en cuanto termina el primero", async () => {
  const formulario = await montar();
  await formulario.enviar();
  await formulario.venceElTope();
  await formulario.enviar();
  formulario.respuestas[0]!.mal(new TypeError("Failed to fetch"));
  await seguir();
  assert.equal(formulario.recibidos.length, 2);
  assert.equal(formulario.recibidos[1]!.get("sin_abrir"), null);
  formulario.respuestas[1]!.mal(aLaFicha());
  assert.match(String(await formulario.termina(1)), /from=publication/);
});
