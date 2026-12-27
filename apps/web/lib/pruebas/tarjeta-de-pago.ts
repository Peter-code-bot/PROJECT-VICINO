/**
 * La tarjeta de un pago con todo lo que lleva adentro, sin navegador. Lo que contesta el servidor, lo que se va leyendo
 * de la orden y si la pantalla se ve lo pone la prueba; lo demas es lo de verdad.
 */
import type { TestContext } from "node:test";
import { FunctionsFetchError, FunctionsHttpError } from "@supabase/supabase-js";
import type { OrdenPagoVista, ReclamoVista } from "../pagos/tipos";
import { buscarElementos, buscarPorProp, cargarReal, espia } from "./cargar-real";
import { pintorConHijos, textoDe } from "./pintar-cliente";

export const FECHA_LEJANA = "2099-12-23T02:21:00.000Z";
export const RECLAMO: ReclamoVista = {
  id: "00000000-0000-4000-8000-000000000003", orden_id: "00000000-0000-4000-8000-000000000001", motivo: "danado",
  descripcion: "Llegó rota del asa.", evidencia: null, respuesta: null, respondido_at: null, responder_hasta: FECHA_LEJANA,
  estado: "abierto", resultado: null, monto_reembolso: null, abierto_at: FECHA_LEJANA, resuelto_at: null,
};

/** Lo que salio, el hint con el que se rechaza, o que la llamada se corto antes de saberlo. */
export type Contestacion = { datos: unknown } | { rechazo: string; datos?: object } | { seCorta: true };
type Pedido = [nombre: string, lleva: Record<string, unknown>];

/** Deja correr lo que este en camino, sin mover el reloj de la prueba. */
export async function asentar(): Promise<void> {
  for (let vuelta = 0; vuelta < 3; vuelta += 1) await new Promise<void>((listo) => setImmediate(listo));
}

