export interface PublicProfileIdentity {
  nombre: string | null;
  es_vendedor: boolean | null;
  seller_type: string | null;
  nombre_negocio: string | null;
}

/** The visible account identity; the stored personal name remains untouched. */
export function publicProfileName(value: unknown, fallback = "Usuario"): string {
  const profile = Array.isArray(value) ? value[0] : value;
  if (!profile || typeof profile !== "object") return fallback;
  const identity = profile as Record<string, unknown>;
  if (identity.es_vendedor === true && identity.seller_type === "business") {
    const business = typeof identity.nombre_negocio === "string" ? identity.nombre_negocio.trim() : "";
    return business || "Tienda";
  }
  const personal = typeof identity.nombre === "string" ? identity.nombre.trim() : "";
  return personal || fallback;
}

/** A value for a PostgREST OR filter: quoted, so its commas and parentheses stay text. */
export function quotedFilterValue(value: string): string {
  // PostgREST quoted values escape both quotes and backslashes; Supabase encodes the URL.
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Each letter with its accented forms: "pina" finds "Piña" and "jia" finds "Jiā". */
const LETTERS_WITH_ACCENTS = ["aáàâäãåā", "eéèêëē", "iíìîïī", "oóòôöõō", "uúùûüū", "nñ", "cç"];

/**
 * What a person typed as a pattern for PostgREST `imatch`: found anywhere, ignoring case
 * and accents, with every sign taken literally. Words may have others between them:
 * "maria perez" finds "María José Pérez". Only the first 60 characters count, because the
 * pattern travels in the URL.
 */
export function searchPattern(text: string): string {
  return Array.from(text.normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ")).slice(0, 60).map((char) => {
    if (char === " ") return ".*";
    const forms = LETTERS_WITH_ACCENTS.find((letters) => letters.includes(char));
    return forms ? `[${forms}]` : char.replace(/[\\^$.|?*+()[\]{}]/, "\\$&");
  }).join("");
}

/** PostgREST OR filter that looks for the text a person typed in that same visible identity. */
export function publicProfileSearchFilter(text: string): string {
  const pattern = quotedFilterValue(searchPattern(text));
  return `and(es_vendedor.eq.true,seller_type.eq.business,nombre_negocio.imatch.${pattern}),and(or(es_vendedor.is.null,es_vendedor.eq.false,seller_type.is.null,seller_type.neq.business),nombre.imatch.${pattern})`;
}
