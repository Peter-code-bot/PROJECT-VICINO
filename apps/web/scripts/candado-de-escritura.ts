/**
 * Candado de los guiones sueltos de apps/web que escriben con la llave maestra: seed-*, fix-*,
 * update-* y clean-*. Usan la base que tenga puesta la computadora, y ninguno pregunta: un
 * descuido llenaria VICINO de tiendas y publicaciones de mentira.
 *
 * Va despues de leer .env.local y antes de crear el cliente. Un guion nuevo que se llame asi y no
 * lo lleve hace fallar la prueba de al lado.
 */

/** El proyecto de produccion. No es secreto: va en la direccion que usa la web. */
const PRODUCCION = "oxxdkwywprkfghhbnoto";
const CONFIRMACION = "VICINO_CONFIRMO_ESCRITURA";

const basePuesta = (): string => process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";

function negarse(...lineas: string[]): never {
  for (const linea of lineas) console.error(linea);
  process.exit(1);
}

/** En la base de verdad no corre nunca, ni diciendolo a proposito. */
export function nuncaEnProduccion(guion: string): void {
  if (basePuesta().toLowerCase().includes(PRODUCCION)) {
    negarse(`${guion} no corre contra produccion. No escribio nada.`, "Pon en NEXT_PUBLIC_SUPABASE_URL la base de pruebas.");
  }
}

/** Y en cualquier otra, solo si se dice a proposito. */
export function exigirPermisoParaEscribir(guion: string): void {
  nuncaEnProduccion(guion);
  if (process.env[CONFIRMACION] === "si") return;
  negarse(
    `${guion} escribe datos de prueba, sin RLS, en la base ${basePuesta() || "(no hay ninguna puesta)"}`,
    "Si de verdad es lo que quieres:",
    `  ${CONFIRMACION}=si npx tsx ${guion}`,
  );
}
