/**
 * Editar perfil con la página y el formulario reales. Supabase, Sentry y las
 * acciones del servidor son de mentira.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { OTRA_CUENTA } from "../../../../lib/cuentas/otra-cuenta";
import { SIN_SESION, SIN_SESION_Y_LO_ESCRITO } from "../../../../lib/perfil/sin-sesion";

const COMPRADOR = {
  nombre: "Ana", email: "ana@example.invalid", foto: null, bio: "La bio guardada", ubicacion: null,
  es_vendedor: false, seller_type: "casual", nombre_negocio: null, descripcion_negocio: null,
  metodos_pago_aceptados: null, trust_level: "nuevo", user_id: "u1", username: "ana",
};
const VENDEDOR = { ...COMPRADOR, es_vendedor: true };

/** Los pasos se pintan con el perfil real y las acciones simuladas. */
async function montarFormulario(
  profile: object,
  respuesta: object = { saved: {}, fieldErrors: {} },
  tieneConfirmacionVisibilidad = false,
  { sesionCerrada = false, activeProductCount = 0 }: { sesionCerrada?: boolean; activeProductCount?: number | null } = {},
) {
  const pintor = pintorDeCliente();
  const guardar = espia<[FormData]>();
  const entrar = espia<[]>();
  const push = espia<[string]>();
  const regresar = espia<[]>();
  let ruta = "?seccion=negocio";
  let respuestaActual = respuesta;
  let montado = true;
  let hayCambios: () => boolean = () => assert.fail("el formulario no consulta cambios al salir");
  let escapeActivo = false;
  let cerrarEscape: () => void = () => {};
  const location = { pathname: "/perfil/editar", get search() { return ruta; } };
  const direcciones: string[] = [];
  let estado: unknown = null;
  const cambiarRuta = (nuevo: unknown, _: unknown, destino?: string) => {
    estado = nuevo;
    if (destino === undefined) return;
    direcciones.push(destino);
    ruta = new URL(destino, "https://test.invalid").search;
  };
  const { ProfileForm } = await cargarReal<{ ProfileForm: (props: object) => unknown }>("app/(marketplace)/perfil/profile-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: () => montado, useLayoutEffect: () => {} },
      "next/navigation": { useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams(ruta) },
      "./editar/actions": { saveProfileEdits: async (datos: FormData) => { guardar(datos); if (respuestaActual instanceof Error) throw respuestaActual; return respuestaActual; } },
      "@/hooks/use-salir-sin-guardar": { useSalirSinGuardar: (hay: () => boolean) => { hayCambios = hay; return null; } },
      "@/hooks/use-cerrar-con-escape": { useCerrarConEscape: (activo: boolean, cerrar: () => void) => { escapeActivo = activo; cerrarEscape = cerrar; } },
      "@/lib/session-events": { invalidateSessionData: () => {} },
      "@/lib/auth/sesion-cerrada": { seCerroLaSesion: async () => sesionCerrada, irAEntrar: entrar },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/perfil/inicial-de-nombre", "@/lib/perfil/sin-sesion", "@/lib/navigation/al-regresar", "./editar/profile-edit-fields", "./editar/profile-edits"] },
    globales: {
      document: { activeElement: null },
      window: { location, history: { get state() { return estado; }, pushState: cambiarRuta, replaceState: cambiarRuta, back: regresar }, scrollTo: () => {}, addEventListener: () => {}, removeEventListener: () => {} },
    },
  });
  const props = { userId: "cuenta-de-ana", profile, activeProductCount, tieneConfirmacionVisibilidad };
  const pintado = pintor.montar(ProfileForm, props);
  const cambiarCampo = (campo: string, valor: string, seccion = "datos-personales") => {
    ruta = `?seccion=${seccion}&campo=${campo}`;
    const editor = buscarPorProp(pintado.arbol(), "field", campo)[0];
    (editor?.onChange as (valor: string) => void)(valor);
  };
  return {
    guardar, entrar, push, regresar, direcciones, arbol: pintado.arbol,
    direccion: () => location.pathname + location.search,
    hayCambios: () => { pintado.arbol(); return hayCambios(); },
    escape: () => { pintado.arbol(); return { activo: escapeActivo, cerrar: cerrarEscape }; },
    leer: () => textoDe(pintado.arbol()),
    repintar: (nuevo: object) => { props.profile = nuevo; },
    ruta: (nueva: string) => { ruta = nueva; },
    montaje: (listo: boolean) => { montado = listo; },
    cambiarCampo,
    responder: (nueva: object) => { respuestaActual = nueva; },
    editarModo: (valor: boolean) => {
      ruta = "?seccion=negocio";
      const control = buscarPorProp(pintado.arbol(), "label", "Modo Vendedor")[0];
      (control?.onChange as (valor: boolean) => void)(valor);
    },
    enviarCampo: async (campo: string) => {
      ruta = `?seccion=datos-personales&campo=${campo}`;
      const editor = buscarPorProp(pintado.arbol(), "field", campo)[0];
      (editor?.onSubmit as () => void)();
      await new Promise((seguir) => setImmediate(seguir));
    },
    tocar: async (nombre: string) => {
      await pintado.tocar(nombre);
      await new Promise((seguir) => setImmediate(seguir));
    },
  };
}

