/**
 * Editar perfil con la página y el formulario reales. Supabase, Sentry y las
 * acciones del servidor son de mentira.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { SIN_SESION, SIN_SESION_Y_LO_ESCRITO } from "../../../../lib/perfil/sin-sesion";

const COMPRADOR = {
  nombre: "Ana", email: "ana@example.invalid", foto: null, bio: "La bio guardada", ubicacion: null,
  es_vendedor: false, seller_type: "casual", nombre_negocio: null, descripcion_negocio: null,
  metodos_pago_aceptados: null, trust_level: "nuevo", user_id: "u1", username: "ana",
};
const VENDEDOR = { ...COMPRADOR, es_vendedor: true };

/** El formulario montado; `respuesta` es lo que contesta guardar. Si es un error, guardar se cae. */
async function montarFormulario(profile: object, respuesta: object = { success: true }, { sesionCerrada = false, alUsuario = {} } = {}) {
  const pintor = pintorDeCliente();
  const guardar = espia<[FormData]>();
  const cambiarUsuario = espia<[]>();
  const entrar = espia<[]>();
  let hayCambios: () => boolean = () => assert.fail("el formulario no dice si hay cambios");
  let alMontar: Array<() => void> = [];
  const { ProfileForm } = await cargarReal<{ ProfileForm: (props: object) => unknown }>("app/(marketplace)/perfil/profile-form.tsx", {
    stubs: {
      react: { ...pintor.react, useEffect: (efecto: () => void) => { alMontar = [...alMontar, efecto]; } },
      "next/navigation": { useRouter: () => ({ replace: () => {}, refresh: () => {} }) },
      "./actions": {
        updateProfile: async (datos: FormData) => { guardar(datos); if (respuesta instanceof Error) throw respuesta; return respuesta; },
        setUsername: async () => { cambiarUsuario(); return alUsuario; },
      },
      "@/lib/session-events": { invalidateSessionData: () => {} },
      "@/lib/auth/sesion-cerrada": { seCerroLaSesion: async () => sesionCerrada, irAEntrar: entrar },
      "@/hooks/use-salir-sin-guardar": { useSalirSinGuardar: (hay: () => boolean) => { hayCambios = hay; return null; } },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/perfil/inicial-de-nombre", "@/lib/perfil/sin-sesion"] },
    // Sin navegador no hay formulario que leer: lo escrito llega ya como FormData.
    globales: { FormData: class { constructor(escrito?: FormData) { return escrito ?? new FormData(); } } },
  });
  const props = { profile, activeProductCount: 0 };
  const pintado = pintor.montar(ProfileForm, props);
  /** Lo que hay escrito en los campos, que React no conoce si se tocó antes de que cargara. */
  const escribir = (campos: Record<string, string>) => {
    const { ref } = buscarElementos(pintado.arbol(), "form")[0]?.props as { ref: { current: FormData } };
    const escrito = new FormData();
    for (const [campo, valor] of Object.entries(campos)) escrito.set(campo, valor);
    const obligatorios = buscarPorProp(pintado.arbol(), "required", true).map(({ name }) => String(name));
    ref.current = Object.assign(escrito, { reportValidity: () => obligatorios.every((campo) => escrito.get(campo)) });
  };
  return {
    guardar,
    cambiarUsuario,
    entrar,
    hayCambios: () => { pintado.arbol(); return hayCambios(); },
    /** La página trae otro perfil con el formulario ya abierto. */
    repintar: (nuevo: object) => { props.profile = nuevo; },
    arbol: pintado.arbol,
    tocar: pintado.tocar,
    leer: () => textoDe(pintado.arbol()),
    escribir,
    /** La página termina de cargar con esto ya escrito. */
    cargar: (campos: Record<string, string>) => {
      alMontar = [];
      escribir(campos);
      for (const efecto of alMontar) efecto();
    },
    enviar: async (campos: Record<string, string>) => {
      const escrito = new FormData();
      for (const [campo, valor] of Object.entries(campos)) escrito.set(campo, valor);
      const props = buscarElementos(pintado.arbol(), "form")[0]?.props;
      const preventDefault = espia<[]>();
      assert.equal(typeof props?.onSubmit, "function", "solo con `action`, React vacía el formulario al terminar aunque haya error");
      (props?.onSubmit as (evento: object) => void)({ preventDefault, currentTarget: escrito });
      await new Promise((seguir) => setImmediate(seguir));
      assert.equal(preventDefault.llamadas.length, 1, "sin preventDefault React lo envía otra vez por `action`");
    },
  };
}

test("quien no vende ve un enlace para empezar, no una casilla que la base siempre rechaza", async () => {
  const { arbol } = await montarFormulario(COMPRADOR);
  assert.deepEqual(buscarPorProp(arbol(), "name", "es_vendedor"), []);
  assert.equal(buscarPorProp(arbol(), "href", "/empezar-a-vender").length, 1);
});

test("quien ya vende conserva la casilla para apagarlo", async () => {
  const { arbol } = await montarFormulario(VENDEDOR);
  assert.equal(buscarPorProp(arbol(), "name", "es_vendedor")[0]?.checked, true);
  assert.deepEqual(buscarPorProp(arbol(), "href", "/empezar-a-vender"), []);
});

test("a quien ya comprobó su identidad no se le vuelve a pedir", async () => {
  const enlace = async (is_verified: boolean) => {
    const { arbol } = await montarFormulario({ ...VENDEDOR, is_verified });
    return textoDe(buscarPorProp(arbol(), "href", "/seller/verificacion")[0]?.children);
  };
  assert.match(await enlace(true), /^Identidad verificada$/);
  assert.match(await enlace(false), /Verifica tu identidad/);
});

test("de Negocio a Casual avisa qué se borra, y al regresar a Negocio lo escrito sigue ahí", async () => {
  const { arbol, leer, tocar } = await montarFormulario({ ...VENDEDOR, seller_type: "business", nombre_negocio: "Tacos Ana" });
  const nombres = () => buscarPorProp(arbol(), "name", "nombre_negocio");
  const escondido = () => buscarElementos(arbol(), "div").some(({ props }) => props?.className === "hidden");
  const avisa = () => /se borran el nombre y la descripción de tu negocio/.test(leer());
  assert.deepEqual([nombres().length, escondido(), avisa()], [1, false, false]);
  await tocar("CasualVende artículos personales");
  assert.deepEqual([nombres().length, escondido(), avisa()], [1, true, true], "el campo no se quita: ahí está lo escrito");
  await tocar("NegocioRegistra tu tienda");
  assert.deepEqual([nombres().length, escondido(), avisa()], [1, false, false]);
});

test("a quien vende como Casual no se le avisa de un negocio que no tiene", async () => {
  const { leer } = await montarFormulario(VENDEDOR);
  assert.doesNotMatch(leer(), /se borran/);
});

test("si guardar falla, sale el motivo y el formulario no se vacía", async () => {
  const formulario = await montarFormulario(COMPRADOR, { error: "Ese nombre no se puede usar" });
  await formulario.enviar({ username: "ana", nombre: "Ana", bio: "La bio nueva" });
  assert.equal(formulario.guardar.llamadas[0]?.[0].get("bio"), "La bio nueva");
  assert.match(formulario.leer(), /Ese nombre no se puede usar/);
});

test("con el nombre en blanco pide escribirlo y no guarda nada, ni el @", async () => {
  // El campo es obligatorio, pero el navegador da por bueno un espacio.
  const { enviar, guardar, cambiarUsuario, leer, tocar } = await montarFormulario(VENDEDOR);
  await enviar({ username: "ana_nueva", nombre: "   ", es_vendedor: "on" });
  assert.match(leer(), /Escribe tu nombre\./);
  assert.deepEqual([guardar.llamadas, cambiarUsuario.llamadas], [[], []]);
  await enviar({ username: "ana", nombre: "Ana", es_vendedor: "on" });
  assert.equal(guardar.llamadas.length, 1, "al corregirlo se puede guardar");
  await assert.rejects(tocar("Entrar"));
});

for (const [caso, respuesta, opciones] of [
  ["el servidor lo dice", { error: "No autenticado" }, {}],
  ["lo dice al cambiar el @", {}, { alUsuario: { error: "No autenticado" } }],
  ["la petición se cae", new TypeError("Failed to fetch"), { sesionCerrada: true }],
] as const) {
  test(`si la sesión se cerró, lo dice y deja entrar (${caso})`, async () => {
    const { enviar, entrar, leer, tocar } = await montarFormulario(COMPRADOR, respuesta, opciones);
    await enviar({ username: caso.includes("@") ? "ana_nueva" : "ana", nombre: "Ana" });
    // Al irse a entrar se pierde lo escrito, así que lo dice antes.
    assert.ok(leer().includes(SIN_SESION_Y_LO_ESCRITO), leer());
    assert.match(SIN_SESION_Y_LO_ESCRITO, /Copia lo que escribiste/);
    assert.doesNotMatch(leer(), /conexión|No autenticado|3 a 30 caracteres/);
    await tocar("Entrar");
    assert.equal(entrar.llamadas.length, 1);
  });
}

test("sin conexión sigue diciendo que revise la conexión, sin mandar a entrar", async () => {
  const { enviar, leer, tocar } = await montarFormulario(COMPRADOR, new TypeError("Failed to fetch"));
  await enviar({ username: "ana", nombre: "Ana" });
  assert.match(leer(), /Revisa tu conexión/);
  await assert.rejects(tocar("Entrar"));
});

test("solo hay algo sin guardar si algo cambió, y ya no después de guardarlo", async () => {
  const guardado = { username: "ana", nombre: "Ana", bio: "La bio guardada", foto: "" };
  const { cargar, enviar, escribir, hayCambios } = await montarFormulario(COMPRADOR);
  assert.equal(hayCambios(), false, "todavía no carga");
  cargar(guardado);
  assert.equal(hayCambios(), false);
  for (const cambio of [{ bio: "Otra" }, { foto: "https://x.invalid/nueva.jpg" }, { username: "ana_nueva" }]) {
    escribir({ ...guardado, ...cambio });
    assert.equal(hayCambios(), true, JSON.stringify(cambio));
  }
  escribir(guardado);
  assert.equal(hayCambios(), false, "lo dejó como estaba");
  escribir({ ...guardado, bio: "Otra" });
  await enviar({ ...guardado, bio: "Otra" });
  assert.equal(hayCambios(), false, "ya se guardó");
});

test("si no se pudo guardar, sigue sin guardarse", async () => {
  const guardado = { username: "ana", nombre: "Ana", bio: "La bio guardada" };
  const { cargar, enviar, escribir, hayCambios } = await montarFormulario(COMPRADOR, { error: "Ese nombre no se puede usar" });
  cargar(guardado);
  escribir({ ...guardado, bio: "Otra" });
  await enviar({ ...guardado, bio: "Otra" });
  assert.equal(hayCambios(), true);
});

test("lo enviado antes de que cargue la página no se pierde", async () => {
  // React solo retiene ese envío si el formulario tiene una función en `action`.
  const { arbol } = await montarFormulario(COMPRADOR);
  assert.equal(typeof buscarElementos(arbol(), "form")[0]?.props?.action, "function");
});

test("si falla lo enviado antes de que cargue la página, tampoco se vacía", async () => {
  // Al terminar lo que retuvo, React reinicia el formulario aunque haya error.
  const { arbol } = await montarFormulario(COMPRADOR);
  const preventDefault = espia<[]>();
  (buscarElementos(arbol(), "form")[0]?.props?.onReset as (evento: object) => void)({ preventDefault });
  assert.equal(preventDefault.llamadas.length, 1);
});

test("lo enviado antes de que cargue la página vuelve a los campos largos, que React devuelve a lo guardado", async () => {
  const { arbol } = await montarFormulario({ ...VENDEDOR, seller_type: "business" }, { error: "Ese nombre no se puede usar" });
  const enPantalla = ["bio", "descripcion_negocio"].map((name) => ({ name, value: "Lo guardado", defaultValue: "Lo guardado", style: {}, scrollHeight: 40 }));
  for (const campo of enPantalla) (buscarPorProp(arbol(), "name", campo.name)[0]?.ref as { current: object }).current = campo;
  const enviado = new FormData();
  for (const [campo, valor] of Object.entries({ username: "ana", nombre: "Ana", es_vendedor: "on", bio: "La bio nueva", descripcion_negocio: "Pan del día" })) enviado.set(campo, valor);
  await (buscarElementos(arbol(), "form")[0]?.props?.action as (enviado: FormData) => Promise<void>)(enviado);
  assert.deepEqual(enPantalla.map(({ value }) => value), ["La bio nueva", "Pan del día"]);
});

for (const { caso, defaultValue, value, queda } of [
  // Con el campo vacío en la base, React deja lo escrito al cargar.
  { caso: "lo que se siguió escribiendo después de enviar no se cambia por lo enviado", defaultValue: "", value: "Hago pan y café", queda: "Hago pan y café" },
  // El campo contesta con `\n` aunque lo guardado traiga `\r\n`.
  { caso: "un texto guardado con saltos de Windows también vuelve a lo enviado", defaultValue: "Uno\r\nDos", value: "Uno\nDos", queda: "Hago pan" },
]) {
  test(caso, async () => {
    const { arbol } = await montarFormulario({ ...COMPRADOR, bio: defaultValue }, { error: "Ese nombre no se puede usar" });
    const bio = { name: "bio", value, defaultValue, style: {}, scrollHeight: 40 };
    (buscarPorProp(arbol(), "name", "bio")[0]?.ref as { current: object }).current = bio;
    const enviado = new FormData();
    for (const [campo, valor] of Object.entries({ username: "ana", nombre: "Ana", bio: "Hago pan" })) enviado.set(campo, valor);
    await (buscarElementos(arbol(), "form")[0]?.props?.action as (enviado: FormData) => Promise<void>)(enviado);
    assert.equal(bio.value, queda);
  });
}

test("lo que se toca antes de que cargue la página no vuelve atrás al volver a pintar", async () => {
  const { arbol, cargar } = await montarFormulario(VENDEDOR);
  // La casilla apagada no viaja.
  cargar({ username: "ana_lopez", nombre: "Ana" });
  assert.equal(buscarPorProp(arbol(), "name", "username")[0]?.value, "ana_lopez");
  assert.equal(buscarPorProp(arbol(), "name", "es_vendedor")[0]?.checked, false);
});

test("con el aviso de desactivar abierto, se guarda lo que se corrige y no la copia de antes", async () => {
  const { enviar, escribir, tocar, guardar } = await montarFormulario(VENDEDOR);
  await enviar({ username: "ana", nombre: "Ana", bio: "La bio nueva" });
  escribir({ username: "ana", nombre: "Ana María", bio: "La bio nueva" });
  await tocar("Desactivar Modo Vendedor");
  assert.equal(guardar.llamadas.length, 1);
  assert.equal(guardar.llamadas[0]?.[0].get("nombre"), "Ana María");
});

test("con el aviso de desactivar abierto, si se borra el nombre no se guarda sin él", async () => {
  const { enviar, escribir, tocar, guardar, leer } = await montarFormulario(VENDEDOR);
  await enviar({ username: "ana", nombre: "Ana" });
  escribir({ username: "ana", nombre: "" });
  await tocar("Desactivar Modo Vendedor");
  assert.deepEqual(guardar.llamadas, []);
  assert.match(leer(), /tus publicaciones se pausarán/, "el aviso sigue abierto para confirmarlo al corregir");
});

test("si la página se repinta cuando ya vende en otra pantalla, nadie le pide desactivar nada", async () => {
  // Cambiar el @ la repinta, y ahí llega el perfil de ahora.
  const { arbol, enviar, guardar, leer, repintar } = await montarFormulario(COMPRADOR);
  const seAbrio = () => buscarPorProp(arbol(), "name", "es_vendedor_al_abrir")[0]?.value;
  assert.equal(seAbrio(), "no");
  repintar(VENDEDOR);
  assert.equal(seAbrio(), "no");
  await enviar({ username: "ana", nombre: "Ana" });
  assert.doesNotMatch(leer(), /tus publicaciones se pausarán/);
  assert.equal(guardar.llamadas.length, 1);
});

test("si se desactivó y fallaron los enlaces, el formulario parte de lo que quedó guardado", async () => {
  // Con «si», volver a marcar la casilla parecería no haberla tocado y no la encendería.
  for (const [respuesta, dice, paraEmpezar] of [[{ error: "Fallaron los enlaces", perfilGuardado: true }, "no", 1], [{ error: "No se guardó" }, "si", 0]] as const) {
    const { arbol, enviar, escribir, tocar } = await montarFormulario(VENDEDOR, respuesta);
    await enviar({ username: "ana", nombre: "Ana" });
    escribir({ username: "ana", nombre: "Ana" });
    await tocar("Desactivar Modo Vendedor");
    assert.equal(buscarPorProp(arbol(), "name", "es_vendedor_al_abrir")[0]?.value, dice);
    assert.equal(buscarPorProp(arbol(), "href", "/empezar-a-vender").length, paraEmpezar);
  }
});

test("dice con qué modo vendedor se abrió, para que uno viejo no lo cambie", async () => {
  for (const [perfil, dice] of [[COMPRADOR, "no"], [VENDEDOR, "si"]] as const) {
    const { arbol } = await montarFormulario(perfil);
    assert.equal(buscarPorProp(arbol(), "name", "es_vendedor_al_abrir")[0]?.value, dice);
  }
});

test("tocar la foto no quita el aviso de que el perfil no se guardó", async () => {
  const { arbol, enviar, leer } = await montarFormulario(COMPRADOR, { error: "Ese nombre no se puede usar" });
  const avisoDeLaFoto = (texto: string) => (buscarPorProp(arbol(), "conRecorte", true)[0]?.onError as (texto: string) => void)(texto);
  await enviar({ username: "ana", nombre: "Ana" });
  avisoDeLaFoto("");
  assert.match(leer(), /Ese nombre no se puede usar/);
  avisoDeLaFoto("No se pudo subir la foto.");
  assert.match(leer(), /Ese nombre no se puede usar/);
  assert.match(leer(), /No se pudo subir la foto\./);
});

test("si la sesión se cerró al subir la foto, también dice que copie lo escrito, y deja entrar", async () => {
  const { arbol, entrar, leer, tocar } = await montarFormulario(COMPRADOR);
  (buscarPorProp(arbol(), "conRecorte", true)[0]?.onError as (texto: string) => void)(SIN_SESION);
  assert.ok(leer().includes(SIN_SESION_Y_LO_ESCRITO), leer());
  await tocar("Entrar");
  assert.equal(entrar.llamadas.length, 1);
});

test("cancelar el aviso de desactivar tampoco vacía el formulario ni guarda", async () => {
  const formulario = await montarFormulario(VENDEDOR);
  await formulario.enviar({ username: "ana", nombre: "Ana", bio: "La bio nueva" });
  assert.match(formulario.leer(), /tus publicaciones se pausarán/);
  await formulario.tocar("Cancelar");
  assert.doesNotMatch(formulario.leer(), /tus publicaciones se pausarán/);
  assert.deepEqual(formulario.guardar.llamadas, []);
});

/** La página, con lo que contesta la lectura del perfil. */
async function abrirPagina(lectura: { data: object | null; error: object | null }) {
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
    then: (seguir: (valor: object) => void) => seguir({ count: 3 }),
  };
  const { default: Pagina } = await cargarReal<{ default: (props: object) => Promise<unknown> }>("app/(marketplace)/perfil/editar/page.tsx", {
    stubs: {
      "next/navigation": { redirect: (destino: string) => assert.fail(`no tenía que ir a ${destino}`) },
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: "u1", email: "ana@example.invalid" } } }) },
          from: () => consulta,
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
  const props = formularios[0]?.props as { profile: { bio: string }; activeProductCount: number };
  assert.equal(props.profile.bio, "La bio guardada");
  assert.equal(props.activeProductCount, 3);
  assert.deepEqual(sentry.captureException.llamadas, []);
});
