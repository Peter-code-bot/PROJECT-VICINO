// Solo para pruebas con node --test (components/vidrio/vidrio.test.tsx).
//
// La barra inferior y el header importan, de lejos, acciones de servidor que
// cargan "server-only". Dentro de Next ese paquete lo resuelve el bundler;
// fuera de Next no existe y la prueba reventaria al importar. Aqui se resuelve
// a un modulo vacio, para import y para require (node 22.15+).
import { registerHooks } from "node:module";

const VACIO = new URL("./vacio.cjs", import.meta.url).href;

registerHooks({
  resolve(especificador, contexto, siguiente) {
    if (especificador === "server-only") return { url: VACIO, format: "commonjs", shortCircuit: true };
    return siguiente(especificador, contexto);
  },
});
