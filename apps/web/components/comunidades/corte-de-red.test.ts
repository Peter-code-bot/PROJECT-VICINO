/**
 * Lo que pasa en las pantallas de una comunidad cuando la llamada se corta.
 *
 * Una accion del servidor contesta { error } cuando la base dice que no, pero
 * LANZA si la peticion no llega o se pierde la respuesta. Sin atraparlo, lo que
 * venia despues no corria: la fila no volvia, el boton se quedaba girando y el
 * dialogo no se podia cerrar.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  MENSAJE_ENLACE_SIN_CONFIRMAR,
  MENSAJE_GENERICO,
  MENSAJE_LISTA_SIN_CONEXION,
  MENSAJE_SE_PUEDE_REPETIR,
} from "../../lib/comunidades/errores";
import { MENSAJE_OTRA_VERSION } from "../../lib/sin-lanzar";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

type Props = Record<string, unknown> & { onClick?: () => unknown };

const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const ACCIONES = "@/app/(marketplace)/comunidades/actions";
const ACCIONES_MIEMBROS = "@/app/(marketplace)/comunidades/acciones-miembros";
const ACCIONES_INVITACIONES = "@/app/(marketplace)/comunidades/acciones-invitaciones";
const ACCIONES_EVENTOS = "@/app/(marketplace)/comunidades/acciones-eventos";
/** De cada pantalla solo se cargan de verdad estas piezas; lo demas no pinta nada. */
const REALES = [
  "@/hooks/use-infinite-cursor",
  "@/lib/avisar-error",
  "@/lib/cortar-texto",
  "@/lib/sin-lanzar",
  "@/lib/comunidades/borrador-descripcion",
  "@/lib/comunidades/errores",
  "@/lib/comunidades/eventos/vista-evento",
  "@/lib/comunidades/confirmar-nombre",
  "@/lib/comunidades/invitaciones",
  "@/lib/comunidades/miembros",
  "@vicino/shared",
];

const cortada = async () => {
  throw new TypeError("Failed to fetch");
};
/** Lo que lanza Next si la pagina es de un despliegue anterior. */
const deOtraVersion = async () => {
  throw Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });
};
const reposo = () => new Promise((listo) => setImmediate(listo));
/** El aviso de una pagina de la version anterior, con el boton para actualizarla: dentro de la app no hay otro. */
const AVISO_DE_OTRA_VERSION = ["mal", MENSAJE_OTRA_VERSION, "Actualizar"];

/** El sessionStorage de una pestaña: sobrevive a que la pagina se vuelva a cargar. */
function pestana(guardado = new Map<string, string>()) {
  return {
    guardado,
    getItem: (clave: string) => guardado.get(clave) ?? null,
    setItem: (clave: string, valor: string) => void guardado.set(clave, valor),
    removeItem: (clave: string) => void guardado.delete(clave),
  };
}

/** Carga una pantalla con sus acciones cambiadas y apunta avisos y navegaciones. */
async function pantalla<P>(
  archivo: string,
  componente: string,
  props: P,
  acciones: Record<string, unknown>,
  {
    stubs = {},
    primerEfecto = false,
    sessionStorage = pestana(),
  }: { stubs?: Record<string, object>; primerEfecto?: boolean; sessionStorage?: object } = {},
) {
  // Con un tercer dato si el aviso lleva boton: lo que dice.
  const avisos: Array<["bien" | "mal" | "nota", string] | ["mal", string, string]> = [];
  const rutas: string[] = [];
  const pintor = pintorDeCliente();
  // El pintor no corre efectos: solo se corren al montar, y solo en la pantalla que los necesita para verse.
  let montando = primerEfecto;
  const modulo = await cargarReal<Record<string, (props: P) => unknown>>(`components/comunidades/${archivo}`, {
    aislarEntrada: { reales: REALES },
    globales: { document: { body: null, addEventListener() {}, removeEventListener() {} }, sessionStorage },
    stubs: {
      react: {
        ...pintor.react,
        useCallback: (fn: unknown) => fn,
        useId: () => "id",
        startTransition: (fn: () => void) => fn(),
        useEffect: (efecto: () => unknown) => {
          if (montando) efecto();
        },
      },
      sonner: {
        toast: {
          success: (texto: string) => avisos.push(["bien", texto]),
          error: (texto: string, opciones?: { action?: { label: string } }) =>
            avisos.push(opciones?.action ? ["mal", texto, opciones.action.label] : ["mal", texto]),
          info: (texto: string) => avisos.push(["nota", texto]),
        },
      },
      "next/navigation": {
        useRouter: () => ({
          refresh: () => rutas.push("refresh"),
          replace: (ruta: string) => rutas.push(ruta),
          back: () => rutas.push("back"),
        }),
      },
      [ACCIONES]: acciones,
      ...stubs,
    },
  });
  const pintada = pintor.montar(modulo[componente] as (props: P) => unknown, props);
  pintada.arbol();
  montando = false;
  return {
    avisos,
    rutas,
    ...pintada,
    /** Las props del unico elemento cuyo `prop` vale `valor`. */
    uno: (prop: string, valor: unknown): Props => {
      const hallados = buscarPorProp(pintada.arbol(), prop, valor);
      assert.equal(hallados.length, 1, `${prop}=${String(valor)}`);
      return hallados[0] as Props;
    },
    escribir: (tipo: "input" | "textarea" | "select", value: string) => {
      const campo = buscarElementos(pintada.arbol(), tipo)[0]?.props as { onChange: (evento: unknown) => void };
      campo.onChange({ target: { value } });
    },
    enviarFormulario: async () => {
      const formulario = buscarElementos(pintada.arbol(), "form")[0]?.props as { onSubmit: (evento: unknown) => void };
      formulario.onSubmit({ preventDefault: () => {} });
      await reposo();
    },
  };
}

