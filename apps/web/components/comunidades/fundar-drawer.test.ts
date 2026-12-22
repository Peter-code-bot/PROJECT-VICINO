/**
 * Fundar cuando una respuesta se pierde: la comunidad ya existe con los datos
 * de ese envio, y lo que la persona cambio antes de reintentar no se guardo. El
 * aviso tiene que decir como quedo y donde cambiarlo. Y con el boton apagado,
 * el cajon dice que falta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { COMMUNITY_CATEGORIES } from "@vicino/shared";
import type { EstadoCuotaFundacion } from "../../lib/comunidades/tipos";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../../lib/sin-lanzar";

type Modulo = typeof import("./fundar-drawer");
type Datos = { nombre: string; creation_id: string; es_privada: boolean };

const CUOTA: EstadoCuotaFundacion = {
  puede_fundar: true,
  motivo: null,
  siguiente_en: null,
  fundadas_vivas: 0,
  tope_vivas: 3,
};
const COMPLETO = { nombre: "Vecinos Torre B", categoria: COMMUNITY_CATEGORIES[0].id as string, centro: true, cuota: CUOTA };

async function abrirCajon(respuestas: Array<() => Promise<unknown>>, opciones: Partial<typeof COMPLETO> = {}) {
  const { nombre, categoria, centro, cuota } = { ...COMPLETO, ...opciones };
  const enviados: Datos[] = [];
  const avisos: Array<[string, string]> = [];
  const rutas: string[] = [];
  const avisar = (tipo: string) => (texto: string) => void avisos.push([tipo, texto]);
  const pintor = pintorDeCliente();
  const { FundarDrawer } = await cargarReal<Modulo>("components/comunidades/fundar-drawer.tsx", {
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/comunidades/errores", "@/lib/sin-lanzar"] },
    globales: { document: { body: null, addEventListener() {}, removeEventListener() {} } },
    stubs: {
      react: { ...pintor.react, useId: () => "id", useEffect: (efecto: () => unknown) => void efecto() },
      "react-dom": { createPortal: (nodo: unknown) => nodo },
      "next/navigation": { useRouter: () => ({ push: (ruta: string) => void rutas.push(ruta) }) },
      sonner: { toast: { success: avisar("bien"), warning: avisar("ojo"), error: avisar("mal") } },
      "@/app/(marketplace)/comunidades/actions": {
        estadoCuotaFundacion: async () => cuota,
        editarIdentidad: async () => ({ data: {} }),
        fundarComunidad: async (datos: Datos) => {
          enviados.push(datos);
          return respuestas[enviados.length - 1]?.();
        },
      },
    },
  });
  const cajon = pintor.montar(FundarDrawer, {
    onClose: () => void rutas.push("cerrar"),
    lat: centro ? 19.04 : null,
    lng: centro ? -98.2 : null,
    cuotaInicial: cuota,
  });
  cajon.arbol();
  const cambiar = (tipo: "input" | "select", value: string) => {
    const campo = buscarElementos(cajon.arbol(), tipo)[0]?.props as { onChange: (evento: unknown) => void };
    campo.onChange({ target: { value } });
  };
  cambiar("input", nombre);
  cambiar("select", categoria);
  return {
    ...cajon,
    enviados,
    avisos,
    rutas,
    escribirNombre: (nuevo: string) => cambiar("input", nuevo),
    hacerPrivada: () => {
      const [interruptor] = buscarPorProp(cajon.arbol(), "aria-label", "Comunidad privada");
      (interruptor as { onCheckedChange: (activo: boolean) => void }).onCheckedChange(true);
    },
    elegirFoto: () => {
      const [campo] = buscarPorProp(cajon.arbol(), "foto", null);
      (campo as { onChange: (foto: File) => void }).onChange(new File(["x"], "foto.png"));
    },
  };
}

/** El boton de fundar es el ultimo del cajon. */
function botonDeFundar(arbol: unknown): { disabled: boolean } {
  return buscarElementos(arbol, "button").at(-1)?.props as { disabled: boolean };
}

const cortada = async () => {
  throw new TypeError("Failed to fetch");
};
/** Lo que lanza Next si la pagina es de un despliegue anterior. */
const deOtraVersion = async () => {
  throw Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" });
};

/** La base no repite un creation_id con otros datos. La accion agrega como quedo, si lo pudo leer. */
const yaGuardada = (leido: { quedoPrivada?: boolean }) => async () => ({ error: "Esta creación ya no se puede repetir.", ...leido });
const YA_ESTABA = "Tu comunidad ya estaba creada con los datos de un intento anterior";
const NO_SE_GUARDO = "Lo que cambiaste después no se guardó. Revísala en Administrar:";

for (const [caso, leido, aviso] of [
  ["publica", { quedoPrivada: false }, `${YA_ESTABA}, y quedó pública. ${NO_SE_GUARDO} en «Visibilidad» puedes hacerla privada.`],
  ["privada", { quedoPrivada: true }, `${YA_ESTABA}, y quedó privada. ${NO_SE_GUARDO} en «Visibilidad» puedes hacerla pública.`],
  // Sin haberlo leido, el aviso no lo da por hecho.
  ["no se sabe", {}, `${YA_ESTABA}. ${NO_SE_GUARDO} en «Visibilidad» dice si quedó pública o privada.`],
] as const) {
  test(`si un envio anterior si se guardo, el aviso dice como quedo y donde cambiarlo: ${caso}`, async () => {
    const cajon = await abrirCajon([cortada, yaGuardada(leido)]);
    await cajon.tocar("Fundar comunidad");
    cajon.hacerPrivada();
    await cajon.tocar("Fundar comunidad");
    const [primero, segundo] = cajon.enviados;
    assert.deepEqual([primero?.es_privada, segundo?.es_privada], [false, true]);
    assert.equal(segundo?.creation_id, primero?.creation_id);
    assert.deepEqual(cajon.avisos, [["ojo", aviso]]);
    assert.deepEqual(cajon.rutas, ["cerrar", `/comunidades/${primero?.creation_id}/administrar`]);
  });
}

