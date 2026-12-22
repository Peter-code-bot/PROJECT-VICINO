/**
 * Los interruptores de /configuracion/notificaciones cuando el guardado no
 * contesta.
 *
 * Una accion del servidor devuelve `{ error }` cuando dice que no, pero LANZA
 * si la peticion se corta. Sin atrapar eso, lo que venia despues de la llamada
 * no corria: el interruptor se quedaba movido, apagado y girando, sin aviso y
 * sin forma de reintentar, diciendo algo que la cuenta no tenia guardado.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buscarPorProp, cargarReal } from "../../../../lib/pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../../../../lib/pruebas/pintar-cliente";
import { MENSAJE_OTRA_VERSION } from "../../../../lib/sin-lanzar";

type Formulario = (props: { preferenciasIniciales: Record<string, boolean> }) => unknown;
type Guardar = (clave: string, activa: boolean) => Promise<{ success?: true; error?: string }>;
interface Aviso {
  mensaje: string;
  boton: string | null;
  alTocar: (() => void) | null;
}

/** Deja correr lo que el toque puso en marcha: el onClick no devuelve su promesa. */
const asentar = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolver) => setImmediate(resolver));
};

async function montar(guardar: Guardar, iniciales: Record<string, boolean> = {}) {
  const pintor = pintorDeCliente();
  const avisos: Aviso[] = [];
  const guardados: Array<[string, boolean]> = [];
  let recargas = 0;
  const anotar = (mensaje: string, opciones?: { action?: { label: string; onClick: () => void } }) => {
    avisos.push({ mensaje, boton: opciones?.action?.label ?? null, alTocar: opciones?.action?.onClick ?? null });
    return avisos.length;
  };
  const { PreferenciasForm } = await cargarReal<{ PreferenciasForm: Formulario }>(
    "app/(marketplace)/configuracion/notificaciones/preferencias-form.tsx",
    {
      stubs: {
        react: pintor.react,
        sonner: { toast: Object.assign(anotar, { error: anotar, success: () => 0, dismiss: () => undefined }) },
        "@/hooks/usePushNotifications": {
          leerPermisoPush: async () => "no-nativo",
          pedirPermisoPush: async () => "no-nativo",
        },
        "./actions": {
          guardarPreferenciaNotificacion: (clave: string, activa: boolean) => {
            guardados.push([clave, activa]);
            return guardar(clave, activa);
          },
        },
      },
      globales: { window: { location: { reload: () => { recargas += 1; } } } },
    },
  );
  const pantalla = pintor.montar(PreferenciasForm, { preferenciasIniciales: iniciales });
  const interruptor = (titulo: string) => {
    const props = buscarPorProp(pantalla.arbol(), "role", "switch").find((candidato) => textoDe(candidato.children).startsWith(titulo));
    assert.ok(props, `no hay interruptor «${titulo}»`);
    return {
      encendido: props["aria-checked"] === true,
      guardando: props.disabled === true,
      tocar: async () => {
        (props.onClick as () => void)();
        await asentar();
      },
    };
  };
  return { interruptor, avisos, guardados, recargas: () => recargas };
}

test("si la petición se corta al guardar, el interruptor vuelve a su sitio, deja de girar y ofrece reintentar", async () => {
  let cortes = 1;
  const pantalla = await montar(async () => {
    if (cortes > 0) {
      cortes -= 1;
      throw new TypeError("Failed to fetch");
    }
    return { success: true };
  });
  await pantalla.interruptor("Mensajes de chat").tocar();

  const chat = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual(
    { encendido: chat.encendido, guardando: chat.guardando },
    { encendido: true, guardando: false },
    "la pantalla tiene que decir lo que la cuenta tiene guardado, y dejar tocar otra vez",
  );
  assert.equal(pantalla.avisos.length, 1);
  assert.equal(pantalla.avisos[0]?.boton, "Reintentar");
  assert.doesNotMatch(pantalla.avisos[0]?.mensaje ?? "", /fetch/i, "el texto del navegador no llega a la persona");

  // Reintentar repite el MISMO cambio, no el contrario.
  pantalla.avisos[0]?.alTocar?.();
  await asentar();
  assert.deepEqual(pantalla.guardados, [["chat", false], ["chat", false]]);
  const tras = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual({ encendido: tras.encendido, guardando: tras.guardando }, { encendido: false, guardando: false });
});

test("el corte de un interruptor no deja girando ni mueve a los demás", async () => {
  const pantalla = await montar(async (clave) => {
    if (clave === "ventas") throw new TypeError("Load failed");
    return { success: true };
  }, { comunidades: false });
  await pantalla.interruptor("Ventas y citas").tocar();
  await pantalla.interruptor("Mensajes de chat").tocar();

  const estado = Object.fromEntries(
    ["Mensajes de chat", "Ventas y citas", "Comunidades", "Novedades de VICINO"].map((titulo) => {
      const { encendido, guardando } = pantalla.interruptor(titulo);
      return [titulo, { encendido, guardando }];
    }),
  );
  assert.deepEqual(estado, {
    "Mensajes de chat": { encendido: false, guardando: false },
    "Ventas y citas": { encendido: true, guardando: false },
    Comunidades: { encendido: false, guardando: false },
    "Novedades de VICINO": { encendido: true, guardando: false },
  });
});

test("desde una página de la versión anterior ofrece actualizar, no reintentar lo que no va a salir", async () => {
  const pantalla = await montar(() =>
    Promise.reject(Object.assign(new Error("Server Action was not found on the server."), { name: "UnrecognizedActionError" })));
  await pantalla.interruptor("Mensajes de chat").tocar();

  const chat = pantalla.interruptor("Mensajes de chat");
  assert.deepEqual({ encendido: chat.encendido, guardando: chat.guardando }, { encendido: true, guardando: false });
  assert.deepEqual(pantalla.avisos.map(({ mensaje, boton }) => ({ mensaje, boton })), [{ mensaje: MENSAJE_OTRA_VERSION, boton: "Actualizar" }]);
  pantalla.avisos[0]?.alTocar?.();
  assert.equal(pantalla.recargas(), 1);
});

test("si el servidor dice que no, vuelve a su sitio con el motivo del servidor", async () => {
  const pantalla = await montar(async () => ({ error: "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo." }));
  await pantalla.interruptor("Comunidades").tocar();

  const comunidades = pantalla.interruptor("Comunidades");
  assert.deepEqual({ encendido: comunidades.encendido, guardando: comunidades.guardando }, { encendido: true, guardando: false });
  assert.deepEqual(pantalla.avisos.map(({ mensaje, boton }) => ({ mensaje, boton })), [
    { mensaje: "No se pudo guardar. Revisa tu conexión e inténtalo de nuevo.", boton: "Reintentar" },
  ]);
});

test("si se guardó, se queda en lo elegido y no avisa de nada", async () => {
  const pantalla = await montar(async () => ({ success: true }));
  await pantalla.interruptor("Novedades de VICINO").tocar();

  const novedades = pantalla.interruptor("Novedades de VICINO");
  assert.deepEqual({ encendido: novedades.encendido, guardando: novedades.guardando }, { encendido: false, guardando: false });
  assert.deepEqual(pantalla.guardados, [["novedades", false]]);
  assert.deepEqual(pantalla.avisos, []);
});
