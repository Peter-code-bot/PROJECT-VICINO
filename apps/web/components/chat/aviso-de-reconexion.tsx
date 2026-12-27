import Link from "next/link";
import { NOMBRE_DE_RED, type RedConectable } from "@/lib/redes/estados-de-conexion";

const lista = new Intl.ListFormat("es-MX", { type: "conjunction" });

/**
 * Arriba de la lista de Mensajes, la red de la tienda que se cayo: sus clientes le siguen
 * escribiendo ahi y, si no entra a «Mis redes», no se entera. Cuales son se lo da la lista, que ya
 * las trae: si las leyera por su cuenta, la base leeria la lista dos veces. No dice que hacer:
 * aqui no se sabe si esa tienda todavia puede conectar, y «Mis redes» si lo sabe.
 */
export function AvisoDeReconexion({ caidas }: { caidas: readonly RedConectable[] }): React.JSX.Element | null {
  if (caidas.length === 0) return null;
  const cuales = lista.format(caidas.map((red, i) => `${i === 0 ? "Tu" : "tu"} ${NOMBRE_DE_RED[red]}`));
  return (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center justify-between gap-x-4 rounded-xl border border-[color:var(--warning)]/30 bg-[color:var(--warning)]/10 px-4 py-1 text-sm text-[color:var(--fg)]"
    >
      <p className="py-2">{cuales} {caidas.length > 1 ? "dejaron" : "dejó"} de funcionar en VICINO.</p>
      <Link
        href="/vender/redes"
        prefetch={false}
        className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
      >
        Ir a «Mis redes»
      </Link>
    </div>
  );
}
