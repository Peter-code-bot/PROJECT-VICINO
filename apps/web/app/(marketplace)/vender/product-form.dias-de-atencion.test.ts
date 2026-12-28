/**
 * Los días de atención, junto al horario de citas del formulario de publicar y editar. Se prueban en el formulario
 * real, tocando sus botones y enviando los campos que mandaría el navegador.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const SEMANA = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
const ENTRE_SEMANA = [1, 2, 3, 4, 5];
const VALORES = {
  id: "p1", titulo: "Clases de prueba", descripcion: "", precio: 25, tipo: "servicio", tipo_entrega: "acordar_chat",
  categories: [{ slug: "eventos", is_primary: true }], ubicacion: "Zona de prueba", ubicacion_lat: 19.04, ubicacion_lng: -98.21,
  // Con una foto: sin ninguna, antes de publicar se pregunta.
  galeria_imagenes: ["https://proyecto.invalid/clase.jpg"], allow_appointments: true,
  appointment_start_time: "09:00:00", appointment_end_time: "18:00:00", appointment_duration_minutes: 60,
};

interface Escena {
  /** Al editar, los días guardados; sin ellos, no se pudieron leer. */
  editar?: { appointment_days?: number[] | null };
  /** Cuántas citas hay por venir cada día; null si no se pudieron leer. */
  citas?: Record<number, number> | null;
}
type Componente = (props: object) => unknown;

/** Como las da la página de editar: una por una. */
const unaPorUna = (porDia: Record<number, number>) => Object.entries(porDia).flatMap(([dia, cuantas]) =>
  Array.from({ length: cuantas }, () => ({ dia: Number(dia), empieza: "10:00", termina: "11:00" })));

async function montar({ editar, citas }: Escena = {}) {
  const recargar = espia();
  const suyo = pintorDeCliente();
  const { DiasQueAtiende } = await cargarReal<{ DiasQueAtiende: Componente }>("app/(marketplace)/vender/dias-que-atiende.tsx", {
    stubs: { react: suyo.react, "next/navigation": { useRouter: () => ({ refresh: recargar }) } },
  });

  const pintor = pintorDeCliente();
  const enviados: FormData[] = [];
  // Con un error el formulario se queda abierto y se puede volver a enviar.
  const guardar = async (datos: FormData) => { enviados.push(datos); return { error: "Fallo de prueba" }; };
  let envio: unknown;
  const { ProductForm } = await cargarReal<{ ProductForm: Componente }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: {
        ...pintor.react,
        startTransition: (accion: () => unknown) => { envio = accion(); },
        useId: () => "id",
        useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer(),
      },
      "next/dynamic": { default: () => () => null },
      "@/lib/supabase/client": { createClient: () => ({ storage: { from: () => ({}) } }) },
      "./actions": { createProduct: guardar, updateProductFull: (_id: string, datos: FormData) => guardar(datos) },
      "./dias-que-atiende": { DiasQueAtiende },
    },
    aislarEntrada: {
      reales: ["./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/auth/con-tope", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
    globales: { FormData: class { constructor() { return delNavegador(); } } },
  });
  const props = {
    userId: "v1", mode: editar ? "edit" : "create", decimalesAproximada: 2, citasPorVenir: citas && unaPorUna(citas),
    initialValues: { ...VALORES, ...editar } as Record<string, unknown>,
  };
  const formulario = pintor.montar(ProductForm, props);
  const dias = suyo.montar(() => {
    const [elemento] = buscarElementos(formulario.arbol(), DiasQueAtiende);
    return elemento ? DiasQueAtiende(elemento.props!) : null;
  }, {});
  const botones = () => buscarElementos(dias.arbol(), "button").filter((boton) => boton.props?.["aria-pressed"] !== undefined);
  function delNavegador(): FormData {
    const datos = new FormData();
    for (const arbol of [formulario.arbol(), dias.arbol()]) {
      for (const { props: campo } of [...buscarElementos(arbol, "select"), ...buscarElementos(arbol, "input")]) {
        if (typeof campo?.name === "string" && (campo.type === undefined || campo.type === "hidden")) datos.set(campo.name, String(campo.value ?? ""));
      }
    }
    return datos;
  }
  return {
    botones,
    encendidos: () => botones().filter((boton) => boton.props?.["aria-pressed"] === true).map((boton) => boton.props?.["aria-label"]),
    tocar: dias.tocar,
    leer: () => textoDe(dias.arbol()),
    /** Lo que se anuncia al cambiar. */
    aviso: () => buscarElementos(dias.arbol(), "div").filter(({ props: suyas }) => suyas?.role === "status").map(textoDe).join(" "),
    grupo: () => buscarElementos(dias.arbol(), "div").find(({ props: suyas }) => suyas?.role === "group"),
    alternarCitas: interruptorDeCitas,
    recargar,
    /** La página vuelve a leer y el formulario, ya abierto, recibe lo nuevo. */
    llegan: (appointment_days: number[] | null) => { props.initialValues = { ...props.initialValues, appointment_days }; },
    /** Envía y da los días que recibió la acción; undefined si el formulario no los mandó. */
    enviar: async () => {
      const antes = enviados.length;
      const [form] = buscarElementos(formulario.arbol(), "form");
      (form?.props?.onSubmit as (evento: object) => void)({ preventDefault: () => {}, currentTarget: null });
      await envio;
      const datos = enviados[antes];
      assert.ok(datos, "el formulario no se envió");
      return datos.has("appointment_days") ? datos.get("appointment_days") : undefined;
    },
  };
  /** El interruptor «Permitir agendar citas» es un componente propio del formulario. */
  function interruptorDeCitas() {
    const [interruptor] = buscarPorNombre(formulario.arbol(), "InterruptorFormulario");
    (interruptor?.onCambio as () => void)();
  }
}

