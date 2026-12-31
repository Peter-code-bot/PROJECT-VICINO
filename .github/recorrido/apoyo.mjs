/**
 * Apoyo de los recorridos. Solo habla con el Supabase desechable de esta maquina (127.0.0.1).
 * Las cuentas son sinteticas y sus contrasenas viven en memoria.
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import zlib from "node:zlib";

export const BASE = "http://localhost:3000";
export const SUPA = "http://127.0.0.1:54321";
const SERVICIO = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (process.env.NEXT_PUBLIC_SUPABASE_URL !== SUPA) throw new Error("esto solo corre contra la base desechable");

export const PUEBLA = { lat: 19.0414, lng: -98.2063 };
export const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function psql(texto) {
  const r = spawnSync(
    "psql",
    ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "54322", "-U", "postgres", "-d", "postgres"],
    { input: texto, encoding: "utf8", env: { ...process.env, PGPASSWORD: "postgres" } },
  );
  if (r.status !== 0) throw new Error(`psql: ${(r.stderr || "").slice(0, 500)}`);
  return r.stdout.trim();
}
export const filas = (consulta) => JSON.parse(psql(`select coalesce(json_agg(t), '[]'::json) from (${consulta}) t;`));
export const una = (consulta) => filas(consulta)[0] ?? null;

export function exigir(condicion, mensaje) {
  if (!condicion) throw new Error(mensaje);
}

/** Cuenta con correo confirmado, documentos aceptados y bienvenida hecha: lista para usar la app. */
export async function crearCuenta(clave, nombre) {
  const email = `${clave}@example.invalid`;
  const password = crypto.randomBytes(18).toString("base64url");
  const r = await fetch(`${SUPA}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: SERVICIO, Authorization: `Bearer ${SERVICIO}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { full_name: nombre } }),
  });
  if (!r.ok) throw new Error(`alta de ${clave}: ${r.status} ${(await r.text()).slice(0, 300)}`);
  const { id } = await r.json();
  const vigente = (doc) =>
    una(`select version from public.legal_documents where documento = ${lit(doc)} and vigente_desde <= now()
         order by vigente_desde desc, publicado_en desc limit 1`)?.version;
  psql(`
    update public.profiles set has_seen_onboarding = true, onboarding_paso = null, nombre = ${lit(nombre)},
      ubicacion_lat = ${PUEBLA.lat}, ubicacion_lng = ${PUEBLA.lng}, ubicacion = 'Puebla, Pue.' where id = ${lit(id)};
    begin;
    set local role authenticated;
    select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub: id, role: "authenticated" }))}, true);
    select public.confirmar_documentos_cuenta(${lit(vigente("terminos"))}, ${lit(vigente("aviso"))}, true, true);
    commit;`);
  return { id, email, password, nombre };
}

/** `cuantas` personas sinteticas mas, por SQL: solo hacen bulto en las listas. */
export function sembrarPersonas(prefijo, cuantas) {
  psql(`
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, confirmation_token,
      recovery_token, email_change_token_new, email_change, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    select '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated',
      ${lit(prefijo)} || lpad(n::text, 3, '0') || '@example.invalid', '', now(), '', '', '', '',
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('full_name', 'Persona ' || ${lit(prefijo)} || lpad(n::text, 3, '0')), now(), now()
    from generate_series(1, ${cuantas}) n;`);
  return filas(`select id from auth.users where email like ${lit(`${prefijo}%@example.invalid`)} order by email`).map((f) => f.id);
}

/** PNG con franjas de color: una foto que no se confunde con el hueco de "sin imagen". */
export function png(ancho, alto, [r, g, b]) {
  const crc = (buf) => {
    let c = ~0;
    for (const x of buf) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const trozo = (tipo, datos) => {
    const cuerpo = Buffer.concat([Buffer.from(tipo, "latin1"), datos]);
    const largo = Buffer.alloc(4);
    largo.writeUInt32BE(datos.length);
    const suma = Buffer.alloc(4);
    suma.writeUInt32BE(crc(cuerpo));
    return Buffer.concat([largo, cuerpo, suma]);
  };
  const crudo = Buffer.alloc((ancho * 3 + 1) * alto);
  for (let y = 0; y < alto; y++) {
    const fila = y * (ancho * 3 + 1);
    const clara = Math.floor(y / 40) % 2 === 0;
    for (let x = 0; x < ancho; x++) {
      const p = fila + 1 + x * 3;
      crudo[p] = clara ? r : 255 - r;
      crudo[p + 1] = clara ? g : 255 - g;
      crudo[p + 2] = clara ? b : 255 - b;
    }
  }
  const cabecera = Buffer.alloc(13);
  cabecera.writeUInt32BE(ancho, 0);
  cabecera.writeUInt32BE(alto, 4);
  cabecera.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    trozo("IHDR", cabecera),
    trozo("IDAT", zlib.deflateSync(crudo)),
    trozo("IEND", Buffer.alloc(0)),
  ]);
}

