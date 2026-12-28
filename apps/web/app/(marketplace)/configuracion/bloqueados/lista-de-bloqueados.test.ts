/** Desbloquear desde la lista: la fila no se mueve de su sitio y el botón nunca se queda girando. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";

type Lista = typeof import("./lista-de-bloqueados");
type Personas = Parameters<Lista["ListaDeBloqueados"]>[0]["personas"];

const ANA = { id: "a", nombre: "Ana Torres", foto: "https://fotos.invalid/ana.jpg" };
const TALLER = { id: "t", nombre: "Taller Rey", foto: null };

/** `desbloquear` contesta como el gancho: true si la persona quedó desbloqueada. */
async function abrir(personas: Personas, desbloquear: (id: string) => Promise<boolean> = async () => true) {
  const pintor = pintorDeCliente();
  const pedidas: string[] = [];
  const UserAvatar = () => null;
  let delServidor = personas;
  let actualizaciones = 0;
  const { ListaDeBloqueados } = await cargarReal<Lista>("app/(marketplace)/configuracion/bloqueados/lista-de-bloqueados.tsx", {
    stubs: {
      react: pintor.react,
      "next/navigation": { useRouter: () => ({ refresh: () => { actualizaciones += 1; } }) },
      "@/components/ui/user-avatar": { UserAvatar },
      "@/lib/moderation/use-block-user": { useUnblockUser: () => (id: string) => { pedidas.push(id); return desbloquear(id); } },
    },
  });
  // Al actualizar la página cambian las props y el componente conserva su estado.
  const lista = pintor.montar(() => ListaDeBloqueados({ personas: delServidor }), null);
  return {
    ...lista,
    pedidas,
    actualizaciones: () => actualizaciones,
    /** Cada fila, como se lee. */
    filas: () => buscarElementos(lista.arbol(), "li").map(textoDe),
    fotos: () => buscarElementos(lista.arbol(), UserAvatar).map(({ props }) => ({ src: props?.src, name: props?.name })),
    apagados: () => buscarElementos(lista.arbol(), "button").filter(({ props }) => props?.disabled === true).map(({ props }) => props?.["aria-label"]),
    llegan: (nuevas: Personas) => { delServidor = nuevas; },
  };
}

test("cada persona sale con su foto, su nombre y su botón", async () => {
  const lista = await abrir([TALLER, ANA]);
  assert.deepEqual(lista.filas(), ["Taller ReyDesbloquear", "Ana TorresDesbloquear"]);
  assert.deepEqual(lista.fotos(), [{ src: null, name: "Taller Rey" }, { src: ANA.foto, name: "Ana Torres" }]);
  assert.deepEqual(lista.botones(), ["Desbloquear a Taller Rey", "Desbloquear a Ana Torres"], "se distinguen al oírlos");
});

test("«Desbloquear» quita solo ese bloqueo y la fila se queda en su sitio, aunque la página se actualice", async () => {
  const lista = await abrir([TALLER, ANA]);
  await lista.tocar("Desbloquear a Taller Rey");
  assert.deepEqual(lista.pedidas, ["t"]);
  assert.equal(lista.actualizaciones(), 1);
  lista.llegan([ANA]);
  assert.deepEqual(lista.filas(), ["Taller ReyDesbloqueada", "Ana TorresDesbloquear"], "la de abajo no sube bajo el dedo");
  assert.deepEqual(lista.botones(), ["Desbloquear a Ana Torres"]);
});

test("mientras espera, ese botón está apagado y los demás no; si no se pudo, vuelve", { timeout: 10_000 }, async () => {
  let contestar: (sePudo: boolean) => void = () => {};
  const lista = await abrir([TALLER, ANA], () => new Promise((listo) => { contestar = listo; }));
  const espera = lista.tocar("Desbloquear a Ana Torres");
  assert.deepEqual(lista.apagados(), ["Desbloquear a Ana Torres"]);
  contestar(false);
  await espera;
  assert.deepEqual(lista.apagados(), []);
  assert.deepEqual(lista.filas(), ["Taller ReyDesbloquear", "Ana TorresDesbloquear"]);
  assert.equal(lista.actualizaciones(), 0, "sin red, actualizar la página se lleva la lista");
});

test("sin bloqueos lo dice", async () => {
  const lista = await abrir([]);
  assert.match(textoDe(lista.arbol()), /No has bloqueado a nadie/);
  assert.deepEqual(lista.botones(), []);
});