/** Las props de los componentes con ese nombre, aunque el archivo no los exporte. */
function buscarPorNombre(nodo: unknown, nombre: string): Array<Record<string, unknown>> {
  if (Array.isArray(nodo)) return nodo.flatMap((hijo) => buscarPorNombre(hijo, nombre));
  if (typeof nodo !== "object" || nodo === null || !("props" in nodo)) return [];
  const { type, props } = nodo as { type: unknown; props: Record<string, unknown> };
  return [...(typeof type === "function" && type.name === nombre ? [props] : []), ...buscarPorNombre(props.children, nombre)];
}

test("al publicar, los siete días empiezan encendidos, cada uno con su letra y su nombre completo", async () => {
  const formulario = await montar();
  assert.deepEqual(formulario.encendidos(), SEMANA);
  assert.equal(formulario.botones().map(textoDe).join(" "), "L M M J V S D");
  for (const { props } of formulario.botones()) {
    assert.equal(props?.type, "button", "un botón sin tipo enviaría el formulario");
    assert.match(String(props?.className), /\bh-11 w-11\b/, "44 px");
  }
  const etiqueta = buscarElementos(formulario.grupo(), "p").find(({ props }) => props?.id === formulario.grupo()?.props?.["aria-labelledby"]);
  assert.equal(textoDe(etiqueta), "Días que atiendo:");
  assert.equal(await formulario.enviar(), "1,2,3,4,5,6,7");
});

test("al publicar se mandan los días que quedan encendidos, y se pueden volver a encender", async () => {
  const formulario = await montar();
  await formulario.tocar("domingo");
  await formulario.tocar("sábado");
  assert.deepEqual(formulario.encendidos(), SEMANA.slice(0, 5));
  assert.equal(await formulario.enviar(), "1,2,3,4,5");
  await formulario.tocar("domingo");
  assert.equal(await formulario.enviar(), "1,2,3,4,5,7");
  await formulario.tocar("sábado");
  assert.deepEqual(formulario.encendidos(), SEMANA);
  assert.equal(await formulario.enviar(), "1,2,3,4,5,6,7");
});

test("el último día encendido no se apaga, y lo dice", async () => {
  const formulario = await montar();
  assert.equal(formulario.aviso(), "Apaga los días que no atiendes.");
  for (const nombre of SEMANA.slice(1)) await formulario.tocar(nombre);
  assert.equal(formulario.aviso(), "Deja al menos un día encendido.");
  await formulario.tocar("lunes");
  assert.deepEqual(formulario.encendidos(), ["lunes"]);
  assert.equal(await formulario.enviar(), "1");
  await formulario.tocar("jueves");
  await formulario.tocar("lunes");
  assert.deepEqual(formulario.encendidos(), ["jueves"]);
});