test("quien no vende ve el alta oficial, quien vende conserva la opción de apagar", async () => {
  const comprador = await montarFormulario(COMPRADOR);
  assert.equal(buscarPorProp(comprador.arbol(), "href", "/empezar-a-vender").length, 1);
  assert.deepEqual(buscarPorProp(comprador.arbol(), "label", "Modo Vendedor"), []);
  const vendedor = await montarFormulario(VENDEDOR);
  assert.equal(buscarPorProp(vendedor.arbol(), "label", "Modo Vendedor")[0]?.checked, true);
  assert.deepEqual(buscarPorProp(vendedor.arbol(), "href", "/empezar-a-vender"), []);
});

test("a quien ya comprobó su identidad no se le vuelve a pedir", async () => {
  const enlace = async (is_verified: boolean) => {
    const { arbol } = await montarFormulario({ ...VENDEDOR, is_verified });
    return textoDe(buscarPorProp(arbol(), "href", "/seller/verificacion")[0]?.children);
  };
  assert.match(await enlace(true), /^Identidad verificada$/);
  assert.match(await enlace(false), /Verifica tu identidad/);
});

test("si falla el guardado, conserva el borrador y distingue el campo que falló", async () => {
  const formulario = await montarFormulario(COMPRADOR, { saved: {}, fieldErrors: { bio: "Ese texto no se puede usar" } });
  formulario.cambiarCampo("bio", "La bio nueva");
  await formulario.enviarCampo("bio");
  assert.equal(formulario.guardar.llamadas[0]?.[0].get("bio"), "La bio nueva");
  const editor = buscarPorProp(formulario.arbol(), "field", "bio")[0];
  assert.equal(editor?.value, "La bio nueva");
  assert.equal(editor?.error, "Ese texto no se puede usar");
});

for (const [caso, respuesta, opciones] of [
  ["el servidor lo dice", { saved: {}, fieldErrors: {}, error: "Tu sesión terminó. Vuelve a iniciar sesión para guardar." }, {}],
  ["la petición se cae", new TypeError("Failed to fetch"), { sesionCerrada: true }],
] as const) {
  test(`si la sesión se cerró al guardar, lo dice y deja entrar (${caso})`, async () => {
    const formulario = await montarFormulario(COMPRADOR, respuesta, false, opciones);
    formulario.cambiarCampo("nombre", "Ana María");
    await formulario.enviarCampo("nombre");
    assert.ok(formulario.leer().includes(SIN_SESION_Y_LO_ESCRITO), formulario.leer());
    await formulario.tocar("Entrar");
    assert.equal(formulario.entrar.llamadas.length, 1);
  });
}

