import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { TEXTOS_LEGALES, textoLegal, type DocumentoLegal, type TextoLegal } from "@vicino/shared";
import type { Database } from "@/types/database.types";
import { textosQueFaltan } from "./textos-que-faltan";

type Base = Pick<SupabaseClient<Database>, "from" | "rpc">;

/**
 * El texto que vale ahora, o null si la base no contestó. «now» lo resuelve Postgres: el
 * cambio llega con el reloj de la base, no con el de este servidor ni el del teléfono.
 *
 * Si vale uno que esta web no tiene, el más nuevo de los que sí: lo mismo que ayer.
 */
export async function leerTextoVigente(supabase: Base, documento: DocumentoLegal): Promise<TextoLegal | null> {
  const { data, error } = await supabase
    .from("legal_documents")
    .select("documento, version")
    .eq("documento", documento)
    .lte("vigente_desde", "now")
    .order("vigente_desde", { ascending: false })
    .order("publicado_en", { ascending: false });
  if (error) Sentry.captureException(error, { tags: { query: "legal_documents" } });
  const enVigor = data ?? [];
  textosQueFaltan(enVigor.slice(0, 1), "vigente");
  for (const { version } of enVigor) {
    const texto = textoLegal(documento, version);
    if (texto) return texto;
  }
  return null;
}

/** Lo mismo para quien necesita un texto sí o sí: sin respuesta, el más viejo, que ya se publicó. */
export async function textoVigente(supabase: Base, documento: DocumentoLegal): Promise<TextoLegal> {
  return (await leerTextoVigente(supabase, documento)) ?? TEXTOS_LEGALES[documento][0];
}

/** El próximo texto anunciado que esta web tiene, y desde cuándo vale. Con `version`, ese y no otro. */
export async function textoAnunciado(
  supabase: Base,
  documento: DocumentoLegal,
  version?: string,
): Promise<{ texto: TextoLegal; vigenteDesde: string } | null> {
  const { data, error } = await supabase.rpc("avisos_legales_pendientes");
  if (error) Sentry.captureException(error, { tags: { query: "avisos_legales_pendientes" } });
  for (const aviso of data ?? []) {
    if (aviso.documento !== documento || (version !== undefined && aviso.version !== version)) continue;
    const texto = textoLegal(documento, aviso.version);
    if (texto) return { texto, vigenteDesde: aviso.vigente_desde };
  }
  return null;
}
