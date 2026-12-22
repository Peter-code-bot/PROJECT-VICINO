/** Fecha y hora con las que termina una frase. «p.m.» ya trae su punto: no se le pone otro. */
export function fechaAlFinal(valor: string): string {
  const texto = new Date(valor).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" });
  return texto.endsWith(".") ? texto : `${texto}.`;
}
