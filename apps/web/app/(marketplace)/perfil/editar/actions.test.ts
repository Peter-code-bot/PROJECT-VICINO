import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";
import { OTRA_CUENTA } from "../../../../lib/cuentas/otra-cuenta";

type Actions = typeof import("./actions");
const userId = "00000000-0000-4000-8000-000000000001";

async function fixture(options: {
  authenticated?: boolean;
  usernameError?: boolean;
  facebookLocation?: string;
  avatarResult?: "sql" | "response-lost" | "unknown";
} = {}) {
  const writes: Array<{ rpc: string; args: Record<string, unknown> }> = [];
  const headRequests: Array<{ url: string; init: RequestInit }> = [];
  const uploads: Array<{ path: string; jpeg: Buffer; options: object }> = [];
  const removed: string[] = [];
  let currentAvatar: string | null = null;
  const actions = await cargarReal<Actions>("app/(marketplace)/perfil/editar/actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: options.authenticated === false ? null : { id: userId } } }) },
          rpc: async (rpc: string, args: Record<string, unknown>) => {
            writes.push({ rpc, args });
            if (rpc === "set_username" && options.usernameError) {
              return { data: null, error: { code: "23505", message: "Ese ID ya está en uso." } };
            }
            if (rpc === "set_username") return { data: args.p_username, error: null };
            const foto = (args.p_cambios as { foto?: string } | undefined)?.foto;
            if (foto) {
              if (options.avatarResult === "sql") return { error: { code: "22023", message: "Foto inválida" } };
              if (options.avatarResult !== "unknown") currentAvatar = foto;
              if (options.avatarResult === "response-lost" || options.avatarResult === "unknown") {
                return { error: { code: "", message: "Fallo de red" } };
              }
            }
            return { data: {}, error: null };
          },
          storage: { from: (bucket: string) => ({
            getPublicUrl: (path: string) => ({
              data: { publicUrl: `https://vicino-test.supabase.co/storage/v1/object/public/${bucket}/${path}` },
            }),
            upload: async (path: string, jpeg: Buffer, options: object) => {
              uploads.push({ path, jpeg, options });
              return { error: null };
            },
            remove: async (paths: string[]) => {
              removed.push(...paths);
              return { error: null };
            },
          }) },
          from: () => ({ select: () => ({ eq: () => ({
            maybeSingle: async () => ({ data: { foto: currentAvatar } }),
          }) }) }),
        }),
      },
      "@/lib/rate-limit": { writeRateLimit: null, profileEditWriteRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => undefined },
      "next/headers": { cookies: async () => ({ get: () => undefined, delete: () => undefined }) },
      "@sentry/nextjs": sentryEspia(),
    },
    globales: {
      fetch: async (url: URL, init: RequestInit) => {
        headRequests.push({ url: String(url), init });
        return options.facebookLocation
          ? new Response(null, { status: 302, headers: { Location: options.facebookLocation } })
          : new Response(null, { status: 403 });
      },
    },
  });
  return {
    writes, headRequests, uploads, removed, save(input: Record<string, string | File>, deQuien: string | null = userId) {
      const form = new FormData();
      if (deQuien !== null) form.set("expectedUserId", deQuien);
      for (const [key, value] of Object.entries(input)) form.set(key, value);
      return actions.saveProfileEdits(form);
    },
  };
}

test("persiste solo los campos válidos y distingue borrar de omitir", async () => {
  const app = await fixture();
  const response = await app.save({ nombre: "", ubicacion: "", bio: "  Mi biografía  ", username: "ana.lopez" });
  assert.deepEqual(response.saved, { ubicacion: null, bio: "Mi biografía" });
  assert.match(response.fieldErrors.nombre ?? "", /obligatorio/);
  assert.match(response.fieldErrors.username ?? "", /puntos/);
  assert.deepEqual(app.writes, [{
    rpc: "guardar_edicion_perfil",
    args: { p_cambios: { ubicacion: null, bio: "Mi biografía" } },
  }]);
});

test("editar un nombre con correo conserva la validación de master y guarda los datos válidos", async () => {
  const app = await fixture();
  const response = await app.save({ nombre: "Ana (ana@example.invalid)", nombre_negocio: "ventas@example.invalid", bio: "Nueva bio" });
  assert.match(response.fieldErrors.nombre ?? "", /correo/);
  assert.match(response.fieldErrors.nombre_negocio ?? "", /correo/);
  assert.deepEqual(response.saved, { bio: "Nueva bio" });
  assert.deepEqual(app.writes, [{ rpc: "guardar_edicion_perfil", args: { p_cambios: { bio: "Nueva bio" } } }]);
});

async function photo() {
  const jpeg = await sharp({ create: { width: 12, height: 12, channels: 3, background: "#14532d" } })
    .withMetadata({ orientation: 1 }).jpeg().toBuffer();
  return new File([new Uint8Array(jpeg)], "original.jpg", { type: "image/jpeg" });
}

test("guarda el JPEG bajo la cuenta autenticada y quita sus metadatos", async () => {
  const app = await fixture();
  const response = await app.save({ foto: await photo() });
  assert.ok(response.saved.foto);
  assert.equal(app.uploads.length, 1);
  const { path, jpeg, options } = app.uploads[0]!;
  assert.match(path, new RegExp(`^${userId}/avatar-[0-9a-f-]{36}\\.jpg$`));
  assert.equal((await sharp(jpeg).metadata()).exif, undefined);
  assert.deepEqual(options, { cacheControl: "31536000", contentType: "image/jpeg", upsert: false });
  assert.deepEqual(app.writes[0]?.args, { p_cambios: { foto: response.saved.foto } });
  assert.deepEqual(app.removed, []);
});

test("el editor rechaza URLs y contenido que no es JPEG y permite guardar otro campo", async () => {
  const app = await fixture();
  const url = await app.save({ foto: "https://vicino-test.supabase.co/avatar.jpg", bio: "Cambio válido" });
  assert.deepEqual(url.saved, { bio: "Cambio válido" });
  assert.match(url.fieldErrors.foto ?? "", /validar la foto/);
  const invalid = await app.save({ foto: new File(["contenido inválido"], "foto.jpg", { type: "image/jpeg" }) });
  assert.match(invalid.fieldErrors.foto ?? "", /validar la foto/);
  assert.deepEqual(app.uploads, []);
});

test("si PostgreSQL rechaza la foto retira la carga nueva", async () => {
  const app = await fixture({ avatarResult: "sql" });
  const response = await app.save({ foto: await photo() });
  assert.match(response.fieldErrors.foto ?? "", /confirmar el guardado/);
  assert.deepEqual(app.removed, app.uploads.map(({ path }) => path));
});

test("si se pierde la respuesta verifica el perfil antes de reportar el guardado", async () => {
  const photoFile = await photo();
  const committed = await fixture({ avatarResult: "response-lost" });
  const ambiguous = await fixture({ avatarResult: "unknown" });
  assert.ok((await committed.save({ foto: photoFile })).saved.foto);
  assert.match((await ambiguous.save({ foto: photoFile })).fieldErrors.foto ?? "", /confirmar el guardado/);
  assert.deepEqual(committed.removed, []);
  assert.deepEqual(ambiguous.removed, []);
});

test("conserva el ID histórico al omitirlo y reconoce el valor canónico al editar", async () => {
  const app = await fixture();
  await app.save({ nombre: "Ana" });
  assert.ok(app.writes.every(({ rpc }) => rpc !== "set_username"));
  const response = await app.save({ username: "ana_lopez" });
  assert.equal(response.saved.username, "ana_lopez");
  assert.deepEqual(app.writes.at(-1)?.args, { p_username: "ana_lopez" });
});

test("un ID ocupado permite guardar datos independientes", async () => {
  const app = await fixture({ usernameError: true });
  const response = await app.save({ username: "ana_lopez", bio: "Local" });
  assert.deepEqual(response.saved, { bio: "Local" });
  assert.match(response.fieldErrors.username ?? "", /en uso/);
});

test("resuelve un enlace móvil de Facebook y solo guarda la ruta canónica", async () => {
  const app = await fixture({ facebookLocation: "https://www.facebook.com/profile.php?id=12345678901234" });
  const response = await app.save({ facebook_ruta: "https://m.facebook.com/share/DemoProfile2026/?mibextid=demo" });
  assert.deepEqual(response.saved, { facebook_ruta: "profile.php?id=12345678901234" });
  assert.equal(app.headRequests.length, 1);
  const { url, init } = app.headRequests[0]!;
  assert.equal(url, "https://www.facebook.com/share/DemoProfile2026/");
  assert.equal(init.method, "HEAD");
  assert.equal(init.redirect, "manual");
  assert.equal(init.credentials, "omit");
  assert.ok(init.signal);
});

test("conserva un enlace de Facebook pendiente cuando la resolución falla y guarda otro contacto", async () => {
  const app = await fixture();
  const response = await app.save({ facebook_ruta: "https://www.facebook.com/share/DemoProfile2026/", instagram_usuario: "@Mi.Tienda" });
  assert.deepEqual(response.saved, { instagram_usuario: "mi.tienda" });
  assert.match(response.fieldErrors.facebook_ruta ?? "", /dirección de la barra/);
  assert.deepEqual(app.writes[0]?.args, { p_enlaces: { instagram_usuario: "mi.tienda" } });
});

test("lo que se escribió en una cuenta no se guarda en la otra", async () => {
  // En otra pestaña entró otra cuenta y esta se quedó abierta: la sesión ya es de la otra.
  for (const deQuien of ["00000000-0000-4000-8000-000000000002", ""]) {
    const app = await fixture();
    const response = await app.save({
      nombre: "Ana", username: "ana", foto: await photo(), facebook_ruta: "https://www.facebook.com/share/DemoProfile2026/",
    }, deQuien);
    assert.deepEqual(response, { saved: {}, fieldErrors: {}, error: OTRA_CUENTA });
    assert.deepEqual([app.writes, app.uploads, app.headRequests], [[], [], []]);
  }
});

test("una pestaña abierta con la versión anterior no dice de quién es, y guarda como siempre", async () => {
  const app = await fixture();
  assert.deepEqual((await app.save({ bio: "Mi biografía" }, null)).saved, { bio: "Mi biografía" });
});

test("sin sesión no hay escrituras ni consulta de Facebook", async () => {
  const app = await fixture({ authenticated: false });
  const response = await app.save({ facebook_ruta: "https://www.facebook.com/share/DemoProfile2026/" });
  assert.match(response.error ?? "", /sesión/);
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.headRequests, []);
});