/** Lo que dice un QR, leido por un programa ajeno a la app (zbar). */
export function leerQr(archivo) {
  const r = spawnSync("zbarimg", ["--raw", "-q", archivo], { encoding: "utf8" });
  return (r.stdout || "").trim();
}

/** Fecha de Puebla dentro de `dias`, como la escribe un <input type="date">. */
export function fechaPuebla(dias) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(new Date(Date.now() + dias * 86_400_000));
}

/** Corre SQL como esa persona, con sus permisos de verdad (RLS incluida). */
export function comoPersona(id, consulta) {
  return psql(`
    begin;
    set local role authenticated;
    select set_config('request.jwt.claims', ${lit(JSON.stringify({ sub: id, role: "authenticated" }))}, true);
    ${consulta}
    commit;`);
}

/** Activa el modo vendedor de una cuenta ya creada con crearCuenta(), sin pasar por las pantallas. */
export function hacerVendedora(cuenta, { negocio = null, categoria = null } = {}) {
  const cat = categoria ?? una("select slug from public.categories where activo order by slug limit 1").slug;
  comoPersona(cuenta.id, `select public.activar_modo_vendedor(${lit(cat)}, ${lit(negocio ? "business" : "casual")}, ${negocio ? lit(negocio) : "null"});`);
  return cuenta;
}

/** Una publicacion ya hecha, visible en Puebla. Para cuando publicar no es lo que se prueba. */
export function publicacionDe(cuenta, { titulo, precio = 150, tipo = "producto", categoria = null, extra = {} } = {}) {
  const cat = categoria ?? una("select slug from public.categories where activo order by slug limit 1").slug;
  const columnas = { creador_id: lit(cuenta.id), titulo: lit(titulo), descripcion: lit("Publicación de prueba del recorrido."), categoria: lit(cat), tipo: lit(tipo), precio, estatus: lit("disponible"),
    ubicacion_geo: `st_setsrid(st_makepoint(${PUEBLA.lng}, ${PUEBLA.lat}), 4326)::geography`, ...extra };
  return JSON.parse(psql(`insert into public.products_services (${Object.keys(columnas).join(", ")}) values (${Object.values(columnas).join(", ")})
    returning json_build_object('id', id, 'slug', slug, 'categoria', categoria, 'titulo', titulo);`));
}

/** Espera el correo mas nuevo para esa direccion en el buzon de esta maquina y devuelve su texto. */
export async function correoPara(direccion, { desde = 0, segundos = 25 } = {}) {
  const hasta = Date.now() + segundos * 1000;
  while (Date.now() < hasta) {
    const r = await fetch("http://127.0.0.1:54324/api/v1/messages?limit=50").catch(() => null);
    const lista = r?.ok ? (await r.json()).messages ?? [] : [];
    const suyo = lista
      .filter((m) => m.To?.some((x) => x.Address?.toLowerCase() === direccion.toLowerCase()) && Date.parse(m.Created) >= desde)
      .sort((a, b) => Date.parse(b.Created) - Date.parse(a.Created))[0];
    if (suyo) {
      const uno = await (await fetch(`http://127.0.0.1:54324/api/v1/message/${suyo.ID}`)).json();
      return { asunto: uno.Subject, texto: uno.Text || uno.HTML || "", cuando: Date.parse(suyo.Created) };
    }
    await new Promise((s) => setTimeout(s, 400));
  }
  throw new Error(`no llego correo en ${segundos} s`);
}

/** El codigo de seis cifras de un correo. */
export async function codigoPara(direccion, opciones) {
  const { texto } = await correoPara(direccion, opciones);
  const codigo = /(?<!\d)\d{6}(?!\d)/.exec(texto)?.[0];
  if (!codigo) throw new Error(`el correo no trae codigo: ${texto.slice(0, 200)}`);
  return codigo;
}
