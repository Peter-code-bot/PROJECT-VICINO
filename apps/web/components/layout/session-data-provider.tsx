"use client";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { recordarCierrePorFuera } from "@/lib/auth/aviso-de-cierre";
import { restaurarRetornoHome } from "@/lib/auth/retorno-home";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { SessionCache, type Snapshot } from "@/lib/session-cache";
import { locationScopeFromDocumentCookie } from "@/lib/session-scope";
import { consumirRestauracion } from "@/lib/navigation/restauracion-ui";
import { guardarOrigenVender } from "@/lib/navigation/retorno-vender";
import { COMMUNITY_NAVIGATION_UPDATED, createCommunityNavigationObserver, type CommunityNavigationObserver } from "@/lib/navigation/retorno-comunidad";
import { hayCambioEnCurso, hayCambioEnCursoEnAlgunaPestana } from "@/lib/cuentas/cambio-en-curso";
import { reintentoSolo, type ReintentoSolo } from "@/lib/net/reintento-solo";

const Context = createContext<SessionCache | null>(null);
/** La sesion se acabo sin que nadie la cerrara aqui: a entrar, y de regreso a esta misma pantalla. */
function entrarDeNuevo(): void {
  recordarCierrePorFuera();
  window.location.replace(loginPara(window.location.pathname + window.location.search));
}
export function SessionDataProvider({ userId, revision, children }: { userId: string; revision: string; children: React.ReactNode }) {
  // Durante un cambio de cuenta (lib/cuentas) una respuesta de /api/session con
  // otro userId es la de la cuenta nueva llegando a la memoria de la vieja, no
  // una sesion invalida: la memoria ya se vacio y la navegacion la pone quien
  // cambia. Fuera de un cambio, se manda a identificarse como siempre.
  const [cache] = useState(() => new SessionCache(userId, fetch, () => {
    if (hayCambioEnCurso()) return;
    entrarDeNuevo();
  }));
  const previousRevision = useRef(revision);
  useEffect(() => {
    if (previousRevision.current !== revision) { previousRevision.current = revision; cache.invalidate(); }
  }, [cache, revision]);
  const lifecycle = useRef(0);
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const navigationObserver = useRef<CommunityNavigationObserver | null>(null);
  useEffect(() => {
    const observer = createCommunityNavigationObserver();
    navigationObserver.current = observer;
    const guardar = () => {
      guardarOrigenVender(window.location.pathname + window.location.search);
    };
    guardar();
    window.addEventListener("popstate", guardar);
    window.addEventListener(COMMUNITY_NAVIGATION_UPDATED, guardar);
    return () => {
      if (navigationObserver.current === observer) navigationObserver.current = null;
      window.removeEventListener("popstate", guardar);
      window.removeEventListener(COMMUNITY_NAVIGATION_UPDATED, guardar);
      observer.dispose();
    };
  }, []);
  useEffect(() => {
    navigationObserver.current?.observe();
    guardarOrigenVender(pathname + (search ? `?${search}` : ""));
  }, [pathname, search]);
  useEffect(() => {
    const generation = ++lifecycle.current;
    const supabase = createClient();
    let cierreDiferido: ReturnType<typeof setTimeout> | undefined;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const sessionUser = session?.user.id ?? "";
      if (sessionUser === userId) return;
      // INITIAL_SESSION sale de la cookie local sin ir a la red. Si difiere
      // de lo que el servidor vio (una caida de Auth durante el render, por
      // ejemplo), recargar la pagina no lo arreglaria: volveria a diferir y
      // el bucle no acabaria nunca. Solo un cambio REAL de sesion (entrar,
      // salir, otra cuenta en otra pestaña) justifica tirar la pagina.
      if (event === "INITIAL_SESSION") return;
      // Cambio de cuenta intencional (lib/cuentas/cambio.ts): la navegacion es
      // BLANDA y la pone quien cambia, por la carrera de la cookie en iOS
      // (components/auth/oauth-url-listener.tsx). Aqui no se toca nada: si el
      // cambio cuaja, el layout remonta este proveedor con memoria nueva; si
      // no cuaja, la memoria de la cuenta que sigue tiene que seguir viva (la
      // guarda `result.userId !== this.userId` de load() ya impide datos
      // ajenos). La marca caduca sola, y entonces vuelve lo de siempre.
      if (hayCambioEnCurso()) return;
      cache.clear();
      // A hard navigation also discards private RSC entries held by Next.
      if (!sessionUser) {
        // Un SIGNED_OUT puede ser el primer acto de un cambio de cuenta en OTRA
        // pestaña (auth-js lo reenvia por BroadcastChannel, y la marca es por
        // pestaña): un instante despues la cookie es de otra cuenta. Se relee
        // la cookie tras un compas y se va a donde diga, fuera del callback
        // porque dentro el cliente tiene tomado su cerrojo. Mientras esa otra
        // pestaña siga marcando el cambio (espejo en localStorage), se espera
        // un poco mas, hasta cuatro veces; y si ESTA pestaña marco un cambio
        // despues (la sesion murio y se esta pasando a la siguiente), la
        // navegacion la pone quien cambia.
        let esperas = 0;
        const decidir = () => {
          cierreDiferido = undefined;
          if (hayCambioEnCurso()) return;
          void supabase.auth.getSession().then(({ data }) => {
            const ahora = data.session?.user.id;
            if (!ahora && esperas < 4 && hayCambioEnCursoEnAlgunaPestana()) {
              esperas += 1;
              cierreDiferido = setTimeout(decidir, 1500);
              return;
            }
            if (!ahora) entrarDeNuevo();
            else if (ahora === userId) window.location.reload();
            else window.location.replace("/");
          }).catch(() => window.location.replace("/login"));
        };
        cierreDiferido = setTimeout(decidir, 1500);
        return;
      }
      if (!userId) window.location.reload();
      else window.location.replace("/");
    });
    const resume = () => { if (document.visibilityState === "visible" && navigator.onLine) cache.refreshActive(); };
    // CustomEvent convierte un `detail` undefined en null, y null NO activa el
    // prefijo por defecto de invalidate(): sin este `?? undefined` las cuatro
    // llamadas a invalidateSessionData() sin argumento eran un no-op mudo.
    const invalidate = (event: Event) => cache.invalidate((event as CustomEvent<string | null | undefined>).detail ?? undefined);
    // Cambio de zona: lo guardado del inicio pertenece a la zona anterior y su
    // clave la lleva dentro. Se OLVIDA, no se invalida: invalidar lo volveria a
    // pedir con la cookie nueva y guardaria el feed de la zona nueva bajo la
    // clave de la vieja, y el consumidor —que ya calcula su clave con la zona
    // nueva— pediria otra vez. Con drop, la clave nueva se pide una sola vez.
    const zone = () => { cache.drop("/api/session/home"); router.refresh(); };
    window.addEventListener("vicino:data-invalidated", invalidate);
    window.addEventListener("vicino_location_updated", zone);
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      queueMicrotask(() => { if (lifecycle.current === generation) cache.clear(); });
      // Si este proveedor se va (cierre de sesion ya navegado, o remontaje
      // por cambio de cuenta), la navegacion diferida ya no es suya.
      if (cierreDiferido) clearTimeout(cierreDiferido);
      subscription.unsubscribe();
      window.removeEventListener("vicino:data-invalidated", invalidate);
      window.removeEventListener("vicino_location_updated", zone);
      window.removeEventListener("focus", resume); window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [cache, router, userId]);
  useEffect(() => { cache.refreshActive(); }, [cache, pathname]);
  return <Context.Provider value={cache}>{children}</Context.Provider>;
}