const tocarRenglon = (arbol: unknown, label: string) => (buscarPorProp(arbol, "label", label)[0]?.onClick as () => void)();

// Con «?seccion=» en la dirección, al regresar de un guardado Next vuelve a pedir la página y las
// secciones dejan de abrir. Con Next de verdad: scripts/test-editar-perfil-next-real.mjs.
test("abrir una sección, abrir un dato y guardarlo no cambian la dirección", async () => {
  const formulario = await montarFormulario(VENDEDOR, { saved: { whatsapp_numero: "2221234567" }, fieldErrors: {} });
  formulario.ruta("");
  tocarRenglon(formulario.arbol(), "Contacto y redes sociales");
  tocarRenglon(formulario.arbol(), "WhatsApp");
  const editor = () => buscarPorProp(formulario.arbol(), "field", "whatsapp_numero")[0];
  (editor()?.onChange as (valor: string) => void)("2221234567");
  (editor()?.onSubmit as () => void)();
  await new Promise((seguir) => setImmediate(seguir));
  assert.equal(formulario.guardar.llamadas.length, 1);
  assert.equal(formulario.regresar.llamadas.length, 1);
  assert.ok(formulario.leer().includes("Cambios guardados en WhatsApp."), formulario.leer());
  assert.deepEqual(formulario.direcciones, []);
});

test("si la sesión se cerró, después de entrar se regresa al mismo dato", async () => {
  const formulario = await montarFormulario(COMPRADOR, { saved: {}, fieldErrors: {}, error: "Tu sesión terminó. Vuelve a iniciar sesión para guardar." });
  formulario.ruta("");
  tocarRenglon(formulario.arbol(), "Datos personales");
  tocarRenglon(formulario.arbol(), "Biografía");
  const editor = () => buscarPorProp(formulario.arbol(), "field", "bio")[0];
  (editor()?.onChange as (valor: string) => void)("La bio nueva");
  (editor()?.onSubmit as () => void)();
  await new Promise((seguir) => setImmediate(seguir));
  await formulario.tocar("Entrar");
  assert.equal(formulario.entrar.llamadas.length, 1);
  assert.equal(formulario.direccion(), "/perfil/editar?seccion=datos-personales&campo=bio");
});

test("dice de qué cuenta es, y si en otra pestaña entró otra conserva lo escrito sin pedir entrar", async () => {
  const formulario = await montarFormulario(COMPRADOR, { saved: {}, fieldErrors: {}, error: OTRA_CUENTA });
  formulario.cambiarCampo("bio", "La bio nueva");
  await formulario.enviarCampo("bio");
  assert.equal(formulario.guardar.llamadas[0]?.[0].get("expectedUserId"), "cuenta-de-ana");
  assert.ok(formulario.leer().includes(OTRA_CUENTA), formulario.leer());
  assert.deepEqual(buscarElementos(formulario.arbol(), "button").filter((boton) => textoDe(boton).includes("Entrar")), []);
  assert.equal(buscarPorProp(formulario.arbol(), "field", "bio")[0]?.value, "La bio nueva");
});

test("si la sesión se cerró al subir la foto, también dice que copie lo escrito, y deja entrar", async () => {
  const formulario = await montarFormulario(COMPRADOR);
  formulario.ruta("?seccion=datos-personales");
  (buscarPorProp(formulario.arbol(), "conRecorte", true)[0]?.onError as (texto: string) => void)(SIN_SESION);
  assert.ok(formulario.leer().includes(SIN_SESION_Y_LO_ESCRITO), formulario.leer());
  await formulario.tocar("Entrar");
  assert.equal(formulario.entrar.llamadas.length, 1);
});

