/** Llegar a /centro-de-ayuda#pregunta enseña la respuesta, no solo la pregunta. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { TEMAS_DE_AYUDA } from "../../../lib/ayuda/preguntas";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { conEfectos, pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

const [UNA, OTRA] = TEMAS_DE_AYUDA[0]!.preguntas.map(({ id }) => id) as [string, string];

/** La página abierta en esa dirección, con sus preguntas y sus temas. */
async function llegar(hash: string) {
  const abiertas = new Set<string>();
  const window = Object.assign(new EventTarget(), { location: { hash } });
  const pregunta = (id: string) => ({ closest: () => ({ set open(si: boolean) { if (si) abiertas.add(id); } }) });
  const document = { getElementById: (id: string) => (id === UNA || id === OTRA ? pregunta(id) : id === "seguridad" ? { closest: () => null } : null) };
  const pintor = pintorDeCliente();
  const { react, correr, salir } = conEfectos(pintor.react);
  const { AbrirRespuesta } = await cargarReal<typeof import("./abrir-respuesta")>("app/(marketplace)/centro-de-ayuda/abrir-respuesta.tsx", {
    stubs: { react }, globales: { window, document },
  });
  assert.equal(pintor.montar(AbrirRespuesta, {}).arbol(), null);
  correr();
  return {
    abiertas: () => [...abiertas],
    cerrar: () => abiertas.clear(),
    /** Toca un enlace a esa pregunta sin que la dirección cambie. */
    tocar: (enlace: string) => window.dispatchEvent(Object.defineProperty(new Event("click"), "target", { value: { closest: () => ({ hash: enlace }) } })),
    seguir: (otro: string) => { window.location.hash = otro; window.dispatchEvent(new Event("hashchange")); },
    salir,
  };
}

test("al llegar con el enlace de una pregunta, su respuesta se abre", async () => {
  assert.deepEqual((await llegar(`#${UNA}`)).abiertas(), [UNA]);
});

test("si ya está ahí y sigue otro enlace, se abre la otra", async () => {
  const pagina = await llegar("");
  assert.deepEqual(pagina.abiertas(), []);
  pagina.seguir(`#${OTRA}`);
  assert.deepEqual(pagina.abiertas(), [OTRA]);
  pagina.salir();
  pagina.seguir(`#${UNA}`);
  assert.deepEqual(pagina.abiertas(), [OTRA], "al irse deja de escuchar");
});

test("si la respuesta se cerró a mano, el mismo enlace la vuelve a abrir", async () => {
  const pagina = await llegar(`#${UNA}`);
  pagina.cerrar();
  pagina.tocar(`#${OTRA}`);
  assert.deepEqual(pagina.abiertas(), [], "el enlace a otra pregunta lo atiende el cambio de dirección");
  pagina.tocar(`#${UNA}`);
  assert.deepEqual(pagina.abiertas(), [UNA]);
  pagina.salir();
  pagina.cerrar();
  pagina.tocar(`#${UNA}`);
  assert.deepEqual(pagina.abiertas(), [], "al irse deja de escuchar");
});

test("un tema, algo que no existe o una dirección mal escrita no abren ni rompen nada", async () => {
  for (const hash of ["#seguridad", "#no-existe", "#%E0%A4%A", "#"]) assert.deepEqual((await llegar(hash)).abiertas(), [], hash);
});

test("la página la trae puesta", async () => {
  const AbrirRespuesta = () => null;
  const { default: Pagina } = await cargarReal<{ default: () => unknown }>("app/(marketplace)/centro-de-ayuda/page.tsx", {
    stubs: { "./abrir-respuesta": { AbrirRespuesta } }, aislarEntrada: { reales: ["@/lib/ayuda/preguntas"] },
  });
  assert.equal(buscarElementos(Pagina(), AbrirRespuesta).length, 1);
});
