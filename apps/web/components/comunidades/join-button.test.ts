/** Lo que dice el botón de relación en el buscador, en una tarjeta y antes de salir. */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp } from "../../lib/pruebas/cargar-real";
import { COMUNIDAD, pantalla } from "../../lib/pruebas/pantalla-de-comunidad";
import { textoDe } from "../../lib/pruebas/pintar-cliente";

const DENTRO = { soy_miembro: true, mi_rol: "member", solicitud_pendiente: false, miembros_count: 9 };
const FUERA = { soy_miembro: false, mi_rol: null, solicitud_pendiente: false, miembros_count: 9 };

async function boton(estado: object, props: object = {}) {
  const pieza = await pantalla(
    "join-button.tsx",
    "JoinButton",
    { communityId: COMUNIDAD, nombre: "Vecinos", esPrivada: false, estado, ...props },
    {},
    { stubs: { "@/components/ui/button": { Button: "button" } } },
  );
  return { ...pieza, texto: () => textoDe(pieza.arbol()), alSalir: () => String(pieza.uno("confirmar", "Salir").cuerpo) };
}

test("en el buscador, en las mías dice que ya soy parte y no ofrece salir; en las demás, entrar", async () => {
  const mia = await boton(DENTRO, { variante: "sin-salir" });
  assert.equal(mia.texto(), "Ya eres parte");
  assert.deepEqual(mia.botones(), []);
  assert.deepEqual((await boton(FUERA, { variante: "sin-salir" })).botones(), ["Únete"]);
  assert.deepEqual((await boton(DENTRO)).botones(), ["Salir de Vecinos"]);
});

test("en una tarjeta la solicitud pendiente se dice en corto, porque entera no cabe, y se puede cancelar", async () => {
  const pendiente = { ...FUERA, solicitud_pendiente: true };
  const chico = await boton(pendiente, { esPrivada: true, size: "sm" });
  assert.equal(chico.texto(), "Solicitada");
  assert.deepEqual(chico.botones(), ["Cancelar solicitud"]);
  assert.equal((await boton(pendiente, { esPrivada: true })).texto(), "Solicitud enviada");
});

test("a quien la administra se le dice quién se la queda y cómo elegirlo, si la base ya sabe pasarla", async () => {
  const administra = { ...DENTRO, mi_rol: "owner" };
  const sabe = await boton(administra, { puedoPasarla: true });
  assert.match(sabe.alSalir(), /quien lleve más tiempo entre los moderadores o, si no hay, entre los miembros\. Para elegir tú, pásala antes en «Administrar»\./);
  const noSabe = await boton(administra);
  assert.match(noSabe.alSalir(), /pasa a otra persona/);
  assert.doesNotMatch(noSabe.alSalir(), /«Administrar»/);
  assert.doesNotMatch((await boton(DENTRO, { puedoPasarla: true })).alSalir(), /administr/i);
});

test("la comunidad entera se puede reportar, salvo que yo la dirija o ya no esté disponible", async () => {
  const reportar = async (relacion: object, disponible = true) => {
    const cabecera = await pantalla(
      "detalle-cabecera.tsx",
      "DetalleCabecera",
      { detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion: null, disponible, publicaciones_count: 0, ...relacion } },
      {},
      { stubs: { "@/lib/comunidades/tipos": { esMando: (rol: unknown) => rol === "owner" || rol === "moderator" } } },
    );
    return buscarPorProp(cabecera.arbol(), "targetType", "community").map(({ targetId, targetLabel, ariaLabel }) => ({ targetId, targetLabel, ariaLabel }));
  };
  const elBoton = [{ targetId: COMUNIDAD, targetLabel: "Vecinos", ariaLabel: "Reportar comunidad" }];
  assert.deepEqual(await reportar(FUERA), elBoton);
  assert.deepEqual(await reportar(DENTRO), elBoton);
  for (const mi_rol of ["owner", "moderator"]) assert.deepEqual(await reportar({ ...DENTRO, mi_rol }), [], mi_rol);
  assert.deepEqual(await reportar(DENTRO, false), []);
});

test("la cabecera de la comunidad le pasa al botón de salir si ya se puede pasar", async () => {
  const cabecera = await pantalla(
    "detalle-cabecera.tsx",
    "DetalleCabecera",
    {
      detalle: { id: COMUNIDAD, nombre: "Vecinos", descripcion: null, disponible: true, publicaciones_count: 0, ...DENTRO, mi_rol: "owner" },
      puedoPasarla: true,
    },
    {},
  );
  assert.equal(cabecera.uno("variante", "icono").puedoPasarla, true);
});
