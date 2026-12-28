/**
 * Quien publica varias cosas no busca su dirección cada vez: se le propone la de su última
 * publicación. No se pone sola, porque «Publicar» está siempre a la vista y el mapa no.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../lib/pruebas/pintar-cliente";

const ANTERIOR = { lat: 19.0312, lng: -98.2297, etiqueta: "La Paz, Puebla" };
const PUESTA = "Pusimos la ubicación de tu última publicación. Si esta es en otro lugar, cámbiala aquí.";

async function abrir(props: object) {
  const pintor = pintorDeCliente();
  const Dinamico = () => null;
  const { ProductForm } = await cargarReal<{ ProductForm: (props: object) => unknown }>("app/(marketplace)/vender/product-form.tsx", {
    stubs: {
      react: { ...pintor.react, useId: () => "id", useSyncExternalStore: (_suscribir: unknown, leer: () => unknown) => leer() },
      "next/dynamic": { default: () => Dinamico },
      "./actions": {},
    },
    aislarEntrada: {
      reales: ["./use-respaldo", "@/lib/publicaciones/respaldo-de-publicar", "@vicino/shared", "@/lib/geo/ubicacion-publica", "@/lib/geo/escritura-ubicacion", "@/lib/media/product-media-policy", "@/lib/utils"],
    },
  });
  const pantalla = pintor.montar(ProductForm, { userId: "v1", ...props });
  const mapa = () => buscarElementos(pantalla.arbol(), Dinamico).find(({ props }) => props?.onLocationChange)!;
  const manda = () => Object.fromEntries(buscarElementos(pantalla.arbol(), "input")
    .filter(({ props }) => /^ubicacion/.test(String(props?.name)))
    .map(({ props }) => [props?.name, props?.value]));
  return {
    mapa, manda,
    texto: () => textoDe(pantalla.arbol()),
    propuesta: () => pantalla.botones().find((nombre) => nombre.startsWith("Usar la ubicación de tu última publicación")),
    usar: () => pantalla.tocar(pantalla.botones().find((nombre) => nombre.startsWith("Usar la ubicación de tu última publicación"))!),
    /** Toca la propuesta y dice qué texto queda enfocado. */
    async enfocadoAlUsar() {
      const aviso = () => buscarElementos(pantalla.arbol(), "p").find(({ props }) => props?.["aria-live"] === "polite" && props?.tabIndex === -1);
      let enfocado = false;
      const ref = aviso()?.props?.ref as { current: unknown } | undefined;
      if (ref) ref.current = { focus: () => { enfocado = true; } };
      await this.usar();
      return enfocado ? textoDe(aviso()) : null;
    },
    mover: (lat: number, lng: number, zona: string) => (mapa().props?.onLocationChange as (lat: number, lng: number, zona: string) => void)(lat, lng, zona),
  };
}

test("se ofrece con su zona, y mientras no se toque no se manda nada", async () => {
  const pantalla = await abrir({ ubicacionAnterior: ANTERIOR });
  assert.match(pantalla.propuesta() ?? "", /La Paz, Puebla/);
  assert.deepEqual(pantalla.manda(), { ubicacion_accion: "fijar", ubicacion_precision: "aproximada", ubicacion: "", ubicacion_lat: "", ubicacion_lng: "" });
});

test("al tocarla sale en el mapa, lo dice y es lo que se manda", async () => {
  const pantalla = await abrir({ ubicacionAnterior: ANTERIOR });
  const antes = pantalla.mapa().key;
  await pantalla.usar();
  const { key, props } = pantalla.mapa();
  // El mapa solo lee el punto inicial al montarse.
  assert.notEqual(key, antes);
  assert.deepEqual([props?.initialLat, props?.initialLng, props?.initialAddress], [ANTERIOR.lat, ANTERIOR.lng, ANTERIOR.etiqueta]);
  assert.deepEqual(pantalla.manda(), {
    ubicacion_accion: "fijar", ubicacion_precision: "aproximada", ubicacion: ANTERIOR.etiqueta, ubicacion_lat: ANTERIOR.lat, ubicacion_lng: ANTERIOR.lng,
  });
  assert.ok(pantalla.texto().includes(PUESTA));
  assert.equal(pantalla.propuesta(), undefined);
});

test("con el teclado no se pierde el lugar: el foco pasa al aviso cuando el botón se va", async () => {
  const pantalla = await abrir({ ubicacionAnterior: ANTERIOR });
  assert.equal(await pantalla.enfocadoAlUsar(), PUESTA);
});

test("se puede cambiar: manda la nueva y ya no dice que es la anterior", async () => {
  const pantalla = await abrir({ ubicacionAnterior: ANTERIOR });
  await pantalla.usar();
  pantalla.mover(19.05, -98.2, "Centro, Puebla");
  assert.equal(pantalla.manda().ubicacion, "Centro, Puebla");
  assert.equal(pantalla.manda().ubicacion_lat, 19.05);
  assert.ok(!pantalla.texto().includes(PUESTA));
});

test("si la quita, se le vuelve a ofrecer y se puede volver a poner", async () => {
  const pantalla = await abrir({ ubicacionAnterior: ANTERIOR });
  await pantalla.usar();
  const primera = pantalla.mapa().key;
  pantalla.mover(0, 0, "");
  assert.equal(pantalla.manda().ubicacion_lat, "");
  await pantalla.usar();
  assert.notEqual(pantalla.mapa().key, primera);
  assert.equal(pantalla.manda().ubicacion_lat, ANTERIOR.lat);
});

test("sin una publicación anterior no se ofrece nada", async () => {
  assert.equal((await abrir({})).propuesta(), undefined);
});
