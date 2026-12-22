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

/** Los datos que declara el manifiesto, con los nombres de Apple sin su prefijo. */
function datosDeclarados(manifiesto: string): Record<string, { ligado: boolean; rastreo: boolean; para: string[] }> {
  const lista = manifiesto.match(/<key>NSPrivacyCollectedDataTypes<\/key>\s*<array>([\s\S]*?)<\/array>\s*<key>NSPrivacyAccessedAPITypes</)?.[1] ?? "";
  const datos = [...lista.matchAll(/<dict>([\s\S]*?)<\/dict>/g)].map(([, dato = ""]) => {
    const valor = (clave: string) => dato.match(new RegExp(`<key>NSPrivacyCollectedDataType${clave}</key>\\s*<(true|false)/>`))?.[1];
    const nombre = dato.match(/<key>NSPrivacyCollectedDataType<\/key>\s*<string>NSPrivacyCollectedDataType(\w+)<\/string>/)?.[1] ?? "sin nombre";
    const para = [...dato.matchAll(/<string>NSPrivacyCollectedDataTypePurpose(\w+)<\/string>/g)].map(([, uso = ""]) => uso);
    // Si falta el renglon, sale lo contrario de lo que se espera y la prueba falla.
    return [nombre, { ligado: valor("Linked") === "true", rastreo: valor("Tracking") !== "false", para }] as const;
  });
  assert.equal(new Set(datos.map(([nombre]) => nombre)).size, datos.length, "hay un dato declarado dos veces");
  return Object.fromEntries(datos);
}

