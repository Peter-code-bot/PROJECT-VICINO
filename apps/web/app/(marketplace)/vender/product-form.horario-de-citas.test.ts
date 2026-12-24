/**
 * Un servicio que atiende de noche. La agenda y la base ya entienden un horario
 * que pasa de medianoche, pero el formulario no dejaba publicarlo.
 *
 * Aquí se envía el formulario real con lo que el navegador manda de sus tres
 * selectores, y aparte se comprueba que la acción guarda esas horas tal cual.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

type Horario = readonly [empieza: string, termina: string, minutos: number];

const VALORES = {
  id: "p1", titulo: "Barra de prueba", descripcion: "", precio: 25, tipo: "servicio", tipo_entrega: "acordar_chat",
  categories: [{ slug: "eventos", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  // Con una foto: sin ninguna, antes de publicar se pregunta.
  galeria_imagenes: ["https://proyecto.invalid/barra.jpg"], allow_appointments: true,
};

/** El formulario de un servicio con ese horario de citas. */
async function montar([empieza, termina, minutos]: Horario) {
  const pintor = pintorDeCliente();
  const enviados: FormData[] = [];
  let envio: unknown;
  const guardar = async (formData: FormData) => { enviados.push(formData); };
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        startTransition: (accion: () => unknown) => { envio = accion(); },
        useId: () => "id",
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => ({}) } }) },
      "./actions": { createProduct: guardar, updateProductFull: guardar },
    },
    aislarEntrada: {
      reales: ["./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/auth/con-tope", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
    globales: { FormData: class { constructor() { return delNavegador(); } } },
  });
  const pintado = pintor.montar(ProductForm, {
    userId: "v1", mode: "create", decimalesAproximada: 2,
    initialValues: { ...VALORES, appointment_start_time: `${empieza}:00`, appointment_end_time: `${termina}:00`, appointment_duration_minutes: minutos },
  });
  function delNavegador(): FormData {
    const datos = new FormData();
    for (const { props } of buscarElementos(pintado.arbol(), "select")) {
      if (typeof props?.name === "string") datos.set(props.name, String(props.value ?? ""));
    }
    return datos;
  }
  return {
    leer: () => textoDe(pintado.arbol()),
    elegirFin: (hora: string) => {
      const [selector] = buscarPorProp(pintado.arbol(), "name", "appointment_end_time");
      (selector?.onChange as (evento: object) => void)({ target: { value: hora } });
    },
    /** Envia y devuelve el horario que recibio la accion, si lo recibio. */
    enviar: async () => {
      const [formulario] = buscarElementos(pintado.arbol(), "form");
      (formulario?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
      await envio;
      return enviados.map((datos) => ["start_time", "end_time", "duration_minutes"].map((campo) => datos.get(`appointment_${campo}`)));
    },
  };
}

for (const horario of [
  ["20:00", "02:00", 60],
  ["20:00", "00:00", 60],
  // Justo para una.
  ["23:30", "00:30", 60],
  ["09:00", "18:00", 60],
] as const) {
  const [empieza, termina, minutos] = horario;
  test(`se publica un servicio que atiende de ${empieza} a ${termina}`, async () => {
    const formulario = await montar(horario);
    assert.deepEqual(await formulario.enviar(), [[empieza, termina, String(minutos)]]);
    assert.doesNotMatch(formulario.leer(), /no alcanza/);
  });
}

for (const [horario, porque] of [
  [["23:30", "00:15", 60], "son 45 minutos y la cita dura una hora"],
  [["10:00", "10:30", 60], "son 30 minutos y la cita dura una hora"],
  [["00:00", "00:00", 60], "iguales es un horario sin llenar, no 24 horas"],
  [["09:00", "09:00", 30], "iguales es un horario sin llenar, no 24 horas"],
] as const) {
  test(`de ${horario[0]} a ${horario[1]} no se publica: ${porque}`, async () => {
    const formulario = await montar(horario);
    assert.deepEqual(await formulario.enviar(), []);
    assert.match(formulario.leer(), /Tu horario de citas no alcanza para una sola cita/);
  });
}

test("si el horario pasa de medianoche se dice a la vista, y si no, que se puede", async () => {
  const formulario = await montar(["20:00", "02:00", 60]);
  const pista = /Si atiendes de noche, puedes terminar después de medianoche\./;
  assert.match(formulario.leer(), /Terminas al día siguiente, a las 2:00 a\.m\./);
  assert.doesNotMatch(formulario.leer(), pista);
  for (const [hora, aviso] of [["00:00", "a las 12:00 a.m."], ["01:30", "a la 1:30 a.m."], ["13:00", "a la 1:00 p.m."]] as const) {
    formulario.elegirFin(hora);
    assert.ok(formulario.leer().includes(`Terminas al día siguiente, ${aviso}`), hora);
  }
  // Iguales no es «al día siguiente».
  for (const hora of ["23:00", "20:00"]) {
    formulario.elegirFin(hora);
    assert.doesNotMatch(formulario.leer(), /Terminas al día siguiente/);
    assert.match(formulario.leer(), pista);
  }
  assert.doesNotMatch(formulario.leer(), /antes de medianoche/);
});

