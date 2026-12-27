import { unificarSaltosDeLinea } from "@vicino/shared";
import { z } from "zod";
import { esHintPagos, type HintPagos } from "./errores";
import { pesosACentavos } from "./montos";

/**
 * Validacion de los formularios de /admin/pagos (T-24). El mensaje de cada
 * error es un hint del contrato: la accion lo pasa por `mensajePagos` y la
 * base, que vuelve a validar todo, contesta con los mismos hints.
 */

const id = z.string({ error: "solicitud_invalida" }).uuid({ error: "solicitud_invalida" });

/** p_nota de los RPC de admin: 10 a 1000 caracteres (PT422 nota_requerida). */
const nota = z
  .string({ error: "nota_requerida" })
  .overwrite(unificarSaltosDeLinea)
  .trim()
  .min(10, { error: "nota_requerida" })
  .max(1000, { error: "nota_requerida" });

export const RESULTADOS_RECLAMO = ["anular", "capturar", "reembolso_total", "reembolso_parcial", "sin_efecto"] as const;
export type ResultadoReclamo = (typeof RESULTADOS_RECLAMO)[number];

export const ACCIONES_CAPTURA_FALLIDA = ["reintentar", "cancelar"] as const;

export const habilitarVendedorSchema = z.object({
  userId: id,
  habilitar: z.enum(["true", "false"], { error: "solicitud_invalida" }).transform((valor) => valor === "true"),
  nota,
});

export const desvincularCuentaSchema = z.object({ userId: id, nota });

export const reactivarCuentaSchema = z.object({ userId: id, nota });

/** Pausar los cobros de todos, y volver a permitirlos: no elige a nadie. */
export const pausaGeneralSchema = z.object({ nota });

export const resolverReclamoSchema = z
  .object({
    reclamoId: id,
    resultado: z.enum(RESULTADOS_RECLAMO, { error: "accion_invalida" }),
    nota,
    monto: z.string().optional(),
  })
  .transform((datos, ctx) => {
    const monto = datos.monto?.trim() ?? "";
    let montoCentavos: number | null = null;
    if (datos.resultado === "reembolso_parcial") {
      const centavos = pesosACentavos(monto);
      if (centavos === null || centavos <= 0) {
        ctx.addIssue({ code: "custom", message: "monto_invalido", path: ["monto"] });
        return z.NEVER;
      }
      montoCentavos = centavos;
    } else if (monto !== "") {
      // Un monto con otro resultado no se ignora: es una senal de que quien
      // resuelve creyo estar reembolsando una parte.
      ctx.addIssue({ code: "custom", message: "monto_invalido", path: ["monto"] });
      return z.NEVER;
    }
    return { reclamoId: datos.reclamoId, resultado: datos.resultado, nota: datos.nota, montoCentavos };
  });

/** Disputa sin reclamo (pagos_resolver_disputa): mismos resultados que un reclamo. */
export const resolverDisputaSchema = z
  .object({
    ordenId: id,
    resultado: z.enum(RESULTADOS_RECLAMO, { error: "accion_invalida" }),
    nota,
    monto: z.string().optional(),
  })
  .transform((datos, ctx) => {
    const monto = datos.monto?.trim() ?? "";
    let montoCentavos: number | null = null;
    if (datos.resultado === "reembolso_parcial") {
      const centavos = pesosACentavos(monto);
      if (centavos === null || centavos <= 0) {
        ctx.addIssue({ code: "custom", message: "monto_invalido", path: ["monto"] });
        return z.NEVER;
      }
      montoCentavos = centavos;
    } else if (monto !== "") {
      // Un monto con otro resultado no se ignora: es una senal de que quien
      // resuelve creyo estar reembolsando una parte.
      ctx.addIssue({ code: "custom", message: "monto_invalido", path: ["monto"] });
      return z.NEVER;
    }
    return { ordenId: datos.ordenId, resultado: datos.resultado, nota: datos.nota, montoCentavos };
  });

export const resolverCapturaFallidaSchema = z.object({
  ordenId: id,
  accion: z.enum(ACCIONES_CAPTURA_FALLIDA, { error: "accion_invalida" }),
  nota,
});

export const atenderAlertaSchema = z.object({ alertaId: id, nota });

/** Los campos de texto del formulario; un archivo o un campo ausente queda fuera. */
function camposDeTexto(formData: FormData): Record<string, string> {
  const campos: Record<string, string> = {};
  for (const [llave, valor] of formData.entries()) {
    if (typeof valor === "string" && !(llave in campos)) campos[llave] = valor;
  }
  return campos;
}

export function leerFormulario<T>(
  esquema: z.ZodType<T>,
  formData: FormData,
): { ok: true; datos: T } | { ok: false; error: HintPagos } {
  const resultado = esquema.safeParse(camposDeTexto(formData));
  if (resultado.success) return { ok: true, datos: resultado.data };
  const mensaje = resultado.error.issues[0]?.message;
  return { ok: false, error: esHintPagos(mensaje) ? mensaje : "solicitud_invalida" };
}
