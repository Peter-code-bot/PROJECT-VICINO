import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { conectoAlguna, puedeConectar } from "@/lib/redes/conexiones";
import { createClient } from "@/lib/supabase/server";

/** Quien puede conectar, y quien ya conectó alguna: con lo suyo entra siempre, a verlo, a comprobarlo, a soltarlo y a quitarlo. */
async function puedePasar(): Promise<boolean> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  // Encendida, a quien no ha entrado la página lo manda a entrar, y vuelve a pasar por aquí.
  if (!user) return CONECTAR_REDES_ACTIVO;
  return (await puedeConectar(supabase)) || conectoAlguna(supabase, user.id);
}

/**
 * A quien no puede conectar ni ha conectado ninguna por su cuenta, esta dirección le contesta
 * 404 de verdad, como si no existiera. Por qué aquí y además en la página: ver
 * [categoria]/layout.tsx. Y por qué en un grupo, `(redes)`, y no en la carpeta de
 * Vender: su loading.tsx quedaría por encima de esta puerta.
 */
export default async function MisRedesLayout({ children }: { children: ReactNode }) {
  if (!(await puedePasar())) notFound();
  return children;
}
