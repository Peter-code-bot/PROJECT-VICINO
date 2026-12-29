import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { cargarReal, sentryEspia, WEB } from "../../lib/pruebas/cargar-real";
import { CAMPOS_TEXTO_ENLACES_NEGOCIO } from "@vicino/shared";
import type { ProfileForEdit } from "../../app/(marketplace)/perfil/profile-form";

const localRequire = createRequire(path.join(WEB, "package.json"));
const esbuild = localRequire(localRequire.resolve("esbuild", { paths: [localRequire.resolve("tsx")] })) as {
  build(options: object): Promise<{ outputFiles: { text: string }[] }>;
};
const postcss = localRequire(localRequire.resolve("postcss", { paths: [localRequire.resolve("@tailwindcss/postcss")] })) as
  (plugins: unknown[]) => { process(source: string, options: object): Promise<{ css: string }> };
const tailwind = localRequire("@tailwindcss/postcss") as () => unknown;
let assets: ReturnType<typeof compileAssets> | undefined;

type BrowserPlugin = {
  onResolve(options: { filter: RegExp }, resolve: (args: { path: string }) => object | undefined): void;
  onLoad(options: { filter: RegExp; namespace: string }, load: (args: { path: string }) => object): void;
};

async function compileAssets() {
  const replacements: Record<string, string> = {
    "next/navigation": `
      import { useSyncExternalStore } from 'react';
      const subscribe = cb => {
        window.addEventListener('popstate', cb);
        return () => window.removeEventListener('popstate', cb);
      };
      for (const method of ['pushState', 'replaceState']) {
        const original = history[method].bind(history);
        history[method] = (...args) => { original(...args); window.dispatchEvent(new PopStateEvent('popstate')); };
      }
      export function useSearchParams() {
        const search = useSyncExternalStore(subscribe, () => location.search);
        return new URLSearchParams(search);
      }
      export const useRouter = () => ({ push: url => location.assign(url) });
    `,
    "next/link": `
      import React from 'react';
      export default ({ onNavigate, ...props }) => React.createElement('a', {
        ...props, onClick: onNavigate,
      });
    `,
    "next/dynamic": `
      import React from 'react';
      export default (load, options) => {
        const Lazy = React.lazy(async () => {
          const target = await load();
          return { default: target.default ?? target };
        });
        return (props) => React.createElement(React.Suspense, { fallback: options?.loading?.() },
          React.createElement(Lazy, props));
      };
    `,
    "@sentry/nextjs": "export const getClient = () => ({}); export const captureException = () => {}; export const captureMessage = () => {};",
    "@/lib/observability/reportar": "export const reportarError = () => {}; export const reportarMensaje = () => {};",
    "./editar/actions": `
      export async function saveProfileEdits(data) {
        const withFile = data.get('foto') instanceof File;
        const response = await fetch('/qa/guardar', {
          method: 'POST',
          ...(withFile ? { body: data } : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.fromEntries(data)),
          }),
        });
        if (!response.ok) throw new Error('Error de red simulado');
        return response.json();
      }
    `,
  };
  const js = await esbuild.build({
    stdin: {
      resolveDir: WEB,
      loader: "tsx",
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ProfileForm } from './app/(marketplace)/perfil/profile-form';
        const { profile, confirmedVisibility } = JSON.parse(document.getElementById('demo-data').textContent);
        const prompt = new URLSearchParams(location.search).get('prompt') === 'seller-mode';
        createRoot(document.getElementById('root')).render(<ProfileForm userId="${CUENTA}" profile={profile} activeProductCount={2} vieneAVender={prompt} tieneConfirmacionVisibilidad={confirmedVisibility} />);
        document.getElementById('theme').addEventListener('click', () => document.documentElement.classList.toggle('dark'));
      `,
    },
    bundle: true, minify: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    tsconfig: path.join(WEB, "tsconfig.json"), define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "profile-local-preview",
      setup(build: BrowserPlugin) {
        build.onResolve({ filter: /.*/ }, ({ path: id }) => Object.hasOwn(replacements, id) ? { path: id, namespace: "preview" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "preview" }, ({ path: id }) => ({ contents: replacements[id], loader: "js", resolveDir: WEB }));
      },
    }],
  });
  const cssPath = path.join(WEB, "app/globals.css");
  const { css } = await postcss([tailwind()]).process(readFileSync(cssPath, "utf8"), { from: cssPath });
  return { js: js.outputFiles[0]!.text, css };
}

const CUENTA = "00000000-0000-4000-8000-000000000001";
const demoProfile: ProfileForEdit = {
  nombre: "Ana Estrada", email: "ana@example.test", username: "Ana_Estrada", bio: "Productos locales de Anáhuac.",
  ubicacion: "Anáhuac, CDMX", es_vendedor: true, seller_type: "business", nombre_negocio: "Casa Ana",
  descripcion_negocio: "Productos hechos en casa.", metodos_pago_aceptados: "Efectivo",
  instagram_usuario: "casa.ana", facebook_ruta: "casa.ana", facebook_messenger: true,
};

export async function startProfilePreview({ port = 0, seller = true, confirmedVisibility = seller } = {}) {
  const { js, css } = await (assets ??= compileAssets());
  const profile = { ...demoProfile, es_vendedor: seller, seller_type: seller ? "business" : "casual" };
  const user = { id: CUENTA };
  let authenticated = true;
  const avatarUploads = new Map<string, Buffer>();
  const { saveProfileEdits } = await cargarReal<typeof import("../../app/(marketplace)/perfil/editar/actions")>(
    "app/(marketplace)/perfil/editar/actions.ts",
    {
      stubs: {
        "@/lib/supabase/server": {
          createClient: async () => ({
            auth: { getUser: async () => ({ data: { user: authenticated ? user : null } }) },
            storage: { from: () => ({
              getPublicUrl: (key: string) => ({ data: { publicUrl: `/qa/avatar/${key}` } }),
              upload: async (key: string, data: Buffer) => {
                avatarUploads.set(key, data);
                return { error: null };
              },
            }) },
            rpc: async (name: string, args: Record<string, unknown>) => {
              if (name === "set_username") {
                if (args.p_username === "ocupado" || args.p_username === "admin") {
                  return { error: { code: "22023", message: "Elige otro ID." } };
                }
                profile.username = String(args.p_username);
                return { data: profile.username, error: null };
              }
              Object.assign(profile, args.p_cambios ?? args.p_enlaces);
              if (name === "guardar_edicion_perfil" && !profile.es_vendedor) {
                profile.seller_type = "casual";
                for (const field of CAMPOS_TEXTO_ENLACES_NEGOCIO) profile[field] = null;
              }
              if (!profile.es_vendedor || !profile.facebook_ruta || String(profile.facebook_ruta).startsWith("profile.php")) {
                profile.facebook_messenger = false;
              }
              return { data: { facebook_messenger: profile.facebook_messenger }, error: null };
            },
          }),
        },
        "@/lib/rate-limit": { writeRateLimit: null, profileEditWriteRateLimit: null, enforce: async () => ({ ok: true }) },
        "@/lib/revalidate-session": { revalidatePath: async () => undefined },
        "next/headers": { cookies: async () => ({ get: () => undefined, delete: () => undefined }) },
        "@sentry/nextjs": sentryEspia(),
      },
      globales: {
        fetch: async (url: URL) => url.pathname === "/share/DemoProfile2026/"
          ? new Response(null, { status: 302, headers: { Location: "/profile.php?id=12345678901234" } })
          : new Response(null, { status: 403 }),
      },
    },
  );

  const server = createServer(async (request, response) => {
    const host = `127.0.0.1:${request.socket.localPort}`;
    const origin = `http://${host}`;
    if (request.headers.host !== host) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url ?? "/", origin);
    if (url.pathname === "/demo.js" || url.pathname === "/demo.css") {
      response.setHeader("Content-Type", url.pathname.endsWith(".js") ? "text/javascript" : "text/css");
      response.end(url.pathname.endsWith(".js") ? js : css);
    } else if (url.pathname === "/qa/guardar" && request.method === "POST") {
      if (request.headers.origin !== origin) {
        response.writeHead(403).end();
        return;
      }
      const contentType = request.headers["content-type"] ?? "";
      const format = contentType.split(";", 1)[0];
      if (format !== "application/json" && format !== "multipart/form-data") {
        response.writeHead(415).end();
        return;
      }
      response.setHeader("Cache-Control", "no-store");
      try {
        const body = new Response(request as unknown as ReadableStream, { headers: { "Content-Type": contentType } });
        const form = format === "multipart/form-data" ? await body.formData() : new FormData();
        if (format === "application/json") {
          const json = await body.json() as Record<string, string>;
          for (const [key, value] of Object.entries(json)) form.set(key, value);
        }
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(await saveProfileEdits(form)));
      } catch {
        response.writeHead(400).end();
      }
    } else if (url.pathname.startsWith("/qa/avatar/")) {
      const avatar = avatarUploads.get(url.pathname.slice("/qa/avatar/".length));
      if (avatar) response.writeHead(200, { "Content-Type": "image/jpeg" }).end(avatar);
      else response.writeHead(404).end();
    } else if (url.pathname === "/api/onboarding/usuario" && request.method === "POST") {
      if (request.headers.origin !== origin) {
        response.writeHead(403).end();
        return;
      }
      try {
        const { username } = await new Response(request as unknown as ReadableStream).json();
        const status = username === "ocupado" ? "taken" : username === "admin" ? "reserved" : "available";
        response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        response.end(JSON.stringify({ username, status, message: null, suggestions: [] }));
      } catch {
        response.writeHead(400).end();
      }
    } else if (url.pathname === "/perfil/editar") {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      const initial = JSON.stringify({ profile, confirmedVisibility }).replaceAll("<", "\\u003c");
      response.end(`<!doctype html><html lang="es"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
        <title>Editar perfil · Pruebas VICINO</title><link rel="stylesheet" href="/demo.css">
        <header class="sticky top-0 z-30 flex min-h-14 items-center justify-between border-b border-border bg-background px-4 text-sm text-muted-foreground">
          <span>VICINO · Datos simulados</span><button id="theme" type="button" class="min-h-11 rounded-full px-3 focus-visible:ring-2 focus-visible:ring-primary">Cambiar tema</button>
        </header><main id="root" class="mx-auto max-w-lg px-4 py-6 pb-8"></main>
        <script id="demo-data" type="application/json">${initial}</script><script src="/demo.js"></script></html>`);
    } else {
      response.writeHead(303, { Location: "/perfil/editar" }).end();
    }
  });

  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin, avatarUploads,
    setAuthenticated(value: boolean) { authenticated = value; },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  void startProfilePreview({ port: Number(process.env.PERFIL_PREVIEW_PORT ?? 4317) })
    .then(({ origin }) => console.log(`Editar perfil con datos simulados: ${origin}/perfil/editar`))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
