import { createRequire } from "node:module";
import path from "node:path";
const req = createRequire(path.resolve("apps/web/package.json"));
const { chromium } = req("@playwright/test");
const nav = await chromium.launch({ channel: "chrome", headless: true });
for (const ruta of ["/login", "/"]) {
  const contexto = await nav.newContext({ bypassCSP: true, viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const envios = [];
  await contexto.route("https://sintetico.invalid/**", async (r) => {
    const cuerpo = r.request().postDataBuffer() ?? Buffer.alloc(0);
    const lineas = cuerpo.toString("utf8").split("\n");
    for (let i = 1; i + 1 < lineas.length + 1; i += 2) {
      let cab; try { cab = JSON.parse(lineas[i]); } catch { continue; }
      let item = {}; try { item = JSON.parse(lineas[i + 1]); } catch { /* binario */ }
      const ops = {};
      for (const s of item.spans ?? []) ops[s.op ?? "sin"] = (ops[s.op ?? "sin"] ?? 0) + 1;
      envios.push({ tipo: cab.type, bytes: Buffer.byteLength(lineas[i + 1] ?? ""), nombre: item.transaction, op: item.contexts?.trace?.op, spans: item.spans?.length, ops, medidas: Object.keys(item.measurements ?? {}) });
    }
    await r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, body: "{}" });
  });
  const page = await contexto.newPage();
  await page.goto("http://localhost:4555" + ruta);
  await page.waitForTimeout(9000);
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(500);
  console.log(`-- ${ruta}: ${envios.length} envios, ${envios.reduce((s, e) => s + e.bytes, 0)} bytes`);
  for (const e of envios) console.log("   " + JSON.stringify(e));
  await contexto.close();
}
await nav.close();
process.exit(0);
