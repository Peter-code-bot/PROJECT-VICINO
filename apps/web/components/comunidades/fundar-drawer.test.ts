/**
 * Fundar cuando la primera respuesta se pierde: la comunidad ya existe con los
 * datos de ese primer envio, y lo que la persona cambio antes de reintentar no
 * se guardo. El aviso lo tiene que decir. Y con el boton apagado, el cajon dice
 * que falta.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { COMMUNITY_CATEGORIES } from "@vicino/shared";
import { MENSAJE_GENERICO } from "../../lib/comunidades/errores";
import type { EstadoCuotaFundacion } from "../../lib/comunidades/tipos";
import { buscarElementos, buscarPorProp, cargarReal } from "../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../lib/pruebas/pintar-cliente";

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
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/comunidades/errores"] },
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
    hacerPrivada: () => {
      const [interruptor] = buscarPorProp(cajon.arbol(), "aria-label", "Comunidad privada");
      (interruptor as { onCheckedChange: (activo: boolean) => void }).onCheckedChange(true);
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

test("si el primer envio si se guardo, el aviso dice que los cambios de despues no", async () => {
  const cajon = await abrirCajon([cortada, async () => ({ error: "Esta creación ya no se puede repetir." })]);
  await cajon.tocar("Fundar comunidad");
  assert.ok(textoDe(cajon.arbol()).includes(MENSAJE_GENERICO));

  cajon.hacerPrivada();
  await cajon.tocar("Fundar comunidad");
  const [primero, segundo] = cajon.enviados;
  assert.deepEqual([primero?.es_privada, segundo?.es_privada], [false, true]);
  assert.equal(segundo?.creation_id, primero?.creation_id);
  assert.deepEqual(cajon.avisos, [
    [
      "ojo",
      "Tu comunidad ya estaba creada con los datos de tu primer intento. Lo que cambiaste después no se guardó; revísala en Administrar.",
    ],
  ]);
  assert.deepEqual(cajon.rutas, ["cerrar", `/comunidades/${primero?.creation_id}`]);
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
  [{ categoria: "" }, "Para fundarla falta la categoría."],
  [{ centro: false }, "Para fundarla falta el centro."],
];

for (const [opciones, esperado] of INCOMPLETOS) {
  test(`con el boton apagado dice: ${esperado}`, async () => {
    const cajon = await abrirCajon([], opciones);
    assert.equal(botonDeFundar(cajon.arbol()).disabled, true);
    assert.equal(textoDe(cajon.arbol()).match(FALTA)?.[0], esperado);
  });
}

test("con todo puesto no falta nada y el boton se puede tocar", async () => {
  const cajon = await abrirCajon([]);
  assert.equal(botonDeFundar(cajon.arbol()).disabled, false);
  assert.doesNotMatch(textoDe(cajon.arbol()), FALTA);
});

test("si no puede fundar por el tope, manda el motivo del tope", async () => {
  const motivo = "Ya tienes 3 comunidades activas.";
  const cuota = { ...CUOTA, puede_fundar: false, motivo, fundadas_vivas: 3 };
  const cajon = await abrirCajon([], { nombre: "", categoria: "", cuota });
  assert.ok(textoDe(cajon.arbol()).includes(motivo));
  assert.doesNotMatch(textoDe(cajon.arbol()), FALTA);
});
