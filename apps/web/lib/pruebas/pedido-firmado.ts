/** El `signed_request` con el que Meta avisa que alguien quitó el permiso o pide que se borre lo suyo, firmado al correr la prueba. */
import { createHmac } from "node:crypto";

function enBase64Url(bytes: Buffer, relleno: boolean): string {
  const texto = bytes.toString("base64url");
  return relleno ? texto.padEnd(Math.ceil(texto.length / 4) * 4, "=") : texto;
}

/** `datos` se manda en JSON, salvo que ya sea texto. `relleno`: con los «=» del final, que la documentación no dice si vienen. */
export function pedidoFirmado(datos: unknown, secreto: string, { relleno = false }: { relleno?: boolean } = {}): string {
  const texto = enBase64Url(Buffer.from(typeof datos === "string" ? datos : JSON.stringify(datos)), relleno);
  return `${enBase64Url(createHmac("sha256", secreto).update(texto).digest(), relleno)}.${texto}`;
}