test("antes de hidratar no se puede escribir ni enviar un cambio que se perdería", async () => {
  const formulario = await montarFormulario(VENDEDOR);
  formulario.montaje(false);
  assert.equal(buscarElementos(formulario.arbol(), "fieldset")[0]?.props?.disabled, true);
  for (const campo of ["nombre", "username", "bio"]) {
    formulario.ruta(`?seccion=datos-personales&campo=${campo}`);
    assert.equal(buscarPorProp(formulario.arbol(), "field", campo)[0]?.pending, true);
    assert.equal(buscarElementos(formulario.arbol(), "button")[0]?.props?.disabled, true);
  }
  formulario.montaje(true);
  assert.equal(buscarPorProp(formulario.arbol(), "field", "bio")[0]?.pending, false);
  assert.deepEqual(formulario.guardar.llamadas, []);
});

test("los saltos de línea de Windows cuentan una vez y no marcan un cambio", async () => {
  const formulario = await montarFormulario({ ...COMPRADOR, bio: "Uno\r\nDos" });
  formulario.ruta("?seccion=datos-personales&campo=bio");
  assert.equal(buscarPorProp(formulario.arbol(), "field", "bio")[0]?.value, "Uno\nDos");
  formulario.cambiarCampo("bio", "Uno\nDos");
  assert.equal(buscarElementos(formulario.arbol(), "button")[0]?.props?.disabled, true);
  assert.deepEqual(formulario.guardar.llamadas, []);
});

test("el aviso de desactivar exige confirmación, Escape lo cierra y cancelar conserva los cambios pendientes", async () => {
  const formulario = await montarFormulario(VENDEDOR, { saved: { es_vendedor: false, seller_type: "casual" }, fieldErrors: {} }, false, { activeProductCount: 2 });
  formulario.cambiarCampo("bio", "La bio nueva");
  formulario.editarModo(false);
  await formulario.tocar("Guardar cambios");
  assert.match(formulario.leer(), /pausarán/);
  assert.equal(buscarPorProp(formulario.arbol(), "role", "alertdialog")[0]?.["data-modal-open"], "true");
  assert.equal(formulario.escape().activo, true);
  formulario.escape().cerrar();
  assert.doesNotMatch(formulario.leer(), /pausarán/);
  assert.equal(formulario.escape().activo, false);
  await formulario.tocar("Guardar cambios");
  assert.match(formulario.leer(), /pausarán/);
  assert.deepEqual(formulario.guardar.llamadas, []);
  await formulario.tocar("Cancelar");
  assert.doesNotMatch(formulario.leer(), /pausarán/);
  await formulario.tocar("Guardar cambios");
  await formulario.tocar("Desactivar Modo Vendedor");
  assert.equal(formulario.guardar.llamadas.length, 1);
  assert.deepEqual(Object.fromEntries(formulario.guardar.llamadas[0]![0]), { expectedUserId: "cuenta-de-ana", es_vendedor: "false" });
  formulario.ruta("?seccion=datos-personales&campo=bio");
  assert.equal(buscarPorProp(formulario.arbol(), "field", "bio")[0]?.value, "La bio nueva");
});

for (const [cuantas, dice] of [
  [3, "Tus 3 publicaciones activas se pausarán y dejarán de verse; se conservarán."],
  [1, "Tu publicación activa se pausará y dejará de verse; se conservará."],
  [0, ""],
  [null, "Si tienes publicaciones activas, se pausarán y dejarán de verse; se conservarán."],
] as const) {
  test(`al desactivar con ${cuantas ?? "no se sabe cuántas"} activas, dice una sola vez qué les pasa`, async () => {
    const formulario = await montarFormulario(VENDEDOR, undefined, false, { activeProductCount: cuantas });
    formulario.editarModo(false);
    await formulario.tocar("Guardar cambios");
    const [descripcion] = buscarPorProp(formulario.arbol(), "id", "disable-seller-description");
    const texto = textoDe(descripcion?.children);
    assert.ok(texto.startsWith(`${dice}Tus enlaces de contacto y redes se quitarán de tu perfil público.`), texto);
    assert.doesNotMatch(texto.slice(dice.length), /pausar|activas?\b/);
  });
}