/**
 * Lo que trajo el render del servidor para esta clave.
 *
 * `key` es opcional y sirve cuando el consumidor todavia no puede calcular su
 * clave definitiva (el inicio, cuya clave lleva la zona leida de
 * `document.cookie` y durante la hidratacion vale `#unhydrated`): la semilla
 * se guarda bajo la clave que el servidor si conocia.
 */
export interface SessionSeed<T> { value: T; renderId: string; key?: string }

export function useSessionData<T>(key: string, seed?: SessionSeed<T>) {
  const cache = useContext(Context);
  if (!cache) throw new Error("SessionDataProvider missing");
  const subscribe = useCallback((listener: () => void) => cache.subscribe(key, listener), [cache, key]);
  const snapshot = useCallback(() => cache.snapshot<T>(key), [cache, key]);
  const value = useSyncExternalStore(subscribe, snapshot, snapshot);
  const seedKey = seed?.key ?? key;
  // Antes que cualquier efecto pasivo: la lectura de abajo y el refreshActive
  // del proveedor tienen que encontrar la semilla ya guardada, o pedirian al
  // servidor lo que acaba de llegar con el HTML.
  useLayoutEffect(() => {
    if (seed) cache.seed(seedKey, seed.value, seed.renderId);
  }, [cache, seedKey, seed]);
  // La lectura de montaje se DEMORA un instante a proposito. Cuando se vuelve
  // a una pestaña, `loading.tsx` monta este mismo consumidor mientras el
  // servidor ya esta renderizando la pagina con las mismas consultas: pedir la
  // API en ese momento paga el trabajo dos veces. Si el render llega dentro de
  // la ventana, su semilla siembra la memoria y esta lectura ya no hace falta
  // (el TTL la descarta). Si no llega, se pide igual y la pestaña se pinta sin
  // esperar al servidor. Una revalidacion forzada (retry, aviso, foco) no pasa
  // por aqui y sigue siendo inmediata.
  useEffect(() => {
    if (key.endsWith("#unhydrated")) return;
    const timer = setTimeout(() => void cache.load(key), 250);
    return () => clearTimeout(timer);
  }, [cache, key]);
  // Con poca señal no llegan ni «online» ni «focus»: lo que fallo se vuelve a
  // pedir solo. El inicio no: su lectura es la mas pesada de todas.
  const reintento = useRef<ReintentoSolo | null>(null);
  useEffect(() => {
    if (key.startsWith("/api/session/home")) return;
    const solo = reintentoSolo(() => void cache.load(key, true));
    reintento.current = solo;
    return () => { solo.parar(); reintento.current = null; };
  }, [cache, key]);
  useEffect(() => {
    if (value.pending) return;
    if (value.error) reintento.current?.fallo(); else reintento.current?.exito();
  }, [value]);
  // En el servidor y durante la hidratacion la memoria esta vacia: se pinta
  // la semilla, que es exactamente lo que el HTML lleva. Con la cache vaciada
  // (cierre de sesion) no se vuelve a ella: ya no es de nadie.
  const shown: Snapshot<T> = value.data === undefined && seed && cache.active
    ? { data: seed.value, updatedAt: 0, pending: false }
    : value;
  return { ...shown, retry: () => cache.load(key, true), mutate: (update: (data: T) => T) => cache.mutate(key, update), extend: (base: T, value: T, url: string) => cache.extend(key, base, value, url), userId: cache.userId };
}
/** Para cambiar lo guardado desde una pantalla que no lo ensena: ni lo pide ni se suscribe. */
export function useSessionMutate() {
  const cache = useContext(Context);
  return <T,>(key: string, update: (data: T) => T): void => cache?.mutate(key, update);
}
const subscribeLocation = (listener: () => void) => {
  window.addEventListener("vicino_location_updated", listener);
  return () => window.removeEventListener("vicino_location_updated", listener);
};
const locationScope = () => locationScopeFromDocumentCookie(document.cookie);
export function useLocationScope() { return useSyncExternalStore(subscribeLocation, locationScope, () => "unhydrated"); }