test("la accion guarda un horario que pasa de medianoche, al publicar y al editar", async () => {
  for (const [empieza, termina] of [["20:00", "02:00"], ["20:00", "00:00"]] as const) {
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: { id: "00000000-0000-4000-8000-00000000000b" },
      tablas: {
        products_services: [{ id: "p1", slug: "barra", categoria: "eventos", tipo: "servicio", galeria_imagenes: [] }],
        categories: [{ id: "k1", slug: "eventos" }],
      },
      rpc: { avanzar_alta_vendedor: () => ({ status: 200, body: null }) },
    });
    const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
      stubs: {
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
        "@/lib/revalidate-session": { revalidatePath: async () => {} },
        "next/navigation": {
          redirect: (url: string) => { throw new Error(`redirect:${url}`); },
          RedirectType: { replace: "replace", push: "push" },
        },
        "@sentry/nextjs": sentryEspia(),
      },
    });
    const datos = new FormData();
    for (const [campo, valor] of Object.entries({
      titulo: "Barra de prueba", precio: "25", modo_precio: "precio", tipo: "servicio", tipo_entrega: "acordar_chat",
      categories: JSON.stringify(VALORES.categories), ubicacion_lat: "19.04", ubicacion_lng: "-98.21", galeria_imagenes: "[]",
      allow_appointments: "true", appointment_start_time: empieza, appointment_end_time: termina, appointment_duration_minutes: "60",
    })) datos.set(campo, valor);
    await assert.rejects(acciones.createProduct(datos), /^Error: redirect:\/eventos\/barra/);
    await assert.rejects(acciones.updateProductFull("p1", datos), /^Error: redirect:\/eventos\/barra/);
    const escritas = peticiones.filter(({ metodo, recurso }) => recurso === "products_services" && metodo !== "GET");
    assert.deepEqual(
      escritas.map(({ metodo, cuerpo }) => {
        const fila = cuerpo as Record<string, unknown>;
        return [metodo, fila.appointment_start_time, fila.appointment_end_time, fila.appointment_duration_minutes];
      }),
      [["POST", empieza, termina, 60], ["PATCH", empieza, termina, 60]],
    );
  }
});

// La selección de un formulario es manipulable; al editar se valida contra
// el tipo inmutable y las categorías que ya tiene la fila del propietario.
for (const caso of [
  { nombre: "rechaza Otros Productos como nueva categoría de servicio", tipo: "servicio", espejo: "eventos", anteriores: ["eventos"], elegida: "otros", rechazo: true },
  { nombre: "conserva Otros Productos de un servicio histórico", tipo: "servicio", espejo: "eventos", anteriores: ["eventos", "otros"], elegida: "otros", rechazo: false },
  { nombre: "sin pivote conserva Otros Productos del espejo histórico", tipo: "servicio", espejo: "otros", anteriores: [], elegida: "otros", rechazo: false },
  { nombre: "si existe pivote no confía en un espejo histórico desfasado", tipo: "servicio", espejo: "otros", anteriores: ["eventos"], elegida: "otros", rechazo: true },
  { nombre: "acepta Otros Servicios como nueva categoría de servicio", tipo: "servicio", espejo: "eventos", anteriores: ["eventos"], elegida: "otros-servicios", rechazo: false },
  { nombre: "rechaza una categoría de servicio añadida a producto", tipo: "producto", espejo: "comida", anteriores: ["comida"], elegida: "otros-servicios", rechazo: true },
] as const) {
  test(caso.nombre, async () => {
    const { cliente, peticiones } = crearSupabaseFalso({
      usuario: { id: "00000000-0000-4000-8000-00000000000b" },
      tablas: {
        products_services: [{
          id: "p1", slug: "barra", categoria: caso.espejo, tipo: caso.tipo, galeria_imagenes: [],
          product_categories: caso.anteriores.map((slug, i) => ({ is_primary: i === 0, categories: { slug, nombre: slug } })),
        }],
        categories: [{ id: "k1", slug: caso.elegida }],
      },
    });
    const acciones = await cargarReal<typeof import("./actions")>("app/(marketplace)/vender/actions.ts", {
      stubs: {
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
        "@/lib/revalidate-session": { revalidatePath: async () => {} },
        "next/navigation": {
          redirect: (url: string) => { throw new Error(`redirect:${url}`); },
          RedirectType: { replace: "replace", push: "push" },
        },
        "@sentry/nextjs": sentryEspia(),
      },
    });
    const datos = new FormData();
    // Envía deliberadamente un tipo diferente al guardado.
    for (const [campo, valor] of Object.entries({
      titulo: "Barra de prueba", precio: "25", modo_precio: "precio", tipo: caso.tipo === "producto" ? "servicio" : "producto", tipo_entrega: "acordar_chat",
      categories: JSON.stringify([{ slug: caso.elegida, is_primary: true }]), ubicacion_lat: "19.04", ubicacion_lng: "-98.21", galeria_imagenes: "[]",
    })) datos.set(campo, valor);
    if (caso.rechazo) {
      const resultado = await acciones.updateProductFull("p1", datos);
      assert.match(resultado?.error ?? "", /Elige otra categoría/);
      assert.ok(!peticiones.some(({ metodo }) => ["PATCH", "DELETE", "POST"].includes(metodo)), "no escribe tras rechazar la asignación");
    } else {
      await assert.rejects(acciones.updateProductFull("p1", datos), new RegExp(`^Error: redirect:/${caso.elegida}/barra`));
      assert.ok(peticiones.some(({ metodo, recurso }) => metodo === "PATCH" && recurso === "products_services"));
      assert.ok(peticiones.some(({ metodo, recurso }) => metodo === "POST" && recurso === "product_categories"));
    }
  });
}