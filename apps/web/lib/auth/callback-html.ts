const ESCAPES_ATRIBUTO_HTML: Record<string, string> = {
  "&": "&amp;",
  '"': "&quot;",
  "'": "&#39;",
  "<": "&lt;",
  ">": "&gt;",
};

export function escaparAtributoHtml(valor: string): string {
  return valor.replace(/[&"'<>]/g, (ch) => ESCAPES_ATRIBUTO_HTML[ch] ?? ch);
}

/** Serializa una cadena o valor JS para incrustarse dentro de un bloque &lt;script&gt;. */
export function serializarJsonParaScript(valor: unknown): string {
  return JSON.stringify(valor)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Construye URLs seguras (https e intent Android) a partir de la URL de la peticion. */
export function construirUrlsAppCallback(requestUrl: string): {
  reintentoUrl: string;
  intentUrl: string;
} {
  const parsed = new URL(requestUrl);
  const reintentoUrl = parsed.toString();
  const sinEsquema = `${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  const esquema = parsed.protocol === "http:" ? "http" : "https";
  const intentUrl = `intent://${sinEsquema}#Intent;scheme=${esquema};package=com.vicino.mx;end`;
  return { reintentoUrl, intentUrl };
}