export function useSessionUI<T>(key: string, initial: T): [T, (value: T) => void] {
  const cache = useContext(Context);
  const [value, setValue] = useState<T>(() => (cache?.ui.get(key) as T | undefined) ?? initial);
  return [value, (next: T) => { cache?.ui.set(key, next); setValue(next); }];
}
export function DataRetry({ error, retry }: { error?: string; retry: () => void }) {
  return error ? <p role="status" className="py-2 text-sm text-fg-muted">{error} <button type="button" onClick={retry} className="underline">Reintentar</button></p> : null;
}

/**
 * Recuerda el scroll de una pestaña y lo devuelve al volver por navegacion de
 * pestaña (barra inferior, barra lateral, deslizar).
 *
 * Solo restaura si hay una navegacion de pestaña pendiente hacia esta ruta
 * (ver lib/navigation/restauracion-ui.ts): esos enlaces navegan con
 * `scroll: false`, asi que aqui se coloca el scroll en un efecto de layout,
 * antes de pintar y sin salto. Un enlace cualquiera a la misma ruta (el logo,
 * un «Ver mas») no marca nada, Next hace su scroll al inicio de siempre y
 * aqui no se toca. Se consume UNA sola vez: cuando el contenido en espera se
 * sustituye por el render del servidor, el segundo montaje ya no salta sobre
 * lo que la persona esta mirando.
 */
export function SessionScroll({ route, scope = route }: { route: string; scope?: string }) {
  const cache = useContext(Context);
  useLayoutEffect(() => {
    if (!cache) return;
    const key = `scroll:${scope}`;
    const restauracion = location.pathname === route ? consumirRestauracion(route) : "nada";
    if (restauracion !== "nada") {
      // «arriba» es una marca que ya no sirve (caducada o de otra ruta): la
      // navegacion fue con scroll:false, asi que hay que subir o la pestaña
      // heredaria el scroll de la anterior.
      const y = restauracion === "restaurar" ? cache.ui.get(key) : 0;
      window.scrollTo({ top: typeof y === "number" ? y : 0, behavior: "instant" });
    }
    const cancelarRetorno = route === "/" ? restaurarRetornoHome() : undefined;
    const save = () => { if (location.pathname === route) cache.ui.set(key, window.scrollY); };
    window.addEventListener("scroll", save, { passive: true });
    return () => { cancelarRetorno?.(); window.removeEventListener("scroll", save); };
  }, [cache, route, scope]);
  return null;
}
