/**
 * Una base sin nada, para levantar la app compilada sin cuentas ni secretos:
 *
 *   NODE_OPTIONS="--import=$PWD/scripts/lib/base-vacia.mjs" pnpm exec next start -p 3116
 *
 * A la direccion falsa con la que compila la CI le contesta una lista vacia, que
 * es lo que contesta la de verdad cuando no hay filas. Lo demas sale igual.
 */
const BASE_FALSA = "https://supabase-falso.invalid";
const original = globalThis.fetch;

globalThis.fetch = async (entrada, opciones) => {
  const direccion = new URL(entrada instanceof Request ? entrada.url : String(entrada), BASE_FALSA);
  if (direccion.origin !== BASE_FALSA) return original(entrada, opciones);
  return new Response("[]", { headers: { "Content-Type": "application/json" } });
};
