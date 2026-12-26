/** tsx medir.ts titulos|dificiles|palabras|busquedas|tiempos. Sale con 1 para que el corredor enseñe la salida. */
import { performance } from "node:perf_hooks";
import { BUSQUEDAS, DE_RELLENO, DIFICILES, MUESTRA, type Caso } from "./titulos";

async function main() {
  const antesDeCargar = performance.now();
  const nueva = await import("../../../packages/shared/src/constants/categories");
  const cargarNueva = performance.now() - antesDeCargar;
  const base = await import("./base/constants/categories");
  const { CATEGORIES, ordenarCategoriasPorTitulo, buscarCategorias } = nueva;
  type Cat = (typeof CATEGORIES)[number];
  const visibles = CATEGORIES.filter((c) => !c.hidden_in_form);

  /** Lo que se ve en el desplegable: primero el grupo del tipo elegido y luego «Otros». */
  const enPantalla = (lista: readonly Cat[], tipo: string) => {
    const caben = lista.filter((c) => [tipo, "otro"].includes(c.type) && (tipo === "producto" || c.slug !== "otros"));
    return [...caben.filter((c) => c.type === tipo), ...caben.filter((c) => c.type === "otro")].map((c) => c.slug as string);
  };
  const lugar = (lista: string[], valen: string[]) => Math.min(...valen.map((v) => lista.indexOf(v)).filter((i) => i >= 0)) + 1;

  function tabla(casos: Caso[]) {
    let primero = 0, tres = 0, primeroAntes = 0, tresAntes = 0, peor = 0;
    for (const [titulo, tipo, valen] of casos) {
      const ahora = enPantalla(ordenarCategoriasPorTitulo(titulo), tipo);
      const antes = enPantalla(visibles, tipo);
      const n = lugar(ahora, valen), a = lugar(antes, valen);
      primero += Number(n === 1); tres += Number(n <= 3); primeroAntes += Number(a === 1); tresAntes += Number(a <= 3); peor += Number(n > a);
      const igual = ahora.join() === antes.join();
      console.log(`${n === 1 ? "bien " : "MAL  "}| ${titulo} | ${tipo} | correcta ${valen.join("/")} en ${n} (antes ${a}) | ${igual ? "orden de siempre" : ahora.slice(0, 3).join(" > ")}`);
    }
    console.log(`TOTAL ${casos.length}: primera ${primero} (antes ${primeroAntes}) · entre las 3 primeras ${tres} (antes ${tresAntes}) · queda más abajo que antes ${peor}`);
  }

  const que = process.argv[2];
  if (que === "titulos") tabla(MUESTRA);
  if (que === "dificiles") tabla(DIFICILES);
  if (que === "palabras") {
    const arrastran: string[] = [];
    for (const palabra of new Set(DE_RELLENO)) {
      for (const tipo of ["producto", "servicio"]) {
        const ahora = enPantalla(ordenarCategoriasPorTitulo(palabra), tipo);
        if (ahora.join() !== enPantalla(visibles, tipo).join()) arrastran.push(`${palabra} (${tipo}) -> ${ahora.slice(0, 2).join(" > ")}`);
      }
    }
    console.log(arrastran.join("\n"));
  }
  if (que === "busquedas") {
    let cambian = 0;
    for (const texto of new Set(BUSQUEDAS)) {
      const a = base.buscarCategorias(texto).map((c) => c.slug as string), n = buscarCategorias(texto).map((c) => c.slug as string);
      if (a.join() === n.join()) continue;
      cambian += 1;
      const sola = (l: string[]) => (l.length === 1 ? ` [se marca sola: ${l[0]}]` : "");
      console.log(`${texto} | antes ${a.length}: ${a.slice(0, 3).join(", ") || "nada"}${sola(a)} | ahora ${n.length}: ${n.slice(0, 3).join(", ") || "nada"}${sola(n)}`);
    }
    console.log(`TOTAL ${new Set(BUSQUEDAS).size} búsquedas, cambian ${cambian}`);
  }
  if (que === "tiempos") {
    const largos: Record<string, string> = {
      "corto conocido": "iPhone 13 Pro Max",
      "medio": "Comedor de madera 6 sillas color café",
      "largo sin pista": "Hermosa carcacha equipada, impecable, papeles vigentes, factura endosada, tenencia pagada, placas Puebla, verificada",
      "largo con erratas": "Refrijeradror samsumg duplez despachadror sinoxidable inberter funsiona perfeptamente aprobeche ultimoz dias remate",
    };
    for (const [nombre, titulo] of Object.entries(largos)) {
      const recortado = titulo.slice(0, 120);
      for (let i = 0; i < 200; i++) ordenarCategoriasPorTitulo(recortado);
      const t = performance.now();
      for (let i = 0; i < 200; i++) ordenarCategoriasPorTitulo(recortado);
      const caliente = (performance.now() - t) / 200;
      console.log(`${nombre} (${recortado.length} letras): ${caliente.toFixed(3)} ms por pintada en Node, ya caliente`);
    }
    console.log(`cargar la tabla nueva: ${cargarNueva.toFixed(1)} ms (incluye tsx)`);
  }
}
main().then(() => process.exit(1), (e) => { console.error(e); process.exit(2); });