test("useSalirSinGuardar refleja cambios pendientes y Volver al perfil usa ConfirmacionCuenta", async () => {
  const formulario = await montarFormulario(COMPRADOR, { saved: { bio: "Bio actualizada" }, fieldErrors: {} });
  formulario.ruta("");
  assert.equal(formulario.hayCambios(), false);
  (buscarPorProp(formulario.arbol(), "aria-label", "Volver al perfil")[0]?.onClick as () => void)();
  assert.deepEqual(formulario.push.llamadas, [["/perfil"]]);

  formulario.cambiarCampo("bio", "Bio actualizada");
  assert.equal(formulario.hayCambios(), true);
  formulario.ruta("");
  (buscarPorProp(formulario.arbol(), "aria-label", "Volver al perfil")[0]?.onClick as () => void)();
  assert.equal(formulario.push.llamadas.length, 1);
  const pregunta = () => buscarPorProp(formulario.arbol(), "titulo", "¿Salir sin guardar?")[0]!;
  assert.equal(pregunta().open, true);
  assert.equal(pregunta().cancelar, "Seguir editando");
  (pregunta().onClose as () => void)();
  assert.equal(pregunta().open, false);
  assert.equal(formulario.push.llamadas.length, 1);

  (buscarPorProp(formulario.arbol(), "aria-label", "Volver al perfil")[0]?.onClick as () => void)();
  (pregunta().onConfirmar as () => void)();
  assert.deepEqual(formulario.push.llamadas, [["/perfil"], ["/perfil"]]);

  formulario.cambiarCampo("bio", "La bio guardada");
  assert.equal(formulario.hayCambios(), false);
  formulario.cambiarCampo("bio", "Bio actualizada");
  assert.equal(formulario.hayCambios(), true);
  await formulario.enviarCampo("bio");
  assert.equal(formulario.hayCambios(), false);
});

test("desactivar y reactivar descarta el borrador de contacto, conserva el personal", async () => {
  const formulario = await montarFormulario({ ...VENDEDOR, instagram_usuario: "original" }, {
    saved: { es_vendedor: false, seller_type: "casual", instagram_usuario: null }, fieldErrors: {},
  }, true);
  formulario.cambiarCampo("instagram_usuario", "borrador_contacto", "contacto");
  formulario.cambiarCampo("bio", "Mi borrador personal");
  formulario.editarModo(false);
  await formulario.tocar("Guardar cambios");
  await formulario.tocar("Desactivar Modo Vendedor");
  formulario.responder({ saved: { es_vendedor: true }, fieldErrors: {} });
  formulario.editarModo(true);
  // El alta necesita una confirmación ya existente para mostrar el interruptor.
  await formulario.tocar("Guardar cambios");
  formulario.ruta("?seccion=contacto&campo=instagram_usuario");
  assert.equal(buscarPorProp(formulario.arbol(), "field", "instagram_usuario")[0]?.value, "");
  formulario.ruta("?seccion=datos-personales&campo=bio");
  assert.equal(buscarPorProp(formulario.arbol(), "field", "bio")[0]?.value, "Mi borrador personal");
});

test("una repintada del perfil no envía el modo vendedor que se abrió antes", async () => {
  const formulario = await montarFormulario(COMPRADOR);
  formulario.repintar(VENDEDOR);
  formulario.cambiarCampo("nombre", "Ana María");
  await formulario.enviarCampo("nombre");
  assert.deepEqual(Object.fromEntries(formulario.guardar.llamadas[0]![0]), { expectedUserId: "cuenta-de-ana", nombre: "Ana María" });
});

