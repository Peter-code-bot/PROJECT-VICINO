import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal } from "../../../lib/pruebas/cargar-real";

const VENDEDOR = "11111111-1111-4111-8111-111111111111";
const FICHA = "33333333-3333-4333-8333-333333333333";

const PERFIL = { nombre: "Lupe Rojas", nombre_negocio: "Panadería Lupe", seller_type: "business", es_vendedor: true };
const PRODUCTO = { titulo: "Pastel de tres leches" };

type Props = { vendedorId: string; productoId?: string; compra: boolean; onAceptar: () => void };
type Fila = Record<string, unknown> | null;

/** La pregunta tal como se lee cuando ya contestó (o falló) la consulta de nombres, y su botón de aceptar. */
async function leer(props: Omit<Props, "onAceptar">, filas: { profiles?: Fila; products_services?: Fila } | Error) {
  const estados: unknown[] = [];
  const consultas: string[] = [];
  let turno = 0;
  let aceptadas = 0;
  let pulsar = () => {};
  let efecto = () => {};
  const { ConfirmarEntrada } = await cargarReal<{ ConfirmarEntrada: (p: Props) => React.ReactElement }>(
    "app/(marketplace)/chat/confirmar-entrada.tsx",
    {
      stubs: {
        react: {
          useState: (inicial: unknown) => {
            const n = turno++;
            if (!(n in estados)) estados[n] = inicial;
            return [estados[n], (valor: unknown) => { estados[n] = valor; }];
          },
          useEffect: (fn: () => void) => { efecto = fn; },
        },
        "next/link": { default: "a" },
        "@/components/ui/button": { Button: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => {
          pulsar = onClick;
          return createElement("button", null, children);
        } },
        "@/lib/supabase/client": { createClient: () => ({
          from: (tabla: "profiles" | "products_services") => ({
            select: () => ({ eq: (_columna: string, id: string) => ({ maybeSingle: async () => {
              consultas.push(`${tabla}:${id}`);
              if (filas instanceof Error) throw filas;
              return { data: filas[tabla] ?? null, error: null };
            } }) }),
          }),
        }) },
      },
    },
  );
  const pintar = () => { turno = 0; return renderToStaticMarkup(ConfirmarEntrada({ ...props, onAceptar: () => { aceptadas++; } })); };
  const antes = pintar();
  efecto();
  await new Promise((seguir) => setImmediate(seguir));
  const texto = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const despues = pintar();
  return { antes: texto(antes), despues: texto(despues), html: despues, consultas, aceptar: () => { pulsar(); return aceptadas; } };
}

test("con intención de compra dice qué producto, a quién se avisa y qué hace el botón", async () => {
  const { antes, despues, html, aceptar } = await leer({ vendedorId: VENDEDOR, productoId: FICHA, compra: true }, { profiles: PERFIL, products_services: PRODUCTO });
  assert.match(antes, /esta publicación/); // antes de tener los nombres ya se entiende
  assert.match(despues, /¿Quieres comprar «Pastel de tres leches»\?/);
  assert.match(despues, /Le avisaremos a Panadería Lupe/);
  assert.match(despues, /Sí, avisarle/);
  assert.match(html, new RegExp(`href="/vendedor/${VENDEDOR}"[^>]*>Ahora no<`));
  assert.equal(aceptar(), 1);
});

test("para solo escribir no habla de comprar y aclara que no se envía nada", async () => {
  const { despues, consultas } = await leer({ vendedorId: VENDEDOR, compra: false }, { profiles: PERFIL });
  assert.match(despues, /¿Abrir una conversación con Panadería Lupe\?/);
  assert.match(despues, /No se envía nada hasta que escribas/);
  assert.doesNotMatch(despues, /comprar|avisar/i);
  assert.deepEqual(consultas, [`profiles:${VENDEDOR}`]);
});

test("si los nombres no llegan, la pregunta se entiende igual", async () => {
  for (const filas of [new Error("Sin conexión"), { profiles: null, products_services: null }]) {
    const { despues } = await leer({ vendedorId: VENDEDOR, productoId: FICHA, compra: true }, filas);
    assert.match(despues, /¿Quieres comprar esta publicación\?/);
    assert.match(despues, /Le avisaremos a quien la vende/);
  }
});

test("con un vendedor mal escrito no se consulta nada y «Ahora no» vuelve a la lista", async () => {
  const { html, consultas } = await leer({ vendedorId: "no-es-un-id", productoId: "tampoco", compra: false }, {});
  assert.deepEqual(consultas, []);
  assert.match(html, /href="\/chat"[^>]*>Ahora no</);
});