test("iPhone: el manifiesto de privacidad dice lo mismo que la etiqueta de la App Store", () => {
  // Es la etiqueta publicada con la 1.1, leida en la ficha publica el 22-dic-2026, mas lo que alla falta
  // marcar: OtherUserContent, OtherDiagnosticData, OtherDataTypes y el uso Analytics de SearchHistory. Si
  // cambia algo aqui, cambian tambien la etiqueta y el aviso de privacidad
  // (docs/PUBLICAR-APPS-2026-12-21.md). Los nombres son los de Apple:
  // https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacycollecteddatatypes/nsprivacycollecteddatatype
  const para = (...usos: string[]) => ({ ligado: true, rastreo: false, para: ["AppFunctionality", ...usos] });
  const manifiesto = leer("ios/App/App/PrivacyInfo.xcprivacy");
  assert.deepEqual(datosDeclarados(manifiesto), {
    EmailAddress: para(),
    PhoneNumber: para(),
    Name: para(),
    PhysicalAddress: para("ProductPersonalization"),
    OtherUserContactInfo: para(),
    UserID: para("Analytics"),
    DeviceID: para("Analytics"),
    PreciseLocation: para("ProductPersonalization"),
    PhotosorVideos: para(),
    EmailsOrTextMessages: para(),
    CustomerSupport: para(),
    OtherUserContent: para(),
    PurchaseHistory: para("Analytics", "ProductPersonalization"),
    SearchHistory: para("Analytics", "ProductPersonalization"),
    SensitiveInfo: para(),
    ProductInteraction: para("Analytics", "ProductPersonalization"),
    CrashData: para("Analytics"),
    PerformanceData: para("Analytics"),
    OtherDiagnosticData: para("Analytics"),
    OtherDataTypes: para("ProductPersonalization"),
  });
  assert.doesNotMatch(manifiesto, /<!--/, "un dato comentado contaria como declarado");
  assert.match(manifiesto, /<key>NSPrivacyTracking<\/key>\s*<false\/>\s*<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
  // Sin el motivo de una de estas API, Apple rechaza la subida.
  const motivos = manifiesto.matchAll(
    /<string>NSPrivacyAccessedAPICategory(\w+)<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key><array><string>([\w.]+)<\/string><\/array>/g,
  );
  assert.deepEqual(Object.fromEntries([...motivos].map(([, api, motivo]) => [api, motivo])), {
    UserDefaults: "CA92.1",
    FileTimestamp: "C617.1",
    DiskSpace: "E174.1",
    SystemBootTime: "35F9.1",
  });
  assert.equal(leer("../../ios-prep/PrivacyInfo.xcprivacy"), manifiesto, "la copia de ios-prep se quedo atras");
});

test("iPhone: la app registra sus plugins propios con el nombre que usa la pagina", () => {
  // Un plugin sin registrar compila igual, y la pagina toma esa app por una anterior a la 1.2:
  // esperaria un token que ya no llega y nadie recibiria avisos.
  const cromo = leer("ios/App/App/CromoNativo.swift");
  for (const [plugin, quienLoUsa] of [
    ["VicinoVideoPlugin", "lib/media/native-video.ts"],
    ["VicinoAvisosPlugin", "lib/push/token-iphone.ts"],
  ] as const) {
    assert.match(cromo, new RegExp(`^\\s*bridge\\?\\.registerPluginInstance\\(${plugin}\\(\\)\\)$`, "m"));
    const nombre = leer(`ios/App/App/${plugin}.swift`).match(/jsName = "(\w+)"/)?.[1];
    assert.ok(nombre, `${plugin} no dice su nombre`);
    assert.match(leer(quienLoUsa), new RegExp(`["']${nombre}["']`));
  }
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
  // Solo mira que este conectado: ningun workflow corre pruebas de Java, asi que lo que
  // hace SplashSinRed.java se prueba en un telefono (docs/PUBLICAR-APPS-2026-12-21.md).
  const actividad = leer("android/app/src/main/java/com/vicino/mx/MainActivity.java");
  assert.match(actividad, /^\s*bridge\.addWebViewListener\(new SplashSinRed\(bridge\)\);$/m);
});

test("Android: al recrearse, la app olvida el enlace o el aviso que ya abrio", () => {
  // Capacitor entrega getIntent() dentro de super.onCreate, asi que tiene que llegar limpio. Que
  // Android lo repita, y que uno nuevo siga llegando, se prueba en un telefono (la misma guia).
  const actividad = leer("android/app/src/main/java/com/vicino/mx/MainActivity.java").replace(/\r\n/g, "\n");
  const alCrear = /public void onCreate\(Bundle savedInstanceState\) \{\n([\s\S]*?)\n {4}\}\n/.exec(actividad)?.[1] ?? "";
  const [antes = "", despues] = alCrear.split("super.onCreate(savedInstanceState);");
  assert.notEqual(despues, undefined, "onCreate llama a super");
  assert.match(antes, /^ {8}olvidarIntentAtendido\(savedInstanceState\);$/m);
  assert.match(actividad, /^ {8}boolean recreada = savedInstanceState != null;$/m);
  assert.match(actividad, /^ {8}boolean desdeRecientes = \(getIntent\(\)\.getFlags\(\) & Intent\.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY\) != 0;$/m);
  assert.match(actividad, /^ {8}if \(recreada \|\| desdeRecientes\) setIntent\(new Intent\(Intent\.ACTION_MAIN\)\);$/m);
});

test("Android: el plugin de video no lee numeros con getLong", () => {
  // PluginCall.getLong solo devuelve lo que ya es Long, y un numero menor a 2^31 cruza el
  // puente como Integer: con el, la app rechazaba todos los videos. La lectura que lo
  // sustituye la cubre VicinoVideoPluginTest.java.
  assert.doesNotMatch(leer("android/app/src/main/java/com/vicino/mx/VicinoVideoPlugin.java"), /\.getLong\(/);
});

test("iPhone: el plugin de video guarda el archivo con extension", () => {
  // AVFoundation elige como leer un archivo por su extension: con uno llamado «input» no ve
  // ninguna pista y la app rechazaba todos los videos. Guardar y borrar usan el mismo nombre.
  const plugin = leer("ios/App/App/VicinoVideoPlugin.swift");
  assert.match(plugin, /inputName = "input\.mov"/);
  assert.equal(plugin.match(/appendingPathComponent\((Self|VicinoVideoPlugin)\.inputName\)/g)?.length, 2);
  assert.doesNotMatch(plugin, /"input"/);
});

test("iPhone: el video convertido regresa por el puente, no por una direccion", () => {
  // La pagina es https y el iPhone no le deja leer capacitor://. Se probo el 22-dic-2026 en iOS 26.5:
  // con .mp4, por rangos y con otra extension, la lectura muere con «Load failed».
  const plugin = leer("ios/App/App/VicinoVideoPlugin.swift");
  assert.match(plugin, /CAPPluginMethod\(name: "readChunk", returnType: CAPPluginReturnPromise\)/);
  assert.match(plugin, /@objc func readChunk\(_ call: CAPPluginCall\)/);
  assert.match(plugin, /guard session\.ready,/, "solo se lee un video ya revisado");
  assert.match(plugin, /read\(upToCount: self\.chunkMax\)/, "nunca cruza el video entero en un mensaje");
  assert.doesNotMatch(plugin, /"uri":/);
  // Con «uri» la pagina sabe que es Android, que si puede leer el archivo por su direccion.
  assert.match(leer("android/app/src/main/java/com/vicino/mx/VicinoVideoPlugin.java"), /\.put\("uri",/);
});

test("iPhone: el plugin de video lee el tamano del disco, no el que URL guardo", () => {
  // URL se queda con la primera lectura fuera del hilo principal. La primera llega con el
  // archivo recien creado, asi que el plugin leia 0 y rechazaba todo lo que convertia.
  assert.doesNotMatch(leer("ios/App/App/VicinoVideoPlugin.swift"), /SizeKey/);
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

test("TestFlight: solo se lanza a mano y la llave de Apple solo entra al trabajo protegido", () => {
  // El repositorio es publico. Con otro disparador, o con la llave fuera del entorno que pide
  // aprobacion, cualquier rama podria usarla (docs/TESTFLIGHT-DESDE-GITHUB.md).
  const flujo = leer("../../.github/workflows/testflight.yml").replace(/\r\n/g, "\n");
  assert.equal(flujo.match(/^on:\n((?: .*\n)+)/m)?.[1], "  workflow_dispatch:\n");
  const [cabeza = "", trabajos = ""] = flujo.split(/^jobs:$/m);
  assert.deepEqual(trabajos.match(/^ {2}[^\s#].*/gm), ["  antes:", "  compilar:", "  subir:"]);
  const [, antes = "", compilar = "", subir = ""] = trabajos.split(/^ {2}[^\s#].*$/m);
  // Guardado para todo el repositorio, un secreto llega a cualquier rama. Este trabajo no entra al
  // entorno: solo pregunta si ve alguno, nunca recibe su valor.
  for (const secreto of ["KEY_ID", "ISSUER_ID", "KEY_P8"]) {
    assert.ok(antes.includes(`secrets.APP_STORE_CONNECT_${secreto} != ''`), secreto);
  }
  // Fuera de esas preguntas, solo «subir» toca los secretos o el entorno. GitHub no distingue mayúsculas.
  const sinLlave = [cabeza, antes.replace(/secrets\.\w+ != ''/g, ""), compilar].join("\n");
  assert.doesNotMatch(sinLlave, /secrets|environment/i);
  assert.match(compilar, /^ {4}needs: antes$/m);
  assert.match(subir, /^ {4}environment: app-store$/m);
  assert.doesNotMatch(subir, /pnpm|npm |setup-node/, "esta maquina no instala nada");
  // Una etiqueta como @v4 la puede mover quien controle esa accion; un commit no.
  for (const [, version] of flujo.matchAll(/uses: \S+@(\S+)/g)) assert.match(version ?? "", /^[0-9a-f]{40}$/);
});