const solicitud = (id: string, user_nombre: string) => ({
  id,
  user_id: `persona-${id}`,
  user_nombre,
  user_foto: "",
  mensaje: null,
  created_at: "2026-12-22T08:00:00Z",
});

for (const [boton, aceptar] of [["Aceptar a Ana", true], ["Rechazar a Ana", false]] as const) {
  test(`solicitudes: si se corta «${boton}», la fila vuelve a su sitio y las demas se pueden resolver`, async () => {
    const pedidas: unknown[] = [];
    let falla = true;
    const cola = await pantalla(
      "admin/solicitudes-cola.tsx",
      "SolicitudesCola",
      { communityId: COMUNIDAD, iniciales: [solicitud("1", "Ana"), solicitud("2", "Beto")], cursor: null },
      {
        cargarSolicitudes: cortada,
        resolverSolicitud: async (pedida: unknown) => {
          pedidas.push(pedida);
          return falla ? cortada() : { data: { status: "aceptada", resueltaPorOtro: false } };
        },
      },
    );
    const todas = ["Rechazar a Ana", "Aceptar a Ana", "Rechazar a Beto", "Aceptar a Beto"];
    assert.deepEqual(cola.botones(), todas);

    await cola.tocar(boton);
    await reposo();
    assert.deepEqual(pedidas, [{ request_id: "1", aceptar, community_id: COMUNIDAD }]);
    assert.deepEqual(cola.avisos, [["mal", MENSAJE_GENERICO]]);
    assert.deepEqual(cola.botones(), todas);

    falla = false;
    await cola.tocar("Aceptar a Beto");
    await reposo();
    assert.deepEqual(cola.botones(), todas.slice(0, 2));
  });
}

test("solicitudes: desde una pagina de la version anterior, el aviso trae el boton para actualizarla", async () => {
  const cola = await pantalla(
    "admin/solicitudes-cola.tsx",
    "SolicitudesCola",
    { communityId: COMUNIDAD, iniciales: [solicitud("1", "Ana")], cursor: null },
    { cargarSolicitudes: cortada, resolverSolicitud: deOtraVersion },
  );
  await cola.tocar("Aceptar a Ana");
  await reposo();
  assert.deepEqual(cola.avisos, [AVISO_DE_OTRA_VERSION]);
});

async function moderadores(nombrarModerador: () => Promise<unknown>) {
  const roles: unknown[][] = [];
  const miembro = { user_id: "ana", nombre: "Ana", foto: "", role: "member", joined_at: "2026-12-01T08:00:00Z" };
  const panel = await pantalla(
    "admin/moderadores-panel.tsx",
    "ModeradoresPanel",
    {
      communityId: COMUNIDAD,
      topeModeradores: 5,
      padron: {
        miembros: [miembro],
        hayMas: false,
        cargandoMas: false,
        cargarMas: async () => {},
        cambiarRol: (...cambio: unknown[]) => roles.push(cambio),
      },
    },
    { nombrarModerador, quitarModerador: cortada },
  );
  return { ...panel, roles };
}

