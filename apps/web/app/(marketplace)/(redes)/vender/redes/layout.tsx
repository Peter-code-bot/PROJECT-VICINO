import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { conectoAlguna } from "@/lib/redes/conexiones";
import { createClient } from "@/lib/supabase/server";

/** Con lo suyo puede entrar siempre: a verlo, a comprobarlo y a soltarlo. */
async function yaConectoAlguna(): Promise<boolean> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user !== null && conectoAlguna(supabase, user.id);
}

/**
 * Apagada, esta dirección contesta 404 de verdad, como si no existiera, a quien no ha
 * conectado ninguna por su cuenta. Por qué aquí y además en la página: ver
 * [categoria]/layout.tsx. Y por qué en un grupo, `(redes)`, y no en la carpeta de
 * Vender: su loading.tsx quedaría por encima de esta puerta.
 */
export default async function MisRedesLayout({ children }: { children: ReactNode }) {
  if (!CONECTAR_REDES_ACTIVO && !(await yaConectoAlguna())) notFound();
  return children;
}
