"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChatOperation } from "@/lib/chat/operations";
import { reintentoSolo } from "@/lib/net/reintento-solo";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { pagosHabilitado } from "@/lib/pagos/flag";
import { leerOrdenes } from "@/lib/pagos/leer-ordenes";
import { ventaCandidata } from "@/lib/pagos/oferta";
import type { OrdenPagoVista, ReclamoVista } from "@/lib/pagos/tipos";

export interface PagoDeVenta {
  orden: OrdenPagoVista | null;
  reclamo: ReclamoVista | null;
  disputaDelBanco: boolean;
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
 * un corte de red invitaria a confirmar la venta por el camino de siempre. Y se
 * vuelve a pedir solo: sin su orden, una venta devuelta se lee «completada».
 *
 * `vuelta` cambia con cada `refrescar`, para quien lee pagos aparte (PagosSinVentas).
 */
export function usePagosDeOperaciones(i: {
  operaciones: ChatOperation[];
  userId: string;
  habilitado: boolean;
}): { porVenta: ReadonlyMap<string, PagoDeVenta>; vuelta: number; refrescar: () => void } {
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

    const leer = async () => {
      const leidas = await leerOrdenes(supabase, { ventas: ids });
      if (!vigente) return;
      if (!leidas) {
        reintento.fallo();
        return;
      }

      const ordenPorVenta = new Map(leidas.flatMap((leida) => (leida.orden.sale_confirmation_id ? [[leida.orden.sale_confirmation_id, leida] as const] : [])));
      const sinOrden = idsCandidatas.filter((venta) => !ordenPorVenta.has(venta));
      const ofertas = await Promise.all(sinOrden.map(async (venta) => [venta, await cliente.puedeOfrecer(venta)] as const));
      if (!vigente) return;

      setPorVenta((anterior) => {
        const siguiente = new Map<string, PagoDeVenta>();
        for (const venta of ids) {
          const leida = ordenPorVenta.get(venta);
          const oferta = ofertas.find(([id]) => id === venta)?.[1];
          // Si la pregunta fallo no se sabe, y se queda lo que ya decia: quitar
          // el boton se llevaria tambien el aviso que acaba de dar.
          const sePuede = oferta?.ok === false ? anterior.get(venta)?.puedeOfrecer : oferta?.datos;
          siguiente.set(venta, {
            orden: leida?.orden ?? null,
            reclamo: leida?.reclamo ?? null,
            disputaDelBanco: leida?.disputaDelBanco ?? false,
            puedeOfrecer: !leida && sePuede === true,
          });
        }
        return siguiente;
      });
    };
    const reintento = reintentoSolo(() => void leer());
    void leer();

    return () => {
      vigente = false;
      reintento.parar();
    };
      // firma y vuelta no se leen dentro: estan para volver a leer cuando cambia
    // una venta o alguien pide refrescar.
  }, [habilitado, llaveVentas, firma, llaveCandidatas, vuelta]);

  return { porVenta: habilitado ? porVenta : VACIO, vuelta, refrescar };
}
