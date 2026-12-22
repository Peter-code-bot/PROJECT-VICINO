"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { publicProfileName } from "@vicino/shared";
import { Button } from "@/components/ui/button";
import { opaqueId } from "@/lib/atribucion/contrato";
import { createClient } from "@/lib/supabase/client";

interface ConfirmarEntradaProps {
  vendedorId: string;
  productoId?: string;
  /** true si al aceptar se le avisa al vendedor que la persona quiere comprar. */
  compra: boolean;
  onAceptar: () => void;
}

/**
 * Lo que ve quien llega a una conversación por un enlace y no por un botón de
 * la app: con quién es, qué va a pasar y un botón para aceptarlo.
 */
export function ConfirmarEntrada({ vendedorId, productoId, compra, onAceptar }: ConfirmarEntradaProps) {
  const vendedor = opaqueId(vendedorId);
  const producto = opaqueId(productoId);
  const [nombre, setNombre] = useState("");
  const [titulo, setTitulo] = useState("");

  // Los nombres solo aclaran: si no llegan, la pregunta se entiende igual.
  useEffect(() => {
    let vigente = true;
    const supabase = createClient();
    if (vendedor) {
      void supabase.from("profiles").select("nombre, nombre_negocio, seller_type, es_vendedor").eq("id", vendedor).maybeSingle()
        .then(({ data }) => { if (vigente && data) setNombre(publicProfileName(data, "")); }, () => {});
    }
    if (producto) {
      void supabase.from("products_services").select("titulo").eq("id", producto).maybeSingle()
        .then(({ data }) => { if (vigente && data) setTitulo(data.titulo); }, () => {});
    }
    return () => { vigente = false; };
  }, [vendedor, producto]);

  const publicacion = titulo ? `«${titulo}»` : "esta publicación";
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-6 px-4 py-12 text-center">
      <div role="status" className="space-y-2 [overflow-wrap:anywhere]">
        <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">
          {compra ? `¿Quieres comprar ${publicacion}?` : `¿Abrir una conversación con ${nombre || "quien vende"}?`}
        </h1>
        <p className="text-sm text-[color:var(--fg-muted)]">
          {compra
            ? `Le avisaremos a ${nombre || "quien la vende"} y se abrirá la conversación.`
            : `${producto ? `Es sobre ${publicacion}. ` : ""}No se envía nada hasta que escribas.`}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Button type="button" size="lg" onClick={onAceptar}>
          {compra ? "Sí, avisarle" : "Abrir conversación"}
        </Button>
        <Link
          href={vendedor ? `/vendedor/${vendedor}` : "/chat"}
          className="inline-flex h-12 items-center justify-center rounded-xl text-base font-semibold text-[color:var(--fg-muted)] transition-colors hover:text-[color:var(--fg)]"
        >
          Ahora no
        </Link>
      </div>
    </div>
  );
}
