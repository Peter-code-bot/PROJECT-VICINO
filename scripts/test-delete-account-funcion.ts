/**
 * delete-account de punta a punta, sin red: se carga el index.ts REAL y solo se
 * sustituyen el servidor de Deno y el cliente de Supabase.
 *
 * Lo que se vigila es el orden: quien no se identifico hace poco recibe un 403
 * y la funcion no llega a leer, borrar ni tocar nada. Y que el barrido de archivos
 * quepa en el tiempo de la funcion y no pierda la nota de lo que falto.
 *
 *   pnpm exec tsx --test scripts/test-delete-account-funcion.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";

const raiz = path.resolve(__dirname, "..");
const requireWeb = createRequire(path.join(raiz, "apps/web/package.json"));
const esbuild = requireWeb(requireWeb.resolve("esbuild", { paths: [requireWeb.resolve("tsx")] }));

const USUARIO = "00000000-0000-4000-8000-000000000001";
const base64url = (texto: string): string => Buffer.from(texto, "utf8").toString("base64url");
const tokenDeHace = (segundos: number, method = "password"): string => {
  const claims = { sub: USUARIO, amr: [{ method, timestamp: Math.floor(Date.now() / 1000) - segundos }] };
  return `${base64url('{"alg":"HS256"}')}.${base64url(JSON.stringify(claims))}.firma`;
};

interface Escena {
  /** Todo lo que la funcion le pidio al cliente con permisos de servidor. */
  admin: string[];
  /** Los tokens que mando a comprobar. */
  comprobados: unknown[];
  sesionValida: boolean;
  bajaDeAuth: { status?: number; message?: string } | null;
  /** Lo que la base dice que la cuenta tiene en storage, y que remove() no puede quitar. */
  atorados: { bucket: string; ruta: string }[];
  /** Cuantas veces falla escribir en storage_cleanup_pending. */
  anotarFalla: number;
  /** Lo que si quedo escrito ahi. */
  anotado: { bucket: string; path: string; motivo: string }[];
  alBorrarLosDatos: () => void;
}

type Manejador = (peticion: Request) => Promise<Response>;

