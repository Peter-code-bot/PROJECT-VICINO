/**
 * El navegador de los guiones que arman su propia pagina.
 *
 * Se usa el Chrome de la maquina: es el que trae GitHub, y asi la CI no descarga
 * los de Playwright. WebKit corre solo si se pide, donde este instalado:
 *
 *   TEST_BROWSER=webkit pnpm exec tsx scripts/test-….ts
 */
const conWebkit = () => process.env.TEST_BROWSER === "webkit";

/** @param {import("@playwright/test").BrowserType} tipo */
export const abrir = (tipo) => tipo.launch(tipo.name() === "chromium" ? { channel: "chrome", headless: true } : { headless: true });

/**
 * Los motores que recorre un guion, con su nombre: Chrome y, si se pide, WebKit.
 * @param {{ chromium: import("@playwright/test").BrowserType, webkit: import("@playwright/test").BrowserType }} pw
 * @returns {Array<["chromium" | "webkit", import("@playwright/test").BrowserType]>}
 */
export const motores = ({ chromium, webkit }) => (conWebkit() ? [["chromium", chromium], ["webkit", webkit]] : [["chromium", chromium]]);

/** Uno solo: WebKit si se pide, y si no, Chrome. */
export const motor = ({ chromium, webkit }) => (conWebkit() ? webkit : chromium);