test("moderadores: si se corta «Nombrar», vuelve el rol de antes, los botones siguen vivos y el aviso no afirma que fallo", async () => {
  const panel = await moderadores(cortada);
  await panel.tocar("Nombrar");
  await reposo();
  assert.deepEqual(panel.roles, [["ana", "moderator"], ["ana", "member"]]);
  assert.deepEqual(panel.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
  await panel.tocar("Nombrar");
});

test("moderadores: desde una pagina de la version anterior, el aviso trae el boton para actualizarla", async () => {
  const panel = await moderadores(deOtraVersion);
  await panel.tocar("Nombrar");
  await reposo();
  assert.deepEqual(panel.roles, [["ana", "moderator"], ["ana", "member"]]);
  assert.deepEqual(panel.avisos, [AVISO_DE_OTRA_VERSION]);
});

test("eliminar comunidad: si se corta, el dialogo se puede cancelar y nadie sale de la pagina", async () => {
  const eliminar = await pantalla(
    "admin/eliminar-comunidad.tsx",
    "EliminarComunidad",
    { communityId: COMUNIDAD, nombre: "Vecinos" },
    { archivarComunidad: cortada },
  );
  eliminar.escribir("input", "vecinos");
  await eliminar.enviarFormulario();
  assert.deepEqual(eliminar.avisos, [["mal", MENSAJE_GENERICO]]);
  assert.equal(eliminar.uno("type", "submit").loading, false);
  assert.equal(eliminar.uno("variant", "secondary").disabled, false, "«Cancelar» vuelve a servir");
  assert.deepEqual(eliminar.rutas, []);
});

test("eliminar comunidad: desde una pagina de la version anterior, el aviso trae el boton para actualizarla", async () => {
  const eliminar = await pantalla(
    "admin/eliminar-comunidad.tsx",
    "EliminarComunidad",
    { communityId: COMUNIDAD, nombre: "Vecinos" },
    { archivarComunidad: deOtraVersion },
  );
  eliminar.escribir("input", "vecinos");
  await eliminar.enviarFormulario();
  assert.deepEqual(eliminar.avisos, [AVISO_DE_OTRA_VERSION]);
  assert.deepEqual(eliminar.rutas, []);
});

test("eliminar comunidad: si sale bien, el dialogo sigue ocupado mientras la pagina se va", async () => {
  const eliminar = await pantalla(
    "admin/eliminar-comunidad.tsx",
    "EliminarComunidad",
    { communityId: COMUNIDAD, nombre: "Vecinos" },
    { archivarComunidad: async () => ({ data: { archivada: true } }) },
  );
  eliminar.escribir("input", "vecinos");
  await eliminar.enviarFormulario();
  assert.equal(eliminar.uno("type", "submit").loading, true);
  assert.equal(eliminar.rutas.length, 2);
});

async function administrar(
  respuesta: () => Promise<unknown> = cortada,
  { sessionStorage = pestana() as object, miUserId = "yo", descripcion = "La de antes" } = {},
) {
  return pantalla(
    "admin/admin-panel.tsx",
    "AdminPanel",
    {
      detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion, mi_rol: "owner", es_privada: false },
      centro: null,
      solicitudes: { items: [], cursor: null },
      miembros: { items: [], cursor: null },
      miUserId,
      topeModeradores: 5,
      invitaciones: { items: [] },
      eventos: { items: [] },
    },
    { editarVisibilidad: respuesta, editarDescripcion: respuesta },
    { primerEfecto: true, sessionStorage, stubs: { "./use-padron": { usePadron: () => ({}) } } },
  );
}
const descripcionDe = (panel: Awaited<ReturnType<typeof administrar>>) =>
  panel.uno("aria-label", "Descripción de la comunidad").value;
const RECUPERADA = /Recuperamos lo que estabas escribiendo\. Falta guardarlo\./;

