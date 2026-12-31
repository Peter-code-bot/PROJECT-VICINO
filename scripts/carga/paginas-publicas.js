/**
 * Prueba de carga de cuatro direcciones, sin sesion: portada, buscar, comunidades y ficha.
 * Como se corre y como se lee: scripts/carga/LEEME.md. Nunca contra produccion (destino.mjs).
 *
 *   k6 run -e BASE=http://localhost:3100 scripts/carga/paginas-publicas.js
 */
import { check } from "k6";
import http from "k6/http";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import { comprobarProyecto, mismaCasa, origenPermitido } from "./destino.mjs";

const origen = origenPermitido(__ENV.BASE);
const FICHA = __ENV.FICHA || "/comida/prueba-de-carga";
if (!/^\/[a-z0-9-]+\/[a-z0-9-]+$/.test(FICHA)) throw new Error("FICHA es la ruta de una publicacion: /categoria/slug");

/** Puebla centro: con ubicacion, la portada trae publicaciones de verdad. */
const COOKIE = "vicino_location=19.0414,-98.2063; vicino_radius=25000";
/** El tope del sitio es de 300 por minuto y por conexion para portada, buscar y comunidades juntas. */
const frenadas = new Counter("frenadas_por_el_tope");

/** Visitas por minuto en lo mas alto. Suman menos que el tope: se mide el sitio, no el freno. */
const EN_LO_ALTO = { portada: 60, buscar: 60, comunidades: 45, ficha: 60 };

const subida = (visitas) => ({
  executor: "ramping-arrival-rate",
  timeUnit: "1m",
  startRate: 6,
  preAllocatedVUs: 5,
  maxVUs: 20,
  stages: [
    { target: Math.round(visitas / 3), duration: "1m" },
    { target: visitas, duration: "1m" },
    { target: visitas, duration: "2m" },
    { target: 0, duration: "30s" },
  ],
});

export const options = {
  maxRedirects: 0,
  scenarios: Object.fromEntries(
    Object.entries(EN_LO_ALTO).map(([pagina, visitas]) => [pagina, { ...subida(visitas), exec: pagina }]),
  ),
  thresholds: {
    // Si el sitio empieza a fallar, se para solo.
    checks: [{ threshold: "rate>0.95", abortOnFail: true, delayAbortEval: "20s" }],
    frenadas_por_el_tope: ["count==0"],
    dropped_iterations: ["count==0"],
    "http_req_duration{pagina:portada}": ["p(95)<2500"],
    "http_req_duration{pagina:buscar}": ["p(95)<2500"],
    "http_req_duration{pagina:comunidades}": ["p(95)<2500"],
    "http_req_duration{pagina:ficha}": ["p(95)<2500"],
  },
};

const pedir = (url, pagina) =>
  http.get(url, {
    headers: { Cookie: COOKIE, "User-Agent": "vicino-carga-k6" },
    redirects: 0,
    tags: { pagina, name: pagina },
    timeout: "20s",
  });

/** Una sola peticion antes de empezar: si ese sitio usa la base de produccion, no hay prueba. */
export function setup() {
  try {
    const portada = pedir(`${origen}/`, "antes");
    if (portada.status !== 200) throw new Error(`La portada contesto ${portada.status}. No se corre.`);
    console.log(`Contra ${origen}, con la base ${comprobarProyecto(portada.body)}`);
  } catch (error) {
    exec.test.abort(error.message);
  }
}

/** Abre una pagina como un visitante: sigue una redireccion, sin salir del sitio, y comprueba que llego algo. */
function visitar(ruta, pagina, llegaA) {
  let respuesta = pedir(origen + ruta, pagina);
  let destino = ruta;
  if (respuesta.status >= 300 && respuesta.status < 400) {
    const siguiente = mismaCasa(origen, respuesta.headers.Location);
    destino = siguiente ? siguiente.slice(origen.length) : "";
    if (siguiente) respuesta = pedir(siguiente, pagina);
  }
  if (respuesta.status === 429) frenadas.add(1);
  check(respuesta, {
    [`${pagina}: abre donde debe`]: (r) => r.status === 200 && destino.startsWith(llegaA) && String(r.body).includes("</html>"),
  });
}

export function portada() {
  visitar("/", "portada", "/");
}
// Sin sesion, buscar y la ficha mandan a entrar: se mide esa vuelta, no los resultados.
export function buscar() {
  visitar("/buscar?q=pan", "buscar", "/login?next=");
}
export function comunidades() {
  visitar("/comunidades", "comunidades", "/?feed=comunidades");
}
export function ficha() {
  visitar(FICHA, "ficha", "/login?next=");
}
