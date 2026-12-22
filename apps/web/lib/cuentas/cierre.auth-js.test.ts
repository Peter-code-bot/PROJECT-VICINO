/**
 * El cierre con el auth-js instalado de verdad, y Auth contestando de todo.
 *
 * Lo que cierre.ts da por hecho de auth-js no se puede ver con un puerto falso:
 * un 429 o un 500 al renovar BORRA la sesion guardada, y sin sesion signOut()
 * contesta bien sin haber cerrado nada. Aqui se prueba con el cliente real y
 * solo se finge la red: cada edad del token por cada respuesta de /token y de
 * /logout. La regla es una: la cuenta que se pidio cerrar no se queda guardada,
 * y si se dice que se cerro sin aviso, Auth recibio de verdad el cierre global.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { buscarCuenta, cuentaMasReciente, cuentasDormidas, guardarCuenta, quitarCuenta, vaciarBoveda } from "./boveda";
import { cerrarSesionConCuentas } from "./cierre";
import { instalarWindowFalso } from "./pruebas-entorno";
import { revocarSesion } from "./sesion-aislada";

const A = "00000000-0000-4000-8000-00000000000a";
const CLAVE = "sb-prueba-auth-token";
const usuario = { id: A, email: "a@example.invalid", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "" };

function jwt(segundos: number): string {
  const parte = (dato: object) => Buffer.from(JSON.stringify(dato)).toString("base64url");
  return `${parte({ alg: "HS256" })}.${parte({ sub: A, exp: Math.floor(Date.now() / 1000) + segundos })}.${parte({})}`;
}

function sesion(segundos: number, refresco: string): Session {
  return { access_token: jwt(segundos), refresh_token: refresco, token_type: "bearer", expires_in: segundos, expires_at: Math.floor(Date.now() / 1000) + segundos, user: usuario };
}

/** Auth fingido: contesta `token` al renovar y `salida` al cerrar, y recuerda los cierres globales que acepto. */
function red({ token, salida }: { token: number; salida: number }) {
  const cierres: string[] = [];
  const contestar = (estado: number, cuerpo: object) =>
    new Response(estado === 204 ? null : JSON.stringify(cuerpo), { status: estado, headers: { "content-type": "application/json" } });
  const fetchFalso = (async (entrada: RequestInfo | URL) => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    if (url.pathname.endsWith("/token")) return contestar(token, token === 200 ? sesion(3600, "nuevo") : { code: "fallo", msg: "fallo" });
    if (url.pathname.endsWith("/user")) return contestar(200, usuario);
    if (salida === 204) cierres.push(url.searchParams.get("scope") ?? "");
    return contestar(salida, { code: "fallo", msg: "fallo" });
  }) as typeof fetch;
  return { fetchFalso, cierres };
}

function cliente(fetchFalso: typeof fetch, datos: Map<string, string>): SupabaseClient {
  return createClient("http://auth.invalid", "anonima", {
    global: { fetch: fetchFalso },
    auth: {
      storage: { getItem: (k) => datos.get(k) ?? null, setItem: (k, v) => void datos.set(k, v), removeItem: (k) => void datos.delete(k) },
      storageKey: CLAVE,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

beforeEach(() => {
  instalarWindowFalso();
});

test("con el auth-js real, tras «Cerrar sesión» la cuenta nunca se queda guardada", async (t) => {
  // auth-js escribe en la consola cada renovacion fallida; aqui se fallan decenas a proposito.
  t.mock.method(console, "error", () => {});
  const contados = { cerradas: 0, conAviso: 0, sigueDentro: 0 };
  for (const quedan of [3600, 45, -60, null]) {
    for (const token of [200, 400, 429, 500]) {
      for (const salida of [204, 401, 403, 404, 429, 500, 503]) {
        const nombre = `al token ${quedan === null ? "ya no hay cookie" : `le quedan ${quedan} s`}, /token ${token}, /logout ${salida}`;
        const guardada = sesion(quedan ?? 45, "viejo");
        const cookie = new Map(quedan === null ? [] : [[CLAVE, JSON.stringify(guardada)]]);
        const { fetchFalso, cierres } = red({ token, salida });
        const supabase = cliente(fetchFalso, cookie);
        guardarCuenta({ userId: A, email: usuario.email, nombre: "Lupe", username: null, foto: null, accessToken: guardada.access_token, refreshToken: "viejo" });

        const r = await cerrarSesionConCuentas(
          {
            async sesionActual() {
              const { data, error } = await supabase.auth.getSession();
              if (error) throw error;
              return data.session?.user.id ?? null;
            },
            hayCookie: () => cookie.has(CLAVE),
            soltarTokenPush: async () => {},
            pedirRegistroPush() {},
            revocar: async () => ({ ok: true, yaInvalida: false }),
            cerrarCopia: (c) => revocarSesion(c, undefined, cliente(fetchFalso, new Map()).auth, "global"),
            signOut: () => supabase.auth.signOut(),
            aplicar: async () => ({ ok: false, motivo: "red", mensaje: "" }),
            boveda: { buscar: buscarCuenta, quitar: quitarCuenta, vaciar: vaciarBoveda, cuentaMasReciente, cuentasDormidas },
            marcar() {},
            desmarcar() {},
            reportar() {},
            olvidarPistas() {},
          },
          { cuenta: A },
        );

        assert.equal(buscarCuenta(A), null, nombre);
        if (!r.ok) {
          assert.ok(cookie.has(CLAVE), `${nombre}: dice que no se cerro y ya no hay sesion`);
          contados.sigueDentro += 1;
        } else if (r.aviso) {
          assert.deepEqual(cierres, [], `${nombre}: se cerro y avisa que no`);
          contados.conAviso += 1;
        } else {
          // 401, 403 y 404 son «esa sesion ya no existe»; un 400 al renovar, tambien.
          const yaNoExistia = [401, 403, 404].includes(salida) || token === 400;
          assert.ok(cierres.includes("global") || yaNoExistia, `${nombre}: dice que se cerro y Auth no lo recibio`);
          contados.cerradas += 1;
        }
        assert.equal(r.ok, !cookie.has(CLAVE), nombre);
      }
    }
  }
  // Los tres finales se vieron: si uno falta, la tabla ya no prueba lo que dice.
  assert.ok(contados.cerradas > 0 && contados.conAviso > 0 && contados.sigueDentro > 0, JSON.stringify(contados));
});