/** Se quita sola al acabar la prueba, con sus relojes. */
export async function abrirTarjeta(t: TestContext, i: {
  rol: "comprador" | "vendedor";
  orden?: Partial<OrdenPagoVista>;
  reclamo?: ReclamoVista;
  contesta?: (...pedido: Pedido) => Contestacion | Promise<Contestacion>;
}) {
  const pintor = pintorConHijos();
  t.after(() => pintor.salir());
  const pedidos = espia<Pedido>();
  const lecturas = espia<[]>();
  const alCambiarDePantalla = new Set<() => void>();
  const documento = {
    visibilityState: "visible",
    addEventListener: (_evento: string, avisar: () => void) => void alCambiarDePantalla.add(avisar),
    removeEventListener: (_evento: string, avisar: () => void) => void alCambiarDePantalla.delete(avisar),
  };
  const contestar = async (...pedido: Pedido): Promise<Contestacion> => {
    pedidos(...pedido);
    return (await i.contesta?.(...pedido)) ?? { rechazo: "error_interno" };
  };
  const supabase = {
    functions: {
      invoke: async (nombre: string, { body }: { body: Record<string, unknown> }) => {
        const r = await contestar(nombre, body);
        if ("seCorta" in r) return { data: null, error: new FunctionsFetchError(new TypeError("Failed to fetch")) };
        if (!("rechazo" in r)) return { data: { ok: true, datos: r.datos }, error: null };
        const cuerpo = JSON.stringify({ ok: false, error: r.rechazo, datos: r.datos });
        return { data: null, error: new FunctionsHttpError(new Response(cuerpo, { status: 409 })) };
      },
    },
    rpc: async (nombre: string, lleva: Record<string, unknown>) => {
      const r = await contestar(nombre, lleva);
      if ("seCorta" in r) return { data: null, error: { message: "TypeError: Failed to fetch", details: "", hint: "", code: "" } };
      return "rechazo" in r ? { data: null, error: { message: "pagos", details: null, hint: r.rechazo, code: "PT409" } } : { data: r.datos, error: null };
    },
    storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) },
  };
  const { OrdenPagoCard } = await cargarReal<typeof import("../../components/pagos/orden-pago-card")>("components/pagos/orden-pago-card.tsx", {
    globales: { document: documento },
    stubs: {
      react: pintor.react,
      "next/link": { default: () => null },
      "@/lib/pagos/flag": { pagosHabilitado: () => true },
      "@/lib/supabase/client": { createClient: () => supabase },
      "@/lib/chat/attachments": {
        CHAT_BUCKET: "chat-media",
        subirAdjuntos: async (_supabase: unknown, _chat: string, _de: string, fotos: File[]) => fotos.map((foto) => ({ path: `c1/u1/${foto.name}`, tipo: "image" })),
      },
      "@/hooks/use-firmas-adjuntos": { useFirmasAdjuntos: () => new Map() },
    },
  });
  const props: Parameters<typeof OrdenPagoCard>[0] = {
    orden: {
      id: "00000000-0000-4000-8000-000000000001", sale_confirmation_id: "00000000-0000-4000-8000-000000000002", buyer_id: "u1", seller_id: "u2",
      estado: "autorizada", clase_plazo: "general", monto_autorizado: 10_000, monto_capturado: 0, monto_reembolsado: 0,
      pagar_antes_de: FECHA_LEJANA, autorizada_at: FECHA_LEJANA, entregar_antes_de: FECHA_LEJANA, cobrada_at: null, reclamo_hasta: null,
      creada_at: FECHA_LEJANA, actualizada_at: FECHA_LEJANA, ...i.orden,
    },
    reclamo: i.reclamo ?? null, disputaDelBanco: false, rol: i.rol, chatId: "c1", userId: i.rol === "comprador" ? "u1" : "u2", onCambio: lecturas,
  };
  const tarjeta = pintor.montar(OrdenPagoCard, props);
  const pintar = () => {
    const arbol = tarjeta.arbol();
    pintor.correr();
    return arbol;
  };
  const elemento = (etiqueta: string): Record<string, unknown> => buscarElementos(tarjeta.arbol(), etiqueta)[0]?.props ?? {};
  pintar();
  return {
    botones: tarjeta.botones,
    tocar: async (nombre: string) => {
      await tarjeta.tocar(nombre);
      await asentar();
      pintar();
    },
    pedidos,
    /** Las veces que la tarjeta pidio volver a leer. */
    lecturas,
    /** Pinta y corre los efectos, como en la pantalla. */
    pintar,
    /** Llega otra lectura de la orden. */
    seLee: (cambio: Partial<OrdenPagoVista> = {}, reclamo: ReclamoVista | null = props.reclamo) => {
      Object.assign(props, { orden: { ...props.orden, ...cambio }, reclamo });
      pintar();
    },
    /** La pantalla se tapa o se vuelve a ver. */
    seVe: (si: boolean) => {
      documento.visibilityState = si ? "visible" : "hidden";
      for (const avisar of [...alCambiarDePantalla]) avisar();
    },
    texto: () => textoDe(tarjeta.arbol()),
    /** Lo que un lector de pantalla dice en cuanto sale. */
    aviso: () => textoDe({ props: buscarPorProp(tarjeta.arbol(), "role", "alert")[0] }),
    boton: (nombre: string) => buscarElementos(tarjeta.arbol(), "button").find((uno) => textoDe(uno) === nombre)?.props,
    elemento,
    porProp: (prop: string, valor: unknown): Record<string, unknown> => buscarPorProp(tarjeta.arbol(), prop, valor)[0] ?? {},
    escribir: (etiqueta: "input" | "textarea", value: string) => (elemento(etiqueta).onChange as (evento: object) => void)({ target: { value } }),
    mandar: async () => {
      void (elemento("form").onSubmit as (evento: object) => unknown)({ preventDefault() {} });
      await asentar();
      pintar();
    },
  };
}