test("si habia una foto elegida, el aviso dice que tampoco se guardo", async () => {
  const cajon = await abrirCajon([yaGuardada({ quedoPrivada: false })]);
  cajon.elegirFoto();
  await cajon.tocar("Fundar comunidad");
  assert.match(cajon.avisos[0]?.[1] ?? "", /quedó pública\. Ni la foto ni lo que cambiaste después se guardaron\. Revísala en Administrar:/);
});

test("si se corta, el cajon no afirma que fallo, invita a repetir sin cambios y el boton vuelve a servir", async () => {
  const cajon = await abrirCajon([cortada]);
  await cajon.tocar("Fundar comunidad");
  assert.ok(
    textoDe(cajon.arbol()).includes("No sabemos si tu comunidad se creó. Vuelve a intentarlo sin cambiar nada: no saldrá dos veces."),
    textoDe(cajon.arbol()),
  );
  assert.equal(botonDeFundar(cajon.arbol()).disabled, false);
  assert.deepEqual([cajon.avisos, cajon.rutas], [[], []]);
});

test("desde una pagina de la version anterior, el motivo trae el boton para actualizarla", async () => {
  const cajon = await abrirCajon([deOtraVersion]);
  await cajon.tocar("Fundar comunidad");
  assert.ok(textoDe(cajon.arbol()).includes(MENSAJE_OTRA_VERSION), textoDe(cajon.arbol()));
  assert.equal(buscarPorProp(cajon.arbol(), "mensaje", MENSAJE_OTRA_VERSION).length, 1, "va el boton de actualizar");
});

test("otro rechazo de la base se queda en el cajon, con su motivo", async () => {
  const cajon = await abrirCajon([async () => ({ error: "Ya existe una comunidad con ese nombre por aquí." })]);
  await cajon.tocar("Fundar comunidad");
  assert.ok(textoDe(cajon.arbol()).includes("Ya existe una comunidad con ese nombre por aquí."));
  assert.deepEqual([cajon.avisos, cajon.rutas], [[], []]);
});

const FALTA = /Para fundarla [^.]*\./;
const INCOMPLETOS: Array<[Partial<typeof COMPLETO>, string]> = [
  [{ nombre: "", categoria: "", centro: false }, "Para fundarla faltan el nombre, la categoría y el centro."],
  [{ nombre: "", categoria: "" }, "Para fundarla faltan el nombre y la categoría."],
  [{ nombre: "   " }, "Para fundarla falta el nombre."],
  [{ nombre: "Ab" }, "Para fundarla falta un nombre de 3 a 40 caracteres."],
  [{ nombre: "A".repeat(41) }, "Para fundarla falta un nombre de 3 a 40 caracteres."],
  // Dos caracteres para la base, aunque .length diga 3.
  [{ nombre: "A🌳" }, "Para fundarla falta un nombre de 3 a 40 caracteres."],
  [{ categoria: "" }, "Para fundarla falta la categoría."],
  [{ centro: false }, "Para fundarla falta el centro."],
];

for (const [opciones, esperado] of INCOMPLETOS) {
  test(`con el boton apagado dice: ${esperado} (${JSON.stringify(opciones)})`, async () => {
    const cajon = await abrirCajon([], opciones);
    assert.equal(botonDeFundar(cajon.arbol()).disabled, true);
    assert.equal(textoDe(cajon.arbol()).match(FALTA)?.[0], esperado);
  });
}

for (const nombre of [COMPLETO.nombre, "Abc", "AB🌳", "A".repeat(40)]) {
  test(`con todo puesto no falta nada y el boton se puede tocar: «${nombre}»`, async () => {
    const cajon = await abrirCajon([], { nombre });
    assert.equal(botonDeFundar(cajon.arbol()).disabled, false);
    assert.doesNotMatch(textoDe(cajon.arbol()), FALTA);
  });
}

test("el contador del nombre cuenta lo mismo que decide si vale", async () => {
  const cajon = await abrirCajon([], { nombre: "A🌳" });
  assert.match(textoDe(cajon.arbol()), /Nombre2\/40/);
});

test("mientras se crea, borrar el nombre no dice que falta; si no se pudo, si", async () => {
  let contestar: (respuesta: unknown) => void = () => {};
  const cajon = await abrirCajon([() => new Promise((listo) => (contestar = listo))]);
  const envio = cajon.tocar("Fundar comunidad");
  cajon.escribirNombre("");
  assert.doesNotMatch(textoDe(cajon.arbol()), FALTA);
  contestar({ error: "Ya existe una comunidad con ese nombre por aquí." });
  await envio;
  assert.match(textoDe(cajon.arbol()), FALTA);
});

test("si no puede fundar por el tope, manda el motivo del tope", async () => {
  const motivo = "Ya tienes 3 comunidades activas.";
  const cuota = { ...CUOTA, puede_fundar: false, motivo, fundadas_vivas: 3 };
  const cajon = await abrirCajon([], { nombre: "", categoria: "", cuota });
  assert.ok(textoDe(cajon.arbol()).includes(motivo));
  assert.doesNotMatch(textoDe(cajon.arbol()), FALTA);
});
