import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";

/**
 * Apagada, esta dirección contesta 404 de verdad, como si no existiera. Por qué aquí
 * y además en la página: ver [categoria]/layout.tsx. Y por qué en un grupo, `(redes)`,
 * y no en la carpeta de Vender: su loading.tsx quedaría por encima de esta puerta.
 */
export default function MisRedesLayout({ children }: { children: ReactNode }) {
  if (!CONECTAR_REDES_ACTIVO) notFound();
  return children;
}