test("administrar: si se corta el cambio de privada, vuelve lo de antes y el aviso no afirma que fallo", async () => {
  const panel = await administrar();
  await (panel.uno("role", "switch").onClick?.() as Promise<void> | undefined);
  await reposo();
  assert.equal(panel.uno("role", "switch")["aria-checked"], false);
  assert.equal(panel.uno("role", "switch").disabled, false);
  assert.deepEqual(panel.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
});

test("administrar: desde una pagina de la version anterior, los dos avisos traen el boton para actualizarla", async () => {
  const panel = await administrar(deOtraVersion);
  await (panel.uno("role", "switch").onClick?.() as Promise<void> | undefined);
  await reposo();
  assert.equal(panel.uno("role", "switch")["aria-checked"], false);
  panel.escribir("textarea", "La nueva");
  await panel.tocar("Guardar");
  await reposo();
  assert.deepEqual(panel.avisos, [AVISO_DE_OTRA_VERSION, AVISO_DE_OTRA_VERSION]);
});

test("administrar: la descripcion a medio escribir sigue ahi al volver a cargar la pagina, y dice que falta guardarla", async () => {
  const sessionStorage = pestana();
  const antes = await administrar(deOtraVersion, { sessionStorage });
  assert.doesNotMatch(textoDe(antes.arbol()), RECUPERADA);
  antes.escribir("textarea", "La nueva");

  const despues = await administrar(cortada, { sessionStorage });
  assert.equal(descripcionDe(despues), "La nueva");
  assert.match(textoDe(despues.arbol()), RECUPERADA);
  // Al seguir escribiendo ya no hace falta decirlo.
  despues.escribir("textarea", "La nueva, mejor");
  assert.doesNotMatch(textoDe(despues.arbol()), RECUPERADA);

  // Borrarla entera tambien es un cambio.
  despues.escribir("textarea", "");
  assert.equal(descripcionDe(await administrar(cortada, { sessionStorage })), "");
  assert.equal(descripcionDe(await administrar(cortada, { sessionStorage, miUserId: "otra" })), "La de antes");
});

test("administrar: sin nada por guardar no queda ninguna descripcion pendiente", async () => {
  const sessionStorage = pestana();
  const panel = await administrar(async () => ({ data: { descripcion: "La nueva" } }), { sessionStorage });
  panel.escribir("textarea", "La nueva");
  panel.escribir("textarea", "La de antes ");
  assert.equal(sessionStorage.guardado.size, 0, "volvio a la que ya estaba guardada");

  panel.escribir("textarea", "La nueva");
  await panel.tocar("Guardar");
  await reposo();
  assert.deepEqual(panel.avisos, [["bien", "Descripción guardada"]]);
  assert.equal(sessionStorage.guardado.size, 0, "se guardo");
});

test("administrar: lo que se escribe mientras se guarda sigue pendiente", async () => {
  const sessionStorage = pestana();
  let contestar: (respuesta: unknown) => void = () => {};
  const panel = await administrar(() => new Promise((listo) => (contestar = listo)), { sessionStorage });
  panel.escribir("textarea", "La nueva");
  const envio = panel.tocar("Guardar");
  panel.escribir("textarea", "La nueva, y algo mas");
  contestar({ data: { descripcion: "La nueva" } });
  await envio;
  await reposo();
  assert.equal(descripcionDe(await administrar(cortada, { sessionStorage })), "La nueva, y algo mas");
});

test("administrar: si se perdio la respuesta pero la descripcion si se guardo, al volver no queda nada pendiente", async () => {
  const sessionStorage = pestana();
  const panel = await administrar(cortada, { sessionStorage });
  panel.escribir("textarea", "La nueva ");
  await panel.tocar("Guardar");
  await reposo();
  assert.equal(sessionStorage.guardado.size, 1);

  // Si no, saldria como «falta guardarla» el dia que alguien mas la cambie.
  const despues = await administrar(cortada, { sessionStorage, descripcion: "La nueva" });
  assert.equal(sessionStorage.guardado.size, 0);
  assert.doesNotMatch(textoDe(despues.arbol()), RECUPERADA);
});

test("administrar: si el navegador no deja guardar nada, la descripcion se escribe y se guarda igual", async () => {
  const cerrado = () => {
    throw new Error("SecurityError");
  };
  const panel = await administrar(async () => ({ data: { descripcion: "La nueva" } }), {
    sessionStorage: { getItem: cerrado, setItem: cerrado, removeItem: cerrado },
  });
  panel.escribir("textarea", "La nueva");
  await panel.tocar("Guardar");
  await reposo();
  assert.deepEqual(panel.avisos, [["bien", "Descripción guardada"]]);
});

test("administrar: si se corta al guardar la descripcion, el boton se libera y el texto se queda", async () => {
  const panel = await administrar();
  panel.escribir("textarea", "La nueva");
  await panel.tocar("Guardar");
  await reposo();
  assert.deepEqual(panel.avisos, [["mal", MENSAJE_GENERICO]]);
  assert.equal(panel.uno("value", "La nueva")["aria-label"], "Descripción de la comunidad");
  await panel.tocar("Guardar");
});

/** El motivo pintado en la pantalla, con el boton de actualizar que va con el. */
function motivoConBoton(arbol: unknown): void {
  assert.ok(textoDe(arbol).includes(MENSAJE_OTRA_VERSION), textoDe(arbol));
  assert.equal(buscarPorProp(arbol, "mensaje", MENSAJE_OTRA_VERSION).length, 1, "va el boton de actualizar");
}

for (const [caso, editarCentro, comprobar] of [
  ["si se corta, la hoja dice que paso", cortada, (arbol: unknown) => assert.ok(textoDe(arbol).includes(MENSAJE_GENERICO))],
  ["desde una pagina de la version anterior, el motivo trae el boton para actualizarla", deOtraVersion, motivoConBoton],
] as const) {
  test(`mover el centro: ${caso}, y se puede cerrar`, async () => {
    let cerrada = 0;
    const hoja = await pantalla(
      "admin/mover-centro-sheet.tsx",
      "MoverCentroSheet",
      {
        open: true,
        onClose: () => (cerrada += 1),
        communityId: COMUNIDAD,
        centro: { lat: 19.04, lng: -98.2 },
        onMovido: () => assert.fail("no se movio"),
      },
      { editarCentro },
      {
        primerEfecto: true,
        stubs: {
          "react-dom": { createPortal: (nodo: unknown) => nodo },
          "framer-motion": { AnimatePresence: () => null, motion: { div: "div" } },
          "next/dynamic": { default: () => () => null },
        },
      },
    );
    await hoja.tocar("Guardar nuevo centro");
    await reposo();
    comprobar(hoja.arbol());
    await hoja.tocar("Cerrar");
    assert.equal(cerrada, 1);
  });
}

test("borrar un comentario: si se corta, el comentario sigue ahi y el dialogo se puede cerrar", async () => {
  const comentario = {
    id: "c1",
    author_id: "yo",
    author_nombre: "Yo",
    author_foto: "",
    cuerpo: "Hola",
    created_at: "2026-12-22T08:00:00Z",
    puedo_borrar: true,
  };
  const hilo = await pantalla(
    "hilo-publicacion.tsx",
    "HiloPublicacion",
    {
      post: { id: "p1", community_id: COMUNIDAD, community_nombre: "Vecinos", comentarios_count: 1 },
      comentarios: [comentario],
      cursor: null,
      currentUser: { id: "yo", nombre: "Yo", foto: null },
      puedoComentar: true,
      puedoModerar: false,
    },
    { cargarComentarios: cortada, comentarPublicacion: cortada, eliminarPublicacion: cortada },
  );
  const dialogo = () =>
    hilo.uno("titulo", "Borrar comentario") as Props & { onConfirmar: () => void; onOpenChange: (abierto: boolean) => void };
  await hilo.tocar("Borrar");
  assert.equal(dialogo().open, true);
  dialogo().onConfirmar();
  await reposo();
  assert.deepEqual(hilo.avisos, [["mal", MENSAJE_GENERICO]]);
  assert.equal(dialogo().pendiente, false);
  assert.ok(hilo.botones().includes("Borrar"), "el comentario no se quita");
  dialogo().onOpenChange(false);
  assert.equal(dialogo().open, false);
});

for (const [etiqueta, compacto] of [["Publicar", false], ["Comentar", true]] as const) {
  test(`«${etiqueta}»: si se corta, lo dice, no da por hecho que fallo y conserva el texto`, async () => {
    let envios = 0;
    const cuadro = await pantalla(
      "post-composer.tsx",
      "PostComposer",
      {
        placeholder: "Escribe",
        communityId: COMUNIDAD,
        autorId: "yo",
        compacto,
        etiquetaBoton: etiqueta,
        accionInteraccion: "publicar_post_comunidad",
        onEnviar: async () => {
          envios += 1;
          return cortada();
        },
      },
      {},
    );
    cuadro.escribir("textarea", "Hola vecinos");
    await cuadro.tocar(etiqueta);
    await reposo();
    assert.equal(envios, 1);
    assert.match(textoDe(cuadro.arbol()), /No sabemos si se envió\. Revisa tu conexión y mira si ya aparece/);
    assert.equal(cuadro.uno("aria-label", "Escribe").value, "Hola vecinos");
    await cuadro.tocar(etiqueta);
    assert.equal(envios, 2, "se puede reintentar");
  });
}

async function miembros(acciones: Record<string, unknown>) {
  const quitadas: string[] = [];
  const seccion = await pantalla(
    "admin/miembros-seccion.tsx",
    "MiembrosSeccion",
    {
      communityId: COMUNIDAD,
      miRol: "owner",
      miUserId: "yo",
      padron: {
        miembros: [{ user_id: "ana", nombre: "Ana", foto: "", role: "member", joined_at: "2026-12-01T08:00:00Z" }],
        hayMas: false,
        cargandoMas: false,
        cargarMas: async () => {},
        quitar: (persona: string) => quitadas.push(persona),
      },
    },
    {},
    {
      primerEfecto: true,
      stubs: {
        [ACCIONES_MIEMBROS]: {
          cargarVetados: async () => ({
            data: {
              items: [{ user_id: "beto", nombre: "Beto", foto: "", vetado_at: "2026-12-20T08:00:00Z" }],
              cursor: null,
            },
          }),
          ...acciones,
        },
      },
    },
  );
  await reposo();
  return { ...seccion, quitadas };
}

test("miembros: si se corta «Sacar», nadie sale de la lista y el dialogo se puede cerrar", async () => {
  const seccion = await miembros({ expulsarMiembro: cortada });
  await seccion.tocar("Sacar a Ana");
  seccion.uno("variant", "danger").onClick?.();
  await reposo();
  assert.deepEqual(seccion.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
  assert.equal(seccion.uno("variant", "danger").loading, false);
  assert.equal(seccion.uno("variant", "secondary").disabled, false, "«Cancelar» vuelve a servir");
  assert.deepEqual(seccion.quitadas, []);
});

for (const [caso, vetar, aviso] of [
  ["sin vetar", false, "Ana ya no estaba en la comunidad."],
  // Quien ya no es miembro no se puede vetar: el aviso no lo da por hecho.
  ["con veto", true, "Ana ya no estaba en la comunidad. Mira en Vetados si quedó vetada."],
] as const) {
  test(`miembros: sacar a quien ya habia salido se da por hecho, ${caso}`, async () => {
    let lecturas = 0;
    const seccion = await miembros({
      expulsarMiembro: async () => ({ error: "Esa persona no es miembro de la comunidad." }),
      cargarVetados: async () => {
        lecturas += 1;
        return { data: { items: [], cursor: null } };
      },
    });
    await seccion.tocar("Sacar a Ana");
    if (!vetar) (seccion.uno("type", "checkbox") as { onChange: (e: unknown) => void }).onChange({ target: { checked: false } });
    seccion.uno("variant", "danger").onClick?.();
    await reposo();
    assert.deepEqual(seccion.quitadas, ["ana"]);
    assert.deepEqual(seccion.avisos, [["nota", aviso]]);
    assert.equal(lecturas, 2, "los vetados se vuelven a pedir");
    assert.equal(buscarPorProp(seccion.arbol(), "open", true).length, 0, "el dialogo se cierra");
  });
}

test("miembros: cualquier otro motivo al sacar se queda en el dialogo y no quita a nadie", async () => {
  const motivo = "Un moderador solo puede sacar a miembros.";
  const seccion = await miembros({ expulsarMiembro: async () => ({ error: motivo }) });
  await seccion.tocar("Sacar a Ana");
  seccion.uno("variant", "danger").onClick?.();
  await reposo();
  assert.deepEqual(seccion.quitadas, []);
  assert.deepEqual(seccion.avisos, [["mal", motivo]]);
  assert.equal(buscarPorProp(seccion.arbol(), "open", true).length, 1);
});

test("miembros: si se corta «Quitar veto», la persona sigue en la lista y el boton vuelve a servir", async () => {
  const seccion = await miembros({ quitarVeto: cortada });
  await seccion.tocar("Quitar veto a Beto");
  await reposo();
  assert.deepEqual(seccion.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
  await seccion.tocar("Quitar veto a Beto");
});

const invitacion = {
  invite_id: "i1",
  token: "de-prueba",
  expira_at: "2027-01-20T08:00:00Z",
  max_usos: null,
  usos: 0,
  entra_directo: true,
  revocada_at: null,
};

async function invitar(acciones: Record<string, unknown>) {
  const seccion = await pantalla(
    "admin/invitar-seccion.tsx",
    "InvitarSeccion",
    { communityId: COMUNIDAD, nombreComunidad: "Vecinos", esPrivada: false, iniciales: { items: [invitacion] } },
    {},
    { stubs: { [ACCIONES_INVITACIONES]: acciones } },
  );
  const fila = () =>
    seccion.uno("nombreComunidad", "Vecinos") as Props & {
      invitacion: { revocada_at: string | null };
      onRevocar: (cual: unknown) => void;
    };
  return { ...seccion, fila };
}

test("invitar: si se corta «Crear enlace», no da por hecho que fallo, lo escrito se queda y el boton vuelve a servir", async () => {
  const seccion = await invitar({ crearInvitacion: cortada, cargarInvitaciones: cortada });
  seccion.escribir("input", "5");
  await seccion.tocar("Crear enlace");
  await reposo();
  assert.deepEqual(seccion.avisos, [["mal", MENSAJE_ENLACE_SIN_CONFIRMAR]]);
  assert.equal(seccion.uno("id", "invitacion-tope").value, "5");
  await seccion.tocar("Crear enlace");
});

test("invitar: si el enlace se creo y se corta la lista, dice las dos cosas y no se pierden los enlaces de antes", async () => {
  const seccion = await invitar({
    crearInvitacion: async () => ({ data: { inviteId: "i2" } }),
    cargarInvitaciones: cortada,
  });
  await seccion.tocar("Crear enlace");
  await reposo();
  // Sin la lista no se ve el enlace nuevo: el texto se queda junto a «Reintentar», para no crear otro.
  const sinLista = "No se pudo cargar la lista. Revisa tu conexión.";
  assert.deepEqual(seccion.avisos, [
    ["mal", sinLista],
    ["bien", "Enlace creado"],
  ]);
  assert.ok(textoDe(seccion.arbol()).includes(sinLista));
  assert.equal(seccion.fila().invitacion.revocada_at, null);
  await seccion.tocar("Crear enlace");
});

test("invitar: si se corta «Revocar», el enlace no se da por revocado y el dialogo se puede cerrar", async () => {
  const seccion = await invitar({ revocarInvitacion: cortada, cargarInvitaciones: cortada });
  const dialogo = () =>
    seccion.uno("titulo", "Revocar enlace") as Props & { onConfirmar: () => void; onOpenChange: (abierto: boolean) => void };
  seccion.fila().onRevocar(seccion.fila().invitacion);
  assert.equal(dialogo().open, true);
  dialogo().onConfirmar();
  await reposo();
  assert.deepEqual(seccion.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
  assert.equal(dialogo().pendiente, false);
  assert.equal(seccion.fila().invitacion.revocada_at, null);
  dialogo().onOpenChange(false);
  assert.equal(dialogo().open, false);
});

test("los avisos de Administrar no piden recargar: dentro de la app esa pantalla no tiene con que", () => {
  for (const aviso of [MENSAJE_SE_PUEDE_REPETIR, MENSAJE_ENLACE_SIN_CONFIRMAR]) {
    assert.match(aviso, /^No sabemos si /, "tampoco afirman que fallo");
    assert.doesNotMatch(aviso, /recarga|actualiza/i);
  }
});

test("miembros e invitar: desde una pagina de la version anterior, el aviso no invita a repetir", async () => {
  const conMiembros = await miembros({ expulsarMiembro: deOtraVersion, quitarVeto: deOtraVersion });
  await conMiembros.tocar("Quitar veto a Beto");
  await reposo();
  await conMiembros.tocar("Sacar a Ana");
  conMiembros.uno("variant", "danger").onClick?.();
  await reposo();
  assert.deepEqual(conMiembros.avisos, [AVISO_DE_OTRA_VERSION, AVISO_DE_OTRA_VERSION]);

  const conEnlaces = await invitar({
    crearInvitacion: deOtraVersion,
    revocarInvitacion: deOtraVersion,
    cargarInvitaciones: deOtraVersion,
  });
  await conEnlaces.tocar("Crear enlace");
  await reposo();
  conEnlaces.fila().onRevocar(conEnlaces.fila().invitacion);
  (conEnlaces.uno("titulo", "Revocar enlace") as Props & { onConfirmar: () => void }).onConfirmar();
  await reposo();
  assert.deepEqual(conEnlaces.avisos, [AVISO_DE_OTRA_VERSION, AVISO_DE_OTRA_VERSION]);
});

test("miembros e invitar: desde una pagina de la version anterior, la lista no culpa a la conexion y trae el boton", async () => {
  const conMiembros = await miembros({ cargarVetados: deOtraVersion });
  motivoConBoton(conMiembros.arbol());

  // La primera pagina llego antes de la version nueva; la segunda, ya no.
  let pagina = 0;
  const conPaginas = await miembros({
    cargarVetados: async () => {
      pagina += 1;
      if (pagina > 1) return deOtraVersion();
      const beto = { user_id: "beto", nombre: "Beto", foto: "", vetado_at: "2026-12-20T08:00:00Z" };
      return { data: { items: [beto], cursor: { desde: beto.vetado_at, user_id: beto.user_id } } };
    },
  });
  await conPaginas.tocar("Cargar más vetados");
  await reposo();
  assert.deepEqual(conPaginas.avisos, [AVISO_DE_OTRA_VERSION]);

  const conEnlaces = await invitar({
    crearInvitacion: async () => ({ data: { inviteId: "i2" } }),
    cargarInvitaciones: deOtraVersion,
  });
  await conEnlaces.tocar("Crear enlace");
  await reposo();
  assert.deepEqual(conEnlaces.avisos, [AVISO_DE_OTRA_VERSION, ["bien", "Enlace creado"]]);
  motivoConBoton(conEnlaces.arbol());
});

const evento = {
  id: "e1",
  titulo: "Café",
  inicia_at: "2099-01-20T18:00:00Z",
  termina_at: null,
  asistentes_count: 0,
  cancelado_at: null,
};

const eventos = (acciones: Record<string, unknown>, error?: string) =>
  pantalla(
    "admin/eventos-seccion.tsx",
    "EventosSeccion",
    { communityId: COMUNIDAD, iniciales: [evento], error },
    {},
    { stubs: { [ACCIONES_EVENTOS]: acciones } },
  );

async function cancelarCafe(seccion: Awaited<ReturnType<typeof eventos>>) {
  await seccion.tocar("Cancelar Café");
  (seccion.uno("titulo", "Cancelar evento") as Props & { onConfirmar: () => void }).onConfirmar();
  await reposo();
}

test("eventos: si se corta «Cancelar», un solo aviso que no afirma que fallo, y la lista dice por que no se releyo", async () => {
  const seccion = await eventos({ cancelarEvento: cortada, cargarEventos: cortada });
  await cancelarCafe(seccion);
  assert.deepEqual(seccion.avisos, [["mal", MENSAJE_SE_PUEDE_REPETIR]]);
  assert.ok(textoDe(seccion.arbol()).includes(MENSAJE_LISTA_SIN_CONEXION));
  assert.ok(seccion.botones().includes("Cancelar Café"), "la lista que habia se queda");
  assert.equal(seccion.uno("titulo", "Cancelar evento").pendiente, false);

  await seccion.tocar("Reintentar");
  assert.deepEqual(seccion.avisos.slice(1), [["mal", MENSAJE_LISTA_SIN_CONEXION]]);
});

test("eventos: desde una pagina de la version anterior, el aviso y la lista traen el boton para actualizarla", async () => {
  const seccion = await eventos({ cancelarEvento: deOtraVersion, cargarEventos: deOtraVersion });
  await cancelarCafe(seccion);
  assert.deepEqual(seccion.avisos, [AVISO_DE_OTRA_VERSION]);
  motivoConBoton(seccion.arbol());
});

test("numeros: desde una pagina de la version anterior, el motivo no culpa a la conexion y trae el boton", async () => {
  const conAccion = async (cargarNumeros: () => Promise<unknown>) => {
    const seccion = await pantalla("admin/numeros-seccion.tsx", "NumerosSeccion", { communityId: COMUNIDAD }, {}, {
      primerEfecto: true,
      stubs: { [ACCIONES_MIEMBROS]: { cargarNumeros } },
    });
    await reposo();
    return seccion;
  };
  motivoConBoton((await conAccion(deOtraVersion)).arbol());
  assert.match(textoDe((await conAccion(cortada)).arbol()), /No se pudieron leer los números\. Revisa tu conexión\./);
});

for (const [caso, editarIdentidad, aviso] of [
  ["si se corta", cortada, ["mal", "No se pudo confirmar el cambio. Revisa la comunidad antes de volver a intentar."]],
  ["desde una pagina de la version anterior", deOtraVersion, AVISO_DE_OTRA_VERSION],
] as const) {
  test(`categoria y foto: ${caso}, el aviso dice que hacer y el boton vuelve a servir`, async () => {
    const editor = await pantalla(
      "admin/community-identity-editor.tsx",
      "CommunityIdentityEditor",
      { detalle: { id: COMUNIDAD, nombre: "Vecinos", categoria_id: "comunidad-vecinal", foto_path: null, foto_url: null } },
      { editarIdentidad },
      {
        stubs: {
          "@/lib/supabase/client": {
            createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "yo" } } }) } }),
          },
        },
      },
    );
    editor.escribir("select", "tecnologia");
    await editor.tocar("Guardar categoría y foto");
    await reposo();
    assert.deepEqual(editor.avisos, [aviso]);
    await editor.tocar("Guardar categoría y foto");
  });
}