test("sin citas no se preguntan ni se mandan; al volver a permitirlas siguen los que se eligieron", async () => {
  const formulario = await montar();
  await formulario.tocar("domingo");
  formulario.alternarCitas();
  assert.deepEqual(formulario.botones(), []);
  assert.equal(await formulario.enviar(), undefined);
  formulario.alternarCitas();
  assert.deepEqual(formulario.encendidos(), SEMANA.slice(0, 6));
});

test("al editar abre con los guardados y solo manda los días si se tocan", async () => {
  const formulario = await montar({ editar: { appointment_days: ENTRE_SEMANA } });
  assert.deepEqual(formulario.encendidos(), SEMANA.slice(0, 5));
  // Una pestaña abierta desde hace rato no repite los que leyó al abrirse.
  assert.equal(await formulario.enviar(), undefined);
  await formulario.tocar("sábado");
  assert.equal(await formulario.enviar(), "1,2,3,4,5,6");
  await formulario.tocar("domingo");
  assert.equal(await formulario.enviar(), "1,2,3,4,5,6,7");
});

test("al editar una publicación que atiende todos los días, los siete están encendidos", async () => {
  const formulario = await montar({ editar: { appointment_days: null } });
  assert.deepEqual(formulario.encendidos(), SEMANA);
  assert.equal(await formulario.enviar(), undefined);
});

test("si no se pudieron leer los días guardados lo dice, no los manda y deja reintentar", async () => {
  const formulario = await montar({ editar: {} });
  assert.deepEqual(formulario.botones(), []);
  assert.match(formulario.leer(), /No pudimos leer los días que atiendes\. Si guardas, se quedan como están\./);
  assert.equal(await formulario.enviar(), undefined);
  await formulario.tocar("Reintentar");
  assert.equal(formulario.recargar.llamadas.length, 1);
  formulario.llegan(ENTRE_SEMANA);
  assert.deepEqual(formulario.encendidos(), SEMANA.slice(0, 5));
  assert.doesNotMatch(formulario.leer(), /No pudimos leer/);
});

test("al apagar un día con citas por venir se lee cuántas y que se quedan", async () => {
  const formulario = await montar({ editar: { appointment_days: null }, citas: { 3: 1, 6: 1, 7: 2 } });
  assert.doesNotMatch(formulario.aviso(), /citas? por venir/);
  // El jueves no tiene.
  await formulario.tocar("jueves");
  assert.doesNotMatch(formulario.aviso(), /citas? por venir/);
  await formulario.tocar("domingo");
  assert.match(formulario.aviso(), /Tienes 2 citas por venir en domingo\. Se quedan apartadas: si no puedes atenderlas, cancélalas en «Mis citas»\./);
  await formulario.tocar("sábado");
  assert.match(formulario.aviso(), /Tienes 3 citas por venir en sábado y domingo\./);
  await formulario.tocar("miércoles");
  assert.match(formulario.aviso(), /Tienes 4 citas por venir en miércoles, sábado y domingo\./);
  for (const nombre of ["sábado", "domingo"]) await formulario.tocar(nombre);
  assert.match(formulario.aviso(), /Tienes 1 cita por venir en miércoles\. Se queda apartada: si no puedes atenderla, cancélala en «Mis citas»\./);
  await formulario.tocar("miércoles");
  assert.doesNotMatch(formulario.aviso(), /citas? por venir/);
});

test("si no se pudieron contar las citas por venir, lo dice al apagar un día", async () => {
  const formulario = await montar({ editar: { appointment_days: null }, citas: null });
  assert.doesNotMatch(formulario.aviso(), /No pudimos/);
  await formulario.tocar("domingo");
  assert.match(formulario.aviso(), /No pudimos ver si ya tienes citas los días que apagaste\. Si las hay, se quedan apartadas: revísalas en «Mis citas»\./);
});

test("al publicar todavía no hay citas de las que avisar", async () => {
  const formulario = await montar();
  await formulario.tocar("domingo");
  assert.equal(formulario.aviso(), "Apaga los días que no atiendes.");
});
