/**
 * Guardas de la parte nativa (Android y iPhone).
 *
 * Ningun workflow compila las apps, asi que un ajuste nativo que se pierde no
 * rompe nada aqui: se descubre en la siguiente version de la tienda. Paso con
 * PrivacyInfo.xcprivacy, que estuvo en el repo desde junio de 2026 sin que el
 * proyecto de Xcode lo mencionara, o sea fuera de la app.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import config from "./capacitor.config";

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ruta = (relativa: string): string => path.join(WEB, relativa);
const leer = (relativa: string): string => readFileSync(ruta(relativa), "utf8");

test("iPhone: PrivacyInfo.xcprivacy va dentro de la app (fase Resources)", () => {
  assert.ok(existsSync(ruta("ios/App/App/PrivacyInfo.xcprivacy")), "falta el archivo");
  const proyecto = leer("ios/App/App.xcodeproj/project.pbxproj");

  const archivo = proyecto.match(/^\s*([0-9A-F]{24}) .*isa = PBXFileReference;.*path = PrivacyInfo\.xcprivacy;/m)?.[1];
  assert.ok(archivo, "el proyecto de Xcode no declara el archivo");

  const enBuild = proyecto.match(new RegExp(`^\\s*([0-9A-F]{24}) .*isa = PBXBuildFile; fileRef = ${archivo} `, "m"))?.[1];
  assert.ok(enBuild, "el archivo no participa en el build");

  const recursos = proyecto.match(/isa = PBXResourcesBuildPhase;[\s\S]*?files = \(([\s\S]*?)\);/)?.[1] ?? "";
  assert.ok(recursos.includes(enBuild), "no esta en Copy Bundle Resources");

  const grupoApp = proyecto.match(/isa = PBXGroup;\s*children = \(([^)]*)\);\s*path = App;/)?.[1] ?? "";
  assert.ok(grupoApp.includes(archivo), "no aparece en la carpeta App de Xcode");
});

test("solo VICINO y Supabase se abren dentro de la app", () => {
  // Lo que esta en allowNavigation carga ENCIMA de VICINO, sin boton de volver.
  // El acceso con Google y con Apple no lo necesita: abre una pestana del
  // sistema (lib/auth/native-oauth.ts) y vuelve por vicino://auth/callback.
  assert.deepEqual(config.server?.allowNavigation, [
    "vicinomarket.com",
    "www.vicinomarket.com",
    // La ficha de Google Play (Data Safety) todavia enlaza este host.
    "startup-marketplace-web.vercel.app",
    "*.supabase.co",
  ]);
});

/** Ejecuta el script de dist/offline.html con un DOM minimo y el puente que se le pase. */
function abrirPaginaSinRed(capacitor: unknown): { navegaA: string[]; pulsar: () => void } {
  const script = leer("dist/offline.html").match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "la pagina no trae su script");
  const alPulsar: Array<() => void> = [];
  const navegaA: string[] = [];
  const boton = { disabled: false, addEventListener: (_: string, fn: () => void) => alPulsar.push(fn) };
  const mensaje = { textContent: "No pudimos abrir VICINO." };
  const window = {
    Capacitor: capacitor,
    addEventListener: () => {},
    location: { replace: (url: string) => navegaA.push(url) },
  };
  vm.runInNewContext(script, {
    window,
    document: { getElementById: (id: string) => (id === "reintentar" ? boton : mensaje) },
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  return { navegaA, pulsar: () => alPulsar.forEach((fn) => fn()) };
}

test("iPhone: la pagina local sin red quita la pantalla de inicio en cuanto carga", () => {
  const llamadas: unknown[][] = [];
  abrirPaginaSinRed({
    nativePromise: (...args: unknown[]) => {
      llamadas.push(args);
      return Promise.resolve();
    },
  });
  assert.deepEqual(
    llamadas.map((args) => args.slice(0, 2)),
    [["SplashScreen", "hide"]],
  );
});

test("la pagina local sin red funciona aunque no haya puente o el puente falle", () => {
  // En Android esta pagina no tiene plugins (la pantalla de inicio la quita
  // SplashSinRed.java). Que el puente falte o lance no puede dejar muerto el boton.
  const puentes: unknown[] = [
    undefined,
    {},
    {
      nativePromise: () => {
        throw new Error("sin plugin");
      },
    },
    { nativePromise: () => Promise.reject(new Error("rechazado")) },
  ];
  for (const puente of puentes) {
    const pagina = abrirPaginaSinRed(puente);
    pagina.pulsar();
    assert.deepEqual(pagina.navegaA, ["https://vicinomarket.com/"]);
  }
});

test("Android: MainActivity quita la pantalla de inicio cuando carga la pagina sin red", () => {
  // Solo mira que este conectado: el repo no tiene pruebas de Java, asi que lo que
  // hace SplashSinRed.java se prueba en un telefono (docs/PUBLICAR-APPS-2026-12-21.md).
  const actividad = leer("android/app/src/main/java/com/vicino/mx/MainActivity.java");
  assert.match(actividad, /^\s*bridge\.addWebViewListener\(new SplashSinRed\(bridge\)\);$/m);
});

test("Android: la version de tienda sale con el codigo reducido", () => {
  // Google Play lo pide desde el 15-feb-2027 a las apps con mas de 10 MB de
  // codigo compilado (VICINO: 15.5 MB en el AAB 9): al menos 25 % de ofuscacion,
  // de optimizacion y de reduccion.
  // https://support.google.com/googleplay/android-developer/answer/18852573
  const release = leer("android/app/build.gradle").match(/buildTypes \{\s*release \{([\s\S]*?)\n {8}\}/)?.[1] ?? "";
  assert.match(release, /^\s*minifyEnabled true$/m);
  assert.match(release, /^\s*shrinkResources true$/m);
  assert.match(release, /getDefaultProguardFile\('proguard-android-optimize\.txt'\)/);
  assert.doesNotMatch(leer("android/gradle.properties"), /^\s*android\.enableR8\.fullMode\s*=\s*false/m);
});

test("Android: las reglas conservan las anotaciones de Capacitor sin apagar la reduccion", () => {
  const reglas = leer("android/app/proguard-rules.pro")
    .split(/\r?\n/)
    .filter((linea) => !linea.trim().startsWith("#"))
    .join("\n");
  // Sin estas, R8 da por nula la anotacion de cada plugin y la app se cierra al
  // pedir el primer permiso. Solo se ve en la version de tienda.
  assert.match(reglas, /-keep @interface com\.getcapacitor\.annotation\.\*\* \{ \*; \}/);
  assert.match(reglas, /-keep @interface com\.getcapacitor\.PluginMethod \{ \*; \}/);
  // Cualquiera de estas baja los porcentajes de toda la app.
  assert.doesNotMatch(reglas, /-dont(obfuscate|optimize|shrink)\b/);
  assert.doesNotMatch(reglas, /-keep\s+(?:public\s+)?class\s+(?:\*\*|com\.getcapacitor\.\*\*|androidx\.\*\*|com\.google\.\*\*)/);
});
