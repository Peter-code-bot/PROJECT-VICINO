/**
 * «Abrir a todas las tiendas», en /admin/redes: qué pregunta, qué manda, y qué pasa si la clave no era. La pregunta es la
 * misma de agregar y quitar una tienda (quien-puede-conectar.test.ts).
 * La acción de verdad va en actions.test.ts, y con la base en scripts/test-panel-de-redes.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { pintorConHijos, textoDe } from "../../../lib/pruebas/pintar-cliente";

const reposo = () => new Promise((listo) => setImmediate(listo));

interface Dialogo { open: boolean; onOpenChange: (abierto: boolean) => void }
interface Campo { value: string; type: string; onChange: (evento: unknown) => void }

async function pintar(abierto: boolean) {
  const pintor = pintorConHijos();
  const [mandadas, avisos] = [espia<[boolean, string]>(), espia<[string]>()];
  const contesta = { ok: true, mensaje: "Hecho." };
  const { AbrirATodas } = await cargarReal<typeof import("./abrir-a-todas")>("app/admin/redes/abrir-a-todas.tsx", {
    stubs: {
      react: pintor.react,
      "@/components/ui/button": { Button: "button" },
      "@/components/ui/boton-de-confirmar": { BotonDeConfirmar: "button" },
      "@/components/ui/dialog": {
        Dialog: "dialog", DialogContent: "div", DialogDescription: "p", DialogHeader: "header", DialogTitle: "h2", DialogTrigger: "span",
      },
      "../whatsapp/conectar-form": { CAMPO: "campo", sinCorte: (accion: Promise<unknown>) => accion },
      "./actions": { abrirATodas: async (abrir: boolean, clave: string) => (mandadas(abrir, clave), { ...contesta }) },
      sonner: { toast: { success: avisos } },
    },
  });
  const props = { abierto };
  const pantalla = pintor.montar(AbrirATodas, props);
  const uno = <T>(tipo: string): T => buscarElementos(pantalla.arbol(), tipo)[0]!.props as T;
  const campo = () => uno<Campo>("input");
  return {
    ...pantalla, props, contesta, mandadas, avisos, campo,
    dialogo: () => uno<Dialogo>("dialog"),
    titulo: () => textoDe(buscarElementos(pantalla.arbol(), "h2")),
    alerta: () => buscarPorProp(pantalla.arbol(), "role", "alert").map(({ children }) => textoDe(children)),
    seConfirma: () => buscarElementos(pantalla.arbol(), "button").filter(({ props: suyas }) => suyas?.type === "submit").map(({ props: suyas }) => suyas?.disabled !== true),
    escribir: (value: string) => campo().onChange({ target: { value } }),
    enviar: async () => {
      uno<{ onSubmit: (evento: unknown) => void }>("form").onSubmit({ preventDefault: () => {} });
      await reposo();
    },
  };
}

test("pregunta antes, y sin la clave no se puede confirmar; al cerrarlo no se queda escrita", async () => {
  for (const [abierto, boton, titulo] of [
    [false, "Abrir a todas las tiendas", "¿Abrir «Mis redes» a todas las tiendas?"],
    [true, "Dejar solo las de la lista", "¿Dejar solo las de la lista?"],
  ] as const) {
    const p = await pintar(abierto);
    assert.deepEqual([p.botones()[0], p.dialogo().open], [boton, false]);
    p.dialogo().onOpenChange(true);
    assert.deepEqual([p.dialogo().open, p.titulo(), p.campo().type, p.seConfirma()], [true, titulo, "password", [false]]);
    p.escribir("algo");
    assert.deepEqual(p.seConfirma(), [true]);
    await p.tocar("Cancelar");
    assert.deepEqual([p.dialogo().open, p.mandadas.llamadas], [false, []]);
    p.dialogo().onOpenChange(true);
    assert.equal(p.campo().value, "");
  }
});

test("manda lo que preguntó, con la clave; si no era, lo dice ahí mismo y lo escrito se queda", async () => {
  const p = await pintar(false);
  p.dialogo().onOpenChange(true);
  p.escribir("mala");
  // Mientras la escribe, el panel se refresca: alguien más ya lo abrió. Lo que se confirma es lo que se leyó.
  p.props.abierto = true;
  Object.assign(p.contesta, { ok: false, mensaje: "Clave de seguridad incorrecta." });
  await p.enviar();
  assert.deepEqual([p.mandadas.llamadas, p.titulo()], [[[true, "mala"]], "¿Abrir «Mis redes» a todas las tiendas?"]);
  assert.deepEqual([p.dialogo().open, p.campo().value, p.alerta(), p.avisos.llamadas], [true, "mala", ["Clave de seguridad incorrecta."], []]);

  Object.assign(p.contesta, { ok: true, mensaje: "Hecho." });
  p.escribir("buena");
  await p.enviar();
  assert.deepEqual([p.mandadas.llamadas.at(-1), p.dialogo().open, p.alerta(), p.avisos.llamadas], [[true, "buena"], false, [], [["Hecho."]]]);
  // La siguiente pregunta ya es la contraria.
  p.dialogo().onOpenChange(true);
  assert.deepEqual([p.titulo(), p.campo().value], ["¿Dejar solo las de la lista?", ""]);
});