async function cargar(escena: Escena): Promise<Manejador> {
  const consulta = (): object => {
    const respuesta = { data: [], error: null };
    const cadena: Record<string, unknown> = {
      then: (ok: (r: typeof respuesta) => unknown, mal: (e: unknown) => unknown) => Promise.resolve(respuesta).then(ok, mal),
    };
    for (const paso of ["select", "or", "eq", "neq", "in", "order", "range"]) cadena[paso] = () => cadena;
    cadena.insert = async (filas: Escena["anotado"]) => {
      if (escena.anotarFalla > 0) {
        escena.anotarFalla--;
        return { data: null, error: { message: "sin conexion" } };
      }
      escena.anotado.push(...filas);
      return { data: null, error: null };
    };
    return cadena;
  };
  const createClient = (_url: string, llave: string) =>
    llave === "publicable"
      ? {
          auth: {
            getUser: async (token?: string) => {
              escena.comprobados.push(token);
              return escena.sesionValida
                ? { data: { user: { id: USUARIO, email: "prueba@example.invalid" } }, error: null }
                : { data: { user: null }, error: { message: "bad_jwt" } };
            },
          },
        }
      : {
          from: (tabla: string) => {
            escena.admin.push(`from:${tabla}`);
            return consulta();
          },
          rpc: (nombre: string, datos: { p_despues?: string }) => {
            escena.admin.push(`rpc:${nombre}`);
            if (nombre === "delete_user_data") {
              escena.alBorrarLosDatos();
              return Promise.resolve({ data: { summary: {} }, error: null });
            }
            return Promise.resolve({ data: datos.p_despues === "" ? escena.atorados : [], error: null });
          },
          storage: {
            from: (bucket: string) => {
              escena.admin.push(`storage:${bucket}`);
              return { list: async () => ({ data: [], error: null }), remove: async () => ({ data: null, error: { message: "storage no contesta" } }) };
            },
          },
          auth: {
            admin: {
              deleteUser: async (id: string) => {
                escena.admin.push(`deleteUser:${id}`);
                return { error: escena.bajaDeAuth };
              },
              signOut: async (token: string, alcance: string) => {
                escena.admin.push(`signOut:${alcance}:${token === escena.comprobados[0] ? "mismo-token" : "otro-token"}`);
                return { error: null };
              },
            },
          },
        };

  let manejador: Manejador | undefined;
  const dobles: Record<string, object> = {
    servidor: { serve: (h: Manejador) => { manejador = h; } },
    supabase: { createClient },
  };
  const salida = await esbuild.build({
    entryPoints: [path.join(raiz, "supabase/functions/delete-account/index.ts")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    logLevel: "silent",
    plugins: [{
      name: "sin-red",
      setup(build: { onResolve: Function; onLoad: Function }) {
        build.onResolve({ filter: /^https:/ }, ({ path: origen }: { path: string }) => ({
          path: origen.includes("supabase-js") ? "supabase" : "servidor",
          namespace: "doble",
        }));
        build.onLoad({ filter: /.*/, namespace: "doble" }, ({ path: nombre }: { path: string }) => ({
          contents: `module.exports = __dobles[${JSON.stringify(nombre)}];`,
          loader: "js",
        }));
      },
    }],
  });
  const variables: Record<string, string> = {
    SUPABASE_URL: "https://prueba.invalid",
    SB_PUBLISHABLE_KEY: "publicable",
    SB_SECRET_KEY: "secreta",
  };
  const modulo = { exports: {} };
  new Function("module", "exports", "require", "__dobles", "Deno", salida.outputFiles[0].text)(
    modulo, modulo.exports, requireWeb, dobles, { env: { get: (nombre: string) => variables[nombre] } },
  );
  assert.ok(manejador, "la funcion no registro su manejador");
  return manejador;
}

const escena = (cambios: Partial<Escena> = {}): Escena => ({
  admin: [], comprobados: [], sesionValida: true, bajaDeAuth: null, atorados: [], anotarFalla: 0, anotado: [], alBorrarLosDatos: () => {}, ...cambios,
});
const pedir = (autorizacion?: string, method = "POST"): Request =>
  new Request("https://prueba.invalid/functions/v1/delete-account", {
    method,
    headers: autorizacion === undefined ? {} : { Authorization: autorizacion },
  });

test("identificada hace un minuto: borra los datos y la cuenta", async () => {
  const s = escena();
  const respuesta = await (await cargar(s))(pedir(`Bearer ${tokenDeHace(60)}`));
  assert.equal(respuesta.status, 200);
  assert.equal((await respuesta.json()).success, true);
  assert.ok(s.admin.includes("rpc:delete_user_data"));
  assert.ok(s.admin.includes(`deleteUser:${USUARIO}`));
});

for (const [nombre, token] of [
  ["sesión de hace una hora", tokenDeHace(3600)],
  ["refresco reciente de una sesión vieja", tokenDeHace(1, "token_refresh")],
  ["token sin forma de saberlo", "no-es-un-jwt"],
] as const) {
  test(`${nombre}: 403 y no toca nada`, async () => {
    const s = escena();
    const respuesta = await (await cargar(s))(pedir(`Bearer ${token}`));
    assert.equal(respuesta.status, 403);
    const { code, error } = await respuesta.json();
    assert.equal(code, "identidad_requerida");
    assert.match(error, /Recarga la página o vuelve a abrir la app\.$/, "quien no sabe confirmar aquí tiene que saber qué hacer");
    assert.deepEqual(s.admin, [], "no debe usar el cliente con permisos de servidor");
  });
}

test("comprueba la firma del mismo token del que lee la hora", async () => {
  const s = escena();
  const token = tokenDeHace(60);
  await (await cargar(s))(pedir(`Bearer ${token}`));
  assert.deepEqual(s.comprobados, [token]);
});

test("sesión inválida: 401 aunque el token diga que es reciente", async () => {
  const s = escena({ sesionValida: false });
  const respuesta = await (await cargar(s))(pedir(`Bearer ${tokenDeHace(1)}`));
  assert.equal(respuesta.status, 401);
  assert.deepEqual(s.admin, []);
});

test("sin sesión o con otro método no pasa", async () => {
  const s = escena();
  const manejador = await cargar(s);
  assert.equal((await manejador(pedir())).status, 401);
  assert.equal((await manejador(pedir(`Bearer ${tokenDeHace(1)}`, "GET"))).status, 405);
  assert.deepEqual(s.admin, []);
});

test("si no se puede anotar lo que faltó, se intenta otra vez después de la baja, y queda una sola vez", async () => {
  // Los tres intentos del barrido fallan; el de la segunda pasada, no.
  const s = escena({ atorados: [{ bucket: "avatars", ruta: `${USUARIO}/a.jpg` }], anotarFalla: 3 });
  const respuesta = await (await cargar(s))(pedir(`Bearer ${tokenDeHace(60)}`));
  assert.equal(respuesta.status, 200);
  assert.deepEqual(s.anotado.map((f) => `${f.bucket}/${f.path}`), [`avatars/${USUARIO}/a.jpg`]);
});

test("si borrar los datos se llevó el tiempo, no barre: anota lo que falta, borra la cuenta y contesta", async () => {
  const ahora = Date.now;
  const s = escena({
    atorados: [{ bucket: "avatars", ruta: `${USUARIO}/a.jpg` }],
    alBorrarLosDatos: () => { Date.now = () => ahora() + 140_000; },
  });
  try {
    const respuesta = await (await cargar(s))(pedir(`Bearer ${tokenDeHace(60)}`));
    assert.equal(respuesta.status, 200);
  } finally {
    Date.now = ahora;
  }
  assert.ok(!s.admin.some((paso) => paso.startsWith("storage:")), "sin tiempo no empieza a barrer");
  assert.ok(s.admin.includes(`deleteUser:${USUARIO}`));
  const rutas = s.anotado.map((f) => `${f.bucket}/${f.path}`);
  for (const esperada of [`*/owner:${USUARIO}`, `avatars/${USUARIO}/`, `product-media/${USUARIO}/`]) assert.ok(rutas.includes(esperada), esperada);
  assert.equal(new Set(rutas).size, rutas.length, "ninguna repetida");
});

test("si Auth no puede dar la baja, cierra todas las sesiones de ese token", async () => {
  const s = escena({ bajaDeAuth: { status: 500, message: "Database error deleting user" } });
  const respuesta = await (await cargar(s))(pedir(`Bearer ${tokenDeHace(60)}`));
  assert.equal(respuesta.status, 500);
  assert.equal((await respuesta.json()).code, "auth_delete_failed");
  assert.ok(s.admin.includes("signOut:global:mismo-token"));
});