test("el fallo general del guardado no se borra al quitar el aviso de la foto", async () => {
  const formulario = await montarFormulario(COMPRADOR, { saved: {}, fieldErrors: {}, error: "No se guardó el perfil" });
  formulario.cambiarCampo("nombre", "Ana María");
  await formulario.enviarCampo("nombre");
  formulario.ruta("?seccion=datos-personales");
  const aviso = (texto: string) => (buscarPorProp(formulario.arbol(), "conRecorte", true)[0]?.onError as (texto: string) => void)(texto);
  aviso("No se pudo procesar la foto.");
  assert.match(formulario.leer(), /No se guardó el perfil/);
  assert.match(formulario.leer(), /No se pudo procesar la foto/);
  aviso("");
  assert.match(formulario.leer(), /No se guardó el perfil/);
  assert.doesNotMatch(formulario.leer(), /No se pudo procesar la foto/);
});

/** La página, con lo que contesta la lectura del perfil. */
async function abrirPagina(lectura: { data: object | null; error: object | null }, conteo: object = { count: 3, error: null }) {
  const Formulario = () => null;
  const sentry = sentryEspia();
  let columnas: string[] = [];
  const filtros: Record<string, unknown> = {};
  const consulta = {
    select: (pedidas: string) => {
      columnas = [...columnas, ...pedidas.split(", ")];
      return consulta;
    },
    eq: (columna: string, valor: unknown) => {
      filtros[columna] = valor;
      return consulta;
    },
    single: async () => lectura,
    then: (seguir: (valor: object) => void) => seguir(conteo),
  };
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<unknown> }>("app/(marketplace)/perfil/editar/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (destino: string) => assert.fail(`no tenía que ir a ${destino}`) },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: "u1", email: "ana@example.invalid" } } }) },
          from: () => consulta,
          rpc: async () => ({ data: true, error: null }),
        }),
      },
      "../profile-form": { ProfileForm: Formulario },
    },
    aislarEntrada: { reales: [] },
    globales: { console: { error: () => {} } },
  });
  const arbol = await Pagina({ searchParams: Promise.resolve({}) });
  return { arbol, sentry, columnas, filtros, formularios: buscarElementos(arbol, Formulario) };
}

const CORTE = { code: "57014", message: "canceling statement due to statement timeout" };

for (const [caso, error] of [["falla", CORTE], ["no trae nada", null]] as const) {
  test(`si la lectura del perfil ${caso}, no sale un formulario vacío que al guardarse borre datos`, async () => {
    const { arbol, sentry, formularios } = await abrirPagina({ data: null, error });
    assert.deepEqual(formularios, []);
    assert.match(textoDe(arbol), /No pudimos cargar tu perfil/);
    assert.equal(buscarPorProp(arbol, "href", "/perfil/editar")[0]?.prefetch, false);
    assert.equal(sentry.captureException.llamadas.length, 1);
  });
}

test("si no se pudieron contar las activas, el formulario se abre sin decir que son cero, y se reporta", async () => {
  // Al contar sin pedir filas, la respuesta puede llegar sin número y sin error.
  for (const [error, reportes] of [[CORTE, 1], [null, 0]] as const) {
    const { sentry, formularios } = await abrirPagina({ data: VENDEDOR, error: null }, { count: null, error });
    assert.equal(formularios[0]?.props?.activeProductCount, null);
    assert.equal(sentry.captureException.llamadas.length, reportes);
  }
});

test("la página pide si la identidad está verificada", async () => {
  const { columnas } = await abrirPagina({ data: VENDEDOR, error: null });
  assert.ok(columnas.includes("is_verified"));
});

test("las activas que cuenta el formulario son las que ve cualquiera: una en revisión no", async () => {
  const { filtros } = await abrirPagina({ data: VENDEDOR, error: null });
  assert.equal(filtros.estatus, "disponible");
  assert.equal(filtros.is_hidden, false);
});

test("con el perfil leído, el formulario recibe lo guardado", async () => {
  const { sentry, formularios } = await abrirPagina({ data: VENDEDOR, error: null });
  const props = formularios[0]?.props as { userId: string; profile: { bio: string }; activeProductCount: number };
  assert.equal(props.userId, "u1");
  assert.equal(props.profile.bio, "La bio guardada");
  assert.equal(props.activeProductCount, 3);
  assert.deepEqual(sentry.captureException.llamadas, []);
});
