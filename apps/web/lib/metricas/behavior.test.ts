import assert from "node:assert/strict";
import test from "node:test";
import { behaviorEventSchema, behaviorReportSchema, metricCellSchema } from "@vicino/shared";
import { syntheticBehaviorReport } from "./fixtures";
import { readBehaviorReport, metricsPeriod, type MetricsReadPort } from "./read-report";
import { createVisibleExposure } from "./visibility";
import { behaviorCaptureEnabled } from "./flags";

test("capture is off unless the public flag explicitly opts in", () => {
  const old = process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED;
  try {
    for (const value of [undefined, "", "false", "1"]) {
      if (value === undefined) delete process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED;
      else process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED = value;
      assert.equal(behaviorCaptureEnabled(), false);
    }
    process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED = "true";
    assert.equal(behaviorCaptureEnabled(), true);
  } finally {
    if (old === undefined) delete process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED;
    else process.env.NEXT_PUBLIC_VICINO_BEHAVIOR_CAPTURE_ENABLED = old;
  }
});

test("contracts discard forged actors, timestamps, unknown events and raw fields", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const valid = { p_evento: "explore_impression", p_publicacion_id: id, p_superficie: "inicio", p_evento_id: id, p_sesion_id: id, p_version: 1 };
  assert.equal(behaviorEventSchema.safeParse(valid).success, true);
  for (const extra of [{ p_actor: id }, { p_instante: "2026-12-02" }, { texto: "no se admite" }]) assert.equal(behaviorEventSchema.safeParse({ ...valid, ...extra }).success, false);
  assert.equal(behaviorEventSchema.safeParse({ ...valid, p_evento: "sale_completed" }).success, false);
});

test("suppressed cells, D7 numerator/complement and acquisition never expose small counts", () => {
  assert.equal(behaviorReportSchema.safeParse(syntheticBehaviorReport()).success, true);
  assert.equal(metricCellSchema.safeParse({ estado: "parcial", valor: 0 }).success, false);
  assert.equal(metricCellSchema.safeParse({ estado: "muestra_insuficiente", numerador: 1, denominador: 10 }).success, false);
  for (const n of [1, 4, 6, 9]) {
    const report = syntheticBehaviorReport();
    report.retencion_d7!.cohortes = [{ dia: "2026-11-16", estado: "completo", numerador: n, denominador: 10, tasa: n / 10 }];
    assert.equal(behaviorReportSchema.safeParse(report).success, false);
  }
  const report = syntheticBehaviorReport();
  report.origen_registros!.canales[1] = { canal: "otro", medio: "qr", estado: "muestra_insuficiente", valor: 2 };
  assert.equal(behaviorReportSchema.safeParse(report).success, false);
});

test("reader does not call RPC before independent auth/role checks or while disabled", async () => {
  const calls: string[] = [];
  const port: MetricsReadPort = { authenticated: async () => true, secondFactor: async () => true, authorized: async role => { calls.push(role); return role === "vendedor"; }, read: async name => { calls.push(name); return { data: syntheticBehaviorReport(), error: null }; } };
  assert.equal((await readBehaviorReport(port, "admin", 7, false)).estado, "desactivado");
  assert.deepEqual(calls, []);
  assert.equal((await readBehaviorReport({ ...port, authenticated: async () => false }, "vendedor", 7, true)).estado, "sin_acceso");
  assert.deepEqual(calls, []);
  assert.equal((await readBehaviorReport(port, "admin", 7, true)).estado, "sin_acceso");
  assert.deepEqual(calls, ["admin"]);
  assert.equal((await readBehaviorReport(port, "vendedor", 30, true)).estado, "disponible");
  assert.deepEqual(calls, ["admin", "vendedor", "obtener_metricas_vendedor"]);
  const aal1 = { ...port, authorized: async () => true, secondFactor: async () => false };
  assert.equal((await readBehaviorReport(aal1, "admin", 7, true)).estado, "requiere_verificacion");
  assert.deepEqual(calls, ["admin", "vendedor", "obtener_metricas_vendedor"]);
});

test("transport, malformed contract and disabled database are distinct from zero", async () => {
  const port: MetricsReadPort = { authenticated: async () => true, authorized: async () => true, secondFactor: async () => true, read: async () => ({ data: null, error: new Error("offline") }) };
  assert.equal((await readBehaviorReport(port, "admin", 7, true)).estado, "error");
  assert.equal((await readBehaviorReport({ ...port, read: async () => ({ data: { visitantes: 0 }, error: null }) }, "admin", 7, true)).estado, "error");
  assert.equal((await readBehaviorReport({ ...port, read: async () => ({ data: { ...syntheticBehaviorReport(), panel_habilitado: false }, error: null }) }, "admin", 7, true)).estado, "desactivado");
  assert.equal(metricsPeriod("all"), 30);
  assert.equal(metricsPeriod("7"), 7);
});

test("exposure requires 50 percent for one uninterrupted second in foreground and emits once", () => {
  let eligible = 0, scheduled: (() => void) | undefined;
  function advance() { const callback = scheduled; scheduled = undefined; if (callback) callback(); }
  const state = createVisibleExposure(() => eligible++, { set: cb => { scheduled = cb; return 1 as unknown as ReturnType<typeof setTimeout>; }, clear: () => { scheduled = undefined; } });
  state.update(0.49, true); assert.equal(scheduled, undefined);
  state.update(0.5, true); assert.ok(scheduled);
  state.update(0.5, false); assert.equal(scheduled, undefined);
  state.update(1, true); assert.ok(scheduled);
  state.update(0.2, true); assert.equal(scheduled, undefined);
  state.update(0.5, true); advance(); assert.equal(eligible, 1);
  state.update(0.1, true); state.update(1, true); assert.equal(scheduled, undefined);
});

test("the second is a real second, and going to the background starts it over", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let eligible = 0;
  const state = createVisibleExposure(() => eligible++);
  state.update(1, true); t.mock.timers.tick(999); assert.equal(eligible, 0);
  state.update(1, false); state.update(1, true); t.mock.timers.tick(999); assert.equal(eligible, 0);
  t.mock.timers.tick(1); assert.equal(eligible, 1);
});
