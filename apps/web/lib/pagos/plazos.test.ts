/** Lo que se le dice a la gente de cada plazo y cada tope es lo que aplica la base, en la ultima version de cada funcion. */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mensajePagos } from "./errores";
import { formatearCentavos } from "./montos";
import { PERECEDEROS, PLAZOS_DE_PAGO as PLAZOS, TOPES_DE_PAGO as TOPES } from "./plazos";

const MIGRACIONES = path.resolve(__dirname, "../../../../supabase/migrations");
const SQL = readdirSync(MIGRACIONES).filter((f) => f.endsWith(".sql")).sort().map((f) => readFileSync(path.join(MIGRACIONES, f), "utf8"));

/** El cuerpo de la funcion en la ultima migracion que la escribe, sin comentarios y en un renglon. */
function cuerpoDe(funcion: string): string {
  const inicio = new RegExp(`^CREATE (?:OR REPLACE )?FUNCTION public\\.${funcion}\\(`, "gm");
  const ultima = SQL.flatMap((sql) => [...sql.matchAll(inicio)].map((m) => sql.slice(m.index))).at(-1) ?? "";
  const cuerpo = /\bAS (\$\w*\$)([\s\S]*?)\1/.exec(ultima)?.[2];
  assert.ok(cuerpo, `no encontro ${funcion}`);
  return cuerpo.replace(/--.*$/gm, "").replace(/\s+/g, " ");
}

function valores(funcion: string, forma: string): string[] {
  const hallado = new RegExp(forma).exec(cuerpoDe(funcion));
  assert.ok(hallado, `${funcion} ya no trae ${forma}`);
  return hallado.slice(1);
}

const UNIDADES: Readonly<Record<string, string>> = { minutes: "minutos", hours: "horas", days: "días" };
const plazos = (funcion: string, forma: string) =>
  valores(funcion, forma.replaceAll("PLAZO", "interval '([^']+)'")).map((plazo) => plazo.replace(/[a-z]+$/, (unidad) => UNIDADES[unidad] ?? unidad));
const pesos = (centavos: string | undefined) => formatearCentavos(Number(centavos)).replace(/\.00$/, "");

test("cada plazo es el de la base", () => {
  const segunClase = "now\\(\\) \\+ CASE \\S+ WHEN 'comida' THEN PLAZO ELSE PLAZO END";
  assert.deepEqual(plazos("crear_orden_protegida", segunClase), [PLAZOS.apartarPerecedero, PLAZOS.apartar]);
  assert.deepEqual(plazos("pagos_cambiar_estado", `reclamo_hasta IS NULL THEN ${segunClase}`), [PLAZOS.reclamarPerecedero, PLAZOS.reclamar]);
  assert.deepEqual(plazos("abrir_reclamo_orden", segunClase), [PLAZOS.reclamarPerecedero, PLAZOS.reclamar], "lo que tiene quien vende para contestar");
  assert.deepEqual(plazos("revelar_codigo_entrega", "v_texto\\), now\\(\\) \\+ PLAZO"), [PLAZOS.codigo]);
  assert.deepEqual(plazos("pagos_autorizar", "entregar_antes_de = now\\(\\) \\+ PLAZO"), [PLAZOS.entrega]);
  assert.deepEqual(plazos("pagos_bloquea_baja", "> now\\(\\) - PLAZO"), [PLAZOS.borrarMiCuenta]);
});

test("cada tope es el de la base", () => {
  assert.deepEqual(valores("pagos_motivo_no_elegible", "v_monto < (\\d+) OR v_monto > (\\d+) THEN RETURN 'monto_fuera_de_rango'").map(pesos), [TOPES.minimo, TOPES.maximo]);
  const [ventas, primeras] = valores("crear_orden_protegida", "ventas_protegidas_ok < (\\d+) AND v_monto > (\\d+) THEN");
  assert.deepEqual([Number(ventas), pesos(primeras)], [TOPES.primerasVentas, TOPES.maximoPrimerasVentas]);
  const [dias, semana] = valores("crear_orden_protegida", "interval '(\\d+ days)'; IF v_suma \\+ v_monto > (\\d+) THEN RAISE [^;]*'tope_semanal_vendedor'");
  assert.deepEqual([dias, pesos(semana)], ["7 days", TOPES.semanaDelVendedor]);
  assert.deepEqual(valores("revelar_codigo_entrega", "::text, (\\d+), '0'\\)").map(Number), [TOPES.digitosDelCodigo]);
  assert.deepEqual(valores("abrir_reclamo_orden", "cardinality\\(v_evidencia\\) > (\\d+)").map(Number), [TOPES.fotosDelReclamo]);
});

test("los plazos cortos son de comida, despensa y flores: si entra otra categoria, hay que nombrarla", () => {
  const cortas = SQL.flatMap((sql) => [...sql.matchAll(/^INSERT INTO public\.pagos_categorias \([^)]*\) VALUES([^;]*);/gm)])
    .flatMap(([, filas = ""]) => [...filas.matchAll(/\('([^']+)',\s*true,\s*'comida'\)/g)].map(([, categoria]) => categoria));
  assert.deepEqual(cortas.sort(), ["abarrotes", "alimentos-mayoreo", "comida", "flores", "postres"]);
  assert.equal(PERECEDEROS, "comida, despensa o flores");
});

test("los mensajes de error dicen los mismos numeros", () => {
  assert.ok(mensajePagos("monto_fuera_de_rango").includes(`de ${TOPES.minimo} a ${TOPES.maximo}`));
  assert.ok(mensajePagos("tope_primeras_ventas").includes(`primeras ${TOPES.primerasVentas} ventas este vendedor acepta hasta ${TOPES.maximoPrimerasVentas}`));
  assert.ok(mensajePagos("cuenta_con_ordenes").includes(PLAZOS.borrarMiCuenta));
  assert.ok(mensajePagos("codigo_invalido").includes(`${TOPES.digitosDelCodigo} dígitos`));
  assert.ok(mensajePagos("evidencia_invalida").includes(`máximo ${TOPES.fotosDelReclamo}`));
});
