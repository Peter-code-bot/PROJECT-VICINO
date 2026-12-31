/**
 * Se carga con la app (NODE_OPTIONS=--import). La base desechable no sirve funciones: mientras exista el archivo
 * FUNCION_DE_BAJA, lo que la app manda a delete-account llega a la funcion de verdad, encendida con Deno en esta
 * maquina por cuenta.mjs. Sin el archivo no cambia nada: los pasos que prueban la falla siguen viendo la falla.
 */
import { existsSync } from "node:fs";

const RUTA = "http://127.0.0.1:54321/functions/v1/delete-account";
const deAntes = globalThis.fetch;
globalThis.fetch = (entrada, opciones) =>
  String(entrada?.url ?? entrada) === RUTA && existsSync(process.env.FUNCION_DE_BAJA ?? "")
    ? deAntes("http://127.0.0.1:8000/", opciones)
    : deAntes(entrada, opciones);
