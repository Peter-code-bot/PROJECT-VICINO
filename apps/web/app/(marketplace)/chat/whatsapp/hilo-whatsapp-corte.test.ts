import assert from "node:assert/strict";
import test from "node:test";
import { buscarElementos, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { MENSAJE_SIN_CONFIRMAR } from "../../../../lib/whatsapp/presentacion";

type Modulo = typeof import("./hilo-whatsapp");
type Props = Parameters<Modulo["HiloWhatsApp"]>[0];

const ANTES = "2026-12-01T10:00:00.123456+00:00";
const MENSAJES: Props["mensajes"] = [
  { id: "m1", direccion: "entrante", tipo: "text", texto: "Hola", estado: "recibido", error_codigo: null, marca_tiempo: ANTES },
];

/**
 * El hilo con memoria: lo que se guarda al pintar o al enviar se ve en la vuelta
 * siguiente. Como React, si algo cambia mientras se pinta, vuelve a pintar.
 */
async function abrirHilo(...respuestas: Array<() => Promise<object>>) {
  const memoria: unknown[] = [];
  let turno = 0;
  let cambio = false;
  const { HiloWhatsApp } = await cargarReal<Modulo>("app/(marketplace)/chat/whatsapp/hilo-whatsapp.tsx", {
    stubs: {
      react: {
        useEffect: () => {},
        useRef: (current: unknown) => ({ current }),
        useSyncExternalStore: () => true,
        useState: (inicial: unknown) => {
          const n = turno++;
          if (!(n in memoria)) memoria[n] = typeof inicial === "function" ? inicial() : inicial;
          const guardar = (valor: unknown) => {
            memoria[n] = valor;
            cambio = true;
          };
          return [memoria[n], guardar];
        },
        useTransition: () => [false, (fn: () => unknown) => fn()],
      },
      "./actions": { responderWhatsApp: () => respuestas.shift()?.(), marcarLeidaWhatsApp: async () => ({ ok: true }) },
      "next/navigation": { useRouter: () => ({}) },
    },
    aislarEntrada: { reales: ["@/lib/whatsapp/presentacion", "@/lib/whatsapp/ventana", "@/lib/utils"] },
  });
  const pintar = (mensajes = MENSAJES) => {
    const props = {
      conversacionId: "11111111-1111-4111-8111-111111111111",
      nombre: "Clara",
      numero: "+5215512345678",
      ultimoEntranteAt: new Date().toISOString(),
      estadoCanal: "activo",
      errorCarga: false,
      mensajes,
    } as unknown as Props;
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      turno = 0;
      cambio = false;
      const arbol = HiloWhatsApp(props);
      if (!cambio) return arbol;
    }
    throw new Error("el hilo no deja de pintarse");
  };
  const llamar = (arbol: unknown, tipo: string, evento: string, dato: object) =>
    (buscarElementos(arbol, tipo)[0]?.props?.[evento] as (e: object) => void)(dato);
  const escribir = (value: string) => llamar(pintar(), "textarea", "onChange", { target: { value } });
  return {
    escribir,
    responder: async (value: string, mensajes?: Props["mensajes"]) => {
      escribir(value);
      llamar(pintar(mensajes), "form", "onSubmit", { preventDefault: () => {} });
      await new Promise((listo) => setTimeout(listo, 5));
    },
    /** El aviso que sale bajo la caja y lo que queda escrito en ella. */
    ver: (mensajes?: Props["mensajes"]) => {
      const arbol = pintar(mensajes);
      return {
        aviso: buscarElementos(arbol, "span")[0]?.props?.children ?? null,
        texto: buscarElementos(arbol, "textarea")[0]?.props?.value,
      };
    },
  };
}

const RESPUESTA = "Va para allá.\nLlega en 20 minutos";
const seCorta = async () => {
  throw new TypeError("Failed to fetch");
};
/** El hilo de antes y, un minuto despues, la respuesta. */
const conRespuesta = (cambios: Partial<Props["mensajes"][number]> = {}): Props["mensajes"] => [
  ...MENSAJES,
  { id: "m2", direccion: "saliente", tipo: "text", texto: RESPUESTA, estado: "enviado", error_codigo: null, marca_tiempo: "2026-12-01T10:01:00.5+00:00", ...cambios },
];

test("si se va la red al responder un WhatsApp, lo escrito se queda y se dice que no se sabe si salio", async () => {
  const hilo = await abrirHilo(seCorta, async () => ({ ok: true }));
  await hilo.responder(` ${RESPUESTA} `);
  assert.deepEqual(hilo.ver(), { aviso: MENSAJE_SIN_CONFIRMAR, texto: ` ${RESPUESTA} ` });
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(), { aviso: null, texto: "" }, "el envio siguiente quita el aviso anterior");
});

test("tras el corte, si la respuesta aparece enviada en el hilo se quitan el aviso y el texto", async () => {
  for (const estado of ["enviado", "entregado", "leido"]) {
    const hilo = await abrirHilo(seCorta);
    await hilo.responder(` ${RESPUESTA} `);
    assert.deepEqual(hilo.ver(conRespuesta({ estado })), { aviso: null, texto: "" }, estado);
  }
});

test("tras el corte, si la respuesta aparece fallida el texto se queda para mandarlo otra vez", async () => {
  const hilo = await abrirHilo(seCorta);
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(conRespuesta({ estado: "fallido", error_codigo: 131047 })), { aviso: null, texto: RESPUESTA });
});

test("tras el corte, solo cuenta la respuesta que se estaba mandando", async () => {
  const casos: Record<string, Parameters<typeof conRespuesta>[0]> = {
    "sigue sin confirmar": { estado: "pendiente" },
    "una igual que ya estaba": { marca_tiempo: ANTES },
    "otra respuesta": { texto: "Otra cosa" },
    "el cliente escribio lo mismo": { direccion: "entrante", estado: "recibido" },
  };
  for (const [caso, cambios] of Object.entries(casos)) {
    const hilo = await abrirHilo(seCorta);
    await hilo.responder(RESPUESTA);
    assert.deepEqual(hilo.ver(conRespuesta(cambios)), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA }, caso);
  }
});

test("si al responder no habian cargado los mensajes, una respuesta vieja igual no quita el aviso", async () => {
  const hilo = await abrirHilo(seCorta);
  await hilo.responder(RESPUESTA, []);
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: MENSAJE_SIN_CONFIRMAR, texto: RESPUESTA });
});

test("lo que se escribe despues del corte no se borra", async () => {
  const hilo = await abrirHilo(seCorta);
  await hilo.responder(RESPUESTA);
  hilo.escribir("Otra respuesta");
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: null, texto: "Otra respuesta" });
});

test("la respuesta que se corto no quita el error de un envio posterior", async () => {
  const hilo = await abrirHilo(seCorta, async () => ({ ok: false, error: "Espera un momento." }));
  await hilo.responder(RESPUESTA);
  await hilo.responder(RESPUESTA);
  assert.deepEqual(hilo.ver(conRespuesta()), { aviso: "Espera un momento.", texto: RESPUESTA });
});
