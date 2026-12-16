"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChatOperation } from "@/lib/chat/operations";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { ventaCandidata } from "@/lib/pagos/oferta";
import {
  COLUMNAS_ORDEN_VISTA,
  COLUMNAS_RECLAMO_VISTA,
  ordenPagoVistaSchema,
  reclamoVistaSchema,
  type OrdenPagoVista,
  type ReclamoVista,
} from "@/lib/pagos/tipos";

export interface PagoDeVenta {
  orden: OrdenPagoVista | null;
  reclamo: ReclamoVista | null;
  puedeOfrecer: boolean;
}

const VACIO: ReadonlyMap<string, PagoDeVenta> = new Map();

/**
 * Las ordenes de Pago al recibir de las ventas que el chat tiene cargadas, su
 * reclamo mas reciente y, para las ventas candidatas sin orden, si la base deja
 * ofrecer el boton (pagos_puede_ofrecer).
 *
 * `habilitado` decide si se leen las ordenes; la oferta (`pagos_puede_ofrecer`)
 * ademas exige la bandera, porque el boton es una entrada y la bandera las
 * esconde. Quien llama pasa `habilitado` con la bandera encendida o cuando el
 * chat ya tiene un aviso de pago: asi la tarjeta de una orden que ya existe se
 * sigue viendo con la bandera apagada, y sin bandera ni avisos no se consulta
 * nada (las tablas pueden no existir aun en la base del despliegue, y una
 * consulta fallida por cada chat abierto seria ruido en Sentry).
 *
 * Un fallo de lectura conserva lo que ya habia: una tarjeta que desaparece por
 * un corte de red invitaria a confirmar la venta por el camino de siempre.
 */
export function usePagosDeOperaciones(i: {
  operaciones: ChatOperation[];
  userId: string;
  habilitado: boolean;
}): { porVenta: ReadonlyMap<string, PagoDeVenta>; refrescar: () => void } {
  const { operaciones, userId, habilitado } = i;
  const [porVenta, setPorVenta] = useState<ReadonlyMap<string, PagoDeVenta>>(VACIO);
  const [vuelta, setVuelta] = useState(0);
  const refrescar = useCallback(() => setVuelta((n) => n + 1), []);

  // Llaves de texto: el arreglo de operaciones cambia de identidad en cada
  // refresco del chat aunque las ventas sean las mismas. La firma lleva el
  // estado de cada venta para volver a leer cuando una cambia (una orden que se
  // cancela tambien cancela su venta, y eso llega por Realtime de la venta).
  const { llaveVentas, firma, llaveCandidatas } = useMemo(() => {
    const porVenta = new Map<string, string>();
    for (const op of operaciones) {
      if (op.saleId) porVenta.set(op.saleId, `${op.saleId}:${op.status}:${op.buyerConfirmed}:${op.sellerConfirmed}`);
    }
    const ids = [...porVenta.keys()].sort();
    const candidatas = pagosHabilitado()
      ? [...new Set(operaciones.filter((op) => ventaCandidata(op, userId)).map((op) => op.saleId as string))].sort()
      : [];
    return {
      llaveVentas: ids.join(","),
      firma: ids.map((id) => porVenta.get(id)).join(","),
      llaveCandidatas: candidatas.join(","),
    };
  }, [operaciones, userId]);

  useEffect(() => {
    if (!habilitado || llaveVentas === "") return;
    let vigente = true;
    const supabase = createClient();
    const cliente = crearClientePagos(supabase);
    const ids = llaveVentas.split(",");
    const idsCandidatas = llaveCandidatas === "" ? [] : llaveCandidatas.split(",");

    void (async () => {
      const { data: filasOrdenes, error: errorOrdenes } = await supabase
        .from("ordenes_pago")
        .select(COLUMNAS_ORDEN_VISTA)
        .in("sale_confirmation_id", ids);
      if (!vigente || errorOrdenes) return;
      const ordenes = ordenPagoVistaSchema.array().safeParse(filasOrdenes ?? []);
      if (!ordenes.success) return;

      const reclamos = new Map<string, ReclamoVista>();
      if (ordenes.data.length > 0) {
        const { data: filasReclamos, error: errorReclamos } = await supabase
          .from("ordenes_reclamos")
          .select(COLUMNAS_RECLAMO_VISTA)
          .in("orden_id", ordenes.data.map((orden) => orden.id))
          .order("abierto_at", { ascending: false });
        if (!vigente || errorReclamos) return;
        const leidos = reclamoVistaSchema.array().safeParse(filasReclamos ?? []);
        if (!leidos.success) return;
        // Uno por orden: el abierto si lo hay; si no, el mas reciente.
        for (const reclamo of leidos.data) {
          const previo = reclamos.get(reclamo.orden_id);
          if (!previo || (previo.estado !== "abierto" && reclamo.estado === "abierto")) reclamos.set(reclamo.orden_id, reclamo);
        }
      }

      const ordenPorVenta = new Map(ordenes.data.flatMap((orden) => (orden.sale_confirmation_id ? [[orden.sale_confirmation_id, orden] as const] : [])));
      const sinOrden = idsCandidatas.filter((venta) => !ordenPorVenta.has(venta));
      const ofertas = await Promise.all(sinOrden.map(async (venta) => [venta, await cliente.puedeOfrecer(venta)] as const));
      if (!vigente) return;

      const siguiente = new Map<string, PagoDeVenta>();
      for (const venta of ids) {
        const orden = ordenPorVenta.get(venta) ?? null;
        const oferta = ofertas.find(([id]) => id === venta)?.[1];
        siguiente.set(venta, {
          orden,
          reclamo: orden ? (reclamos.get(orden.id) ?? null) : null,
          puedeOfrecer: orden === null && oferta?.ok === true && oferta.datos === true,
        });
      }
      setPorVenta(siguiente);
    })();

    return () => {
      vigente = false;
    };
      // firma y vuelta no se leen dentro: estan para volver a leer cuando cambia
    // una venta o alguien pide refrescar.
  }, [habilitado, llaveVentas, firma, llaveCandidatas, vuelta]);

  return { porVenta: habilitado ? porVenta : VACIO, refrescar };
}
