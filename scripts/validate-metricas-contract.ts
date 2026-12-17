import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { behaviorReportSchema } from "../packages/shared/src/validators/behavior-metrics";

const file = process.argv[2];
assert.ok(file, "Indica el JSON sintético emitido por test-metricas-sql.mjs --contract-output");
const payload: unknown = JSON.parse(readFileSync(file, "utf8"));
assert.ok(payload && typeof payload === "object" && "seller" in payload && "admin" in payload, "Faltan proyecciones seller/admin");
const adminFields = ["activos_por_accion", "visitas_autenticadas", "vendedores_con_rol", "retencion_d7", "origen_registros"] as const;

for (const [scope, response] of [["seller", payload.seller], ["admin", payload.admin]] as const) {
  const parsed = behaviorReportSchema.safeParse(response);
  assert.ok(parsed.success, `${scope}: contrato inválido: ${parsed.success ? "" : JSON.stringify(parsed.error.issues.map(issue => ({ path: issue.path, code: issue.code, message: issue.message })))}`);
  assert.equal(parsed.data.version, 1);
  assert.equal(parsed.data.periodo.zona, "America/Mexico_City");
  assert.deepEqual(parsed.data, response, `${scope}: el cliente debe aceptar la proyección sin modificarla`);
  for (const field of adminFields) {
    assert.equal(Object.hasOwn(parsed.data, field), scope === "admin", `${scope}: campo administrativo ${field}`);
  }
  console.log(`${scope}: contrato SQL/cliente v1 válido (${parsed.data.estado})`);
}
