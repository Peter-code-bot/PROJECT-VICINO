const mxnFormatter = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatPrice(
  amount: number | string | null | undefined,
): string | null {
  if (amount === null || amount === undefined || amount === "") return null;
  const n = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(n)) return null;
  // Con centavos salen los dos («$22.50»); si al redondear queda entero, ninguno. Sin `trailingZeroDisplay`: Safari 15.4.
  return mxnFormatter.format(n).replace(/\.00$/, "");
}

// Con zona fija: Vercel corre en UTC y el telefono en hora de Puebla. Sin ella,
// todo lo creado despues de las 18:00 salia con un dia en el HTML y otro al
// hidratar, y React volvia a pintar la pagina (VICINO-WEB-1).
const dateFormatter = new Intl.DateTimeFormat("es-MX", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "America/Mexico_City",
});

/** El dia de Puebla de un instante. Un dia sin hora (medianoche UTC) saldria uno antes. */
export function formatDate(date: string | Date): string {
  return dateFormatter.format(new Date(date));
}

const relativeFormatter = new Intl.RelativeTimeFormat("es-MX", {
  numeric: "auto",
});

/**
 * «hace 5 minutos», con el reloj de quien lo pinta: si el minuto cambia entre
 * medias, el servidor y el telefono escriben textos distintos. En pantalla va
 * directo en un elemento con suppressHydrationWarning; sin eso, React repinta
 * la pagina entera. Lo vigila apps/web/lib/textos-del-reloj.test.ts.
 * Es para lo que ya paso: si el reloj del servidor va adelantado, dice «ahora».
 */
export function formatRelativeTime(date: string | Date): string {
  const now = new Date();
  const target = new Date(date);
  const diffMs = target.getTime() - now.getTime();
  const diffSeconds = Math.round(diffMs / 1000);
  const diffMinutes = Math.round(diffSeconds / 60);
  const diffHours = Math.round(diffMinutes / 60);
  const diffDays = Math.round(diffHours / 24);

  if (diffMinutes > -1) return "ahora";
  if (Math.abs(diffMinutes) < 60) return relativeFormatter.format(diffMinutes, "minute");
  if (Math.abs(diffHours) < 24) return relativeFormatter.format(diffHours, "hour");
  if (Math.abs(diffDays) < 30) return relativeFormatter.format(diffDays, "day");
  return formatDate(date);
}

const REPAIR_PATTERNS: Array<[RegExp, string]> = [
  [/Rodr[\uFFFD]guez/gi, "Rodríguez"],
  [/Mart[\uFFFD]nez/gi, "Martínez"],
  [/Garc[\uFFFD]a/gi, "García"],
  [/Hern[\uFFFD]ndez/gi, "Hernández"],
  [/Gonz[\uFFFD]lez/gi, "González"],
  [/P[\uFFFD]rez/gi, "Pérez"],
  [/S[\uFFFD]nchez/gi, "Sánchez"],
  [/L[\uFFFD]pez/gi, "López"],
  [/D[\uFFFD]az/gi, "Díaz"],
  [/Ram[\uFFFD]rez/gi, "Ramírez"],
  [/Guti[\uFFFD]rrez/gi, "Gutiérrez"],
  [/V[\uFFFD]zquez/gi, "Vázquez"],
  [/Jim[\uFFFD]nez/gi, "Jiménez"],
  [/Mu[\uFFFD]oz/gi, "Muñoz"],
  [/Pe[\uFFFD]a/gi, "Peña"],
  [/M[\uFFFD]xico/gi, "México"],
  [/Jes[\uFFFD]s/gi, "Jesús"],
  [/Jos[\uFFFD]/gi, "José"],
  [/Mar[\uFFFD]a/gi, "María"],
  [/Sebasti[\uFFFD]n/gi, "Sebastián"],
  [/Adri[\uFFFD]n/gi, "Adrián"],
  [/Juli[\uFFFD]n/gi, "Julián"],
  [/Mart[\uFFFD]n/gi, "Martín"],
  [/Ángel/gi, "Ángel"],
  [/[\uFFFD]ngel/gi, "Ángel"],
];

/**
 * Sanitiza y repara nombres de usuario que puedan contener caracteres corruptos
 * o el caracter de reemplazo Unicode (\uFFFD / ) debido a codificaciones de BD antiguas.
 */
export function cleanDisplayName(name: string | null | undefined): string {
  if (!name || typeof name !== "string") return "Usuario";

  // NFC ANTES de comparar. Una "í" puede llegar de dos formas distintas: un
  // solo punto de codigo (U+00ED) o una "i" seguida de una tilde combinante
  // (U+0069 U+0301). Se ven iguales en pantalla, pero NO son la misma cadena:
  // sin normalizar, dos nombres identicos a la vista dejan de coincidir en una
  // busqueda o en un indice unico, y los patrones de reparacion de abajo solo
  // casarian con una de las dos formas.
  let cleaned = name.normalize("NFC").trim();
  if (!cleaned) return "Usuario";

  // Reparar patrones comunes con \uFFFD
  for (const [pattern, replacement] of REPAIR_PATTERNS) {
    cleaned = cleaned.replace(pattern, (match) => {
      const first = match.charAt(0);
      if (first && first === first.toUpperCase()) {
        return replacement.charAt(0).toUpperCase() + replacement.slice(1);
      }
      return replacement.toLowerCase();
    });
  }

  // Eliminar cualquier caracter de reemplazo Unicode (\uFFFD) remanente
  cleaned = cleaned.replace(/\uFFFD+/g, "").trim();

  // Limpiar espacios dobles producidos por la remoción
  cleaned = cleaned.replace(/\s{2,}/g, " ");

  return cleaned || "Usuario";
}