test("solicitudes: si no llega la pagina siguiente, el motivo; y de otra version, con el boton para actualizarla", async () => {
  const conAccion = async (cargarSolicitudes: () => Promise<unknown>) => {
    const cola = await pantalla(
      "admin/solicitudes-cola.tsx",
      "SolicitudesCola",
      { communityId: COMUNIDAD, iniciales: [solicitud("1", "Ana")], cursor: { time: "2026-12-22T08:00:00Z", id: "1" } },
      { cargarSolicitudes, resolverSolicitud: cortada },
    );
    await cola.tocar("Cargar más");
    await reposo();
    assert.ok(cola.botones().includes("Cargar más"), "se puede volver a pedir");
    return cola.arbol();
  };
  motivoConBoton(await conAccion(deOtraVersion));
  assert.ok(textoDe(await conAccion(cortada)).includes(MENSAJE_LISTA_SIN_CONEXION));
});

test("copiar una invitacion: si no se puede, el aviso manda a botones que si estan en la fila", async () => {
  // Node no tiene portapapeles: es el mismo camino que un telefono que no deja copiar.
  const fila = await pantalla(
    "admin/invitacion-fila.tsx",
    "InvitacionFilaItem",
    { invitacion, nombreComunidad: "Vecinos", esPrivada: false, ahora: new Date("2026-12-22T08:00:00Z"), onRevocar: () => {} },
    {},
  );
  await fila.tocar("Copiar");
  await reposo();
  assert.deepEqual(fila.avisos, [["mal", "No se pudo copiar el enlace. Compártelo con WhatsApp o con el QR."]]);
  assert.ok(fila.botones().includes("QR"));
  assert.ok(fila.uno("data-interaccion-control", "whatsapp_invitacion"));
});

test("copiar el enlace de un evento: si no se puede, el aviso manda a un boton que si esta", async () => {
  const evento = await pantalla(
    "eventos/compartir-evento.tsx",
    "CompartirEvento",
    { titulo: "Café", comunidadNombre: "Vecinos", horario: "Hoy, 18:00", lugarNombre: "Zócalo", url: "https://example.invalid/e1" },
    {},
  );
  await evento.tocar("Copiar enlace");
  await reposo();
  assert.deepEqual(evento.avisos, [["mal", "No se pudo copiar el enlace. Compártelo con WhatsApp."]]);
  assert.ok(textoDe(evento.arbol()).includes("WhatsApp"));
});
