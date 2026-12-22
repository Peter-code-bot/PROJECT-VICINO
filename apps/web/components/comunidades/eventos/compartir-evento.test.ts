/**
 * El boton «Compartir» de un evento. La hoja del telefono recibe el texto y la
 * direccion por separado, y varias apps los unen: si el texto ya trae la
 * direccion, el mensaje sale con dos.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../lib/pruebas/cargar-real";
import { pintorDeCliente } from "../../../lib/pruebas/pintar-cliente";

type Modulo = typeof import("./compartir-evento");

const URL_EVENTO = "https://example.invalid/comunidades/c1/eventos/e1";
const EVENTO = {
  titulo: "Bazar",
  comunidadNombre: "Mercado Centro",
  horario: "24/12/2026, 7:30 p.m.",
  lugarNombre: "Parque Juárez",
  url: URL_EVENTO,
};

test("la direccion va una sola vez, al compartir y por WhatsApp", async () => {
  const compartidos: unknown[] = [];
  const EnlaceExterno = () => null;
  const pintor = pintorDeCliente();
  const { CompartirEvento } = await cargarReal<Modulo>("components/comunidades/eventos/compartir-evento.tsx", {
    aislarEntrada: { reales: ["@/lib/comunidades/invitaciones", "@/lib/comunidades/eventos/vista-evento"] },
    globales: { navigator: { share: async (datos: unknown) => void compartidos.push(datos) } },
    stubs: {
      react: { ...pintor.react, useId: () => "id", useEffect: (efecto: () => unknown) => void efecto() },
      "../enlace-externo": { EnlaceExterno },
    },
  });
  const evento = pintor.montar(CompartirEvento, EVENTO);
  evento.arbol();

  await evento.tocar("Compartir");
  assert.deepEqual(compartidos, [
    {
      title: "Bazar",
      text: "Bazar (Mercado Centro) — 24/12/2026, 7:30 p.m. · Parque Juárez",
      url: URL_EVENTO,
    },
  ]);

  // El enlace de WhatsApp solo lleva texto: ahi la direccion si va dentro.
  const [whatsapp] = buscarElementos(evento.arbol(), EnlaceExterno);
  const mensaje = new URL(String(whatsapp?.props?.href)).searchParams.get("text") ?? "";
  assert.equal(mensaje.split(URL_EVENTO).length, 2);
});
