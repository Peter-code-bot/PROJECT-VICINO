// Guard: ninguna funcion vigente de supabase/migrations hace UPDATE o DELETE
// sin WHERE.
//
// PostgREST carga safeupdate en el rol authenticator. safeupdate rechaza todo
// UPDATE o DELETE sin WHERE con 21000 "UPDATE requires a WHERE clause",
// tambien dentro de funciones y triggers, asi que una funcion asi rompe toda
// escritura de la app que la dispare. El SQL Editor de Supabase no carga
// safeupdate y no lo ve. Precedente: metricas_privadas.revocar_publicaciones()
// de 20261202120000 rompia el borrado de cuentas con productos; la arregla
// 20261214004000.
//
// Se revisa la ultima definicion de cada funcion (esquema, nombre y numero de
// argumentos de entrada), en el orden de los archivos. DROP FUNCTION la saca
// de la cuenta. Los UPDATE y DELETE sueltos de una migracion, y los de sus
// bloques DO, corren como postgres, sin safeupdate, y no se revisan. Un WHERE
// dentro de una subconsulta no cuenta: tiene que estar al nivel de la
// sentencia.
//
// SQL dinamico dentro de una funcion: EXECUTE con una plantilla literal
// (EXECUTE '...' o EXECUTE format('...', ...) con %I o %L) se revisa igual.
// Cualquier otro EXECUTE (SQL armado con variables, || o %s) no se puede leer:
// la prueba falla hasta que alguien lo revise a mano y anote la funcion en
// EXECUTE_REVISADOS.
//
// Correr: node --test scripts/test-safeupdate-migraciones.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRACIONES = join(dirname(fileURLToPath(import.meta.url)), "..", "supabase", "migrations");

const RE_ETIQUETA = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;
const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`;
const NOMBRE = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;
const RE_CREATE = new RegExp(String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(${NOMBRE})\s*\(`, "gi");
const RE_DROP = /\bDROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?/gi;
const RE_NOMBRE_PEGADO = new RegExp(String.raw`\s*(${NOMBRE})`, "y");
const RE_UPDATE_TABLA = new RegExp(
  String.raw`^\s+(?:ONLY\s+)?${NOMBRE}(?:\s*\*)?(?:\s+(?:AS\s+)?(?!SET\b)[A-Za-z_][\w$]*)?\s+SET\b`,
  "i",
);
const MARCA = "\u0001";

// Funciones cuyo SQL dinamico ya se reviso a mano: no arma UPDATE ni DELETE
// sin WHERE. Clave "esquema.nombre/argumentos", como en funcionesVigentes.
const EXECUTE_REVISADOS = new Set([]);

/**
 * Parte SQL en trozos: codigo (sin comentarios), cadenas entre comillas
 * simples y cadenas con dolar ($$...$$, $fn$...$fn$).
 */
export function lexear(sql) {
  const trozos = [];
  let codigo = "";
  let i = 0;
  const vaciar = () => {
    if (codigo) trozos.push({ tipo: "codigo", texto: codigo });
    codigo = "";
  };
  while (i < sql.length) {
    const c = sql[i];
    if (c === "-" && sql[i + 1] === "-") {
      const fin = sql.indexOf("\n", i);
      i = fin < 0 ? sql.length : fin;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      // Postgres anida los comentarios de bloque.
      let prof = 1;
      let j = i + 2;
      while (j < sql.length && prof > 0) {
        if (sql[j] === "/" && sql[j + 1] === "*") {
          prof++;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          prof--;
          j += 2;
        } else j++;
      }
      i = j;
      codigo += " ";
      continue;
    }
    if (c === "'") {
      // E'...' admite \' como comilla escapada.
      const conEscapes = /[eE]/.test(sql[i - 1] ?? "") && !/[\w$]/.test(sql[i - 2] ?? " ");
      let j = i + 1;
      while (j < sql.length) {
        if (conEscapes && sql[j] === "\\") {
          j += 2;
          continue;
        }
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      vaciar();
      trozos.push({ tipo: "cadena", texto: sql.slice(i + 1, j).replaceAll("''", "'") });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      const fin = sql.indexOf('"', i + 1);
      const j = fin < 0 ? sql.length : fin + 1;
      codigo += sql.slice(i, j);
      i = j;
      continue;
    }
    if (c === "$" && !(i > 0 && /[\w$]/.test(sql[i - 1]))) {
      RE_ETIQUETA.lastIndex = i;
      const m = RE_ETIQUETA.exec(sql);
      if (m) {
        const etiqueta = m[0];
        const cierre = sql.indexOf(etiqueta, i + etiqueta.length);
        const fin = cierre < 0 ? sql.length : cierre;
        vaciar();
        trozos.push({ tipo: "dolar", texto: sql.slice(i + etiqueta.length, fin) });
        i = cierre < 0 ? sql.length : cierre + etiqueta.length;
        continue;
      }
    }
    codigo += c;
    i++;
  }
  vaciar();
  return trozos;
}

/** Posicion del parentesis que cierra el que abre en `desde`, o -1. */
function cierreDe(texto, desde) {
  let prof = 0;
  for (let i = desde; i < texto.length; i++) {
    if (texto[i] === "(") prof++;
    else if (texto[i] === ")" && --prof === 0) return i;
  }
  return -1;
}

/** Corta la sentencia que empieza en `desde`: hasta su ; o hasta el ) que la encierra. */
function sentenciaDesde(texto, desde) {
  let prof = 0;
  for (let i = desde; i < texto.length; i++) {
    const c = texto[i];
    if (c === "(") prof++;
    else if (c === ")") {
      if (prof === 0) return texto.slice(desde, i);
      prof--;
    } else if (c === ";" && prof === 0) return texto.slice(desde, i);
  }
  return texto.slice(desde);
}

function tieneWhereAlNivel(sentencia) {
  let prof = 0;
  for (let i = 0; i < sentencia.length; i++) {
    const c = sentencia[i];
    if (c === "(") prof++;
    else if (c === ")") prof--;
    else if (prof === 0 && /^WHERE\b/i.test(sentencia.slice(i)) && !/[\w$]/.test(sentencia[i - 1] ?? " ")) {
      return true;
    }
  }
  return false;
}

/**
 * Lo que manda a ejecutar cada EXECUTE de un cuerpo: `plantillas` (SQL literal
 * que se puede revisar) y `dinamicas` (SQL armado que no se puede leer).
 */
export function ejecuciones(cuerpo) {
  const trozos = lexear(cuerpo);
  const plantillas = [];
  const dinamicas = [];
  trozos.forEach((t, k) => {
    if (t.tipo !== "codigo") return;
    for (const m of t.texto.matchAll(/\bEXECUTE\b/gi)) {
      const antes = t.texto.slice(0, m.index);
      const resto = t.texto.slice(m.index + m[0].length);
      // GRANT EXECUTE, REVOKE EXECUTE y EXECUTE FUNCTION de CREATE TRIGGER.
      if (/\b(GRANT|REVOKE)\b[^;]*$/i.test(antes) || /^\s+(FUNCTION|PROCEDURE)\b/i.test(resto)) continue;
      const literal = trozos[k + 1];
      const tras = trozos[k + 2]?.tipo === "codigo" ? trozos[k + 2].texto : "";
      const hayLiteral = literal !== undefined && literal.tipo !== "codigo";
      if (hayLiteral && /^\s*$/.test(resto) && !/^\s*\|\|/.test(tras)) {
        plantillas.push(literal.texto);
      } else if (
        hayLiteral &&
        /^\s*format\s*\(\s*$/i.test(resto) &&
        /^\s*[,)]/.test(tras) &&
        !/%[\d$*-]*s/.test(literal.texto)
      ) {
        // %I y %L solo ponen un identificador o un valor: no traen WHERE.
        plantillas.push(literal.texto.replace(/%[\d$*-]*[IL]/g, "x"));
      } else {
        dinamicas.push(`EXECUTE ${resto.trim().replace(/\s+/g, " ").slice(0, 60)}`);
      }
    }
  });
  return { plantillas, dinamicas };
}

/**
 * UPDATE y DELETE sin WHERE de un cuerpo de funcion, incluidos los de sus
 * plantillas de EXECUTE. Devuelve el texto de cada uno.
 */
export function sentenciasSinWhere(cuerpo) {
  const esqueleto = lexear(cuerpo)
    .map((t) => (t.tipo === "codigo" ? t.texto : t.tipo === "cadena" ? "''" : " $$ "))
    .join("");
  const hallazgos = [];
  for (const m of esqueleto.matchAll(/\b(UPDATE|DELETE)\b/gi)) {
    const clave = m[1].toUpperCase();
    const anterior = (esqueleto.slice(0, m.index).match(/([A-Za-z_]+)\s*$/)?.[1] ?? "").toUpperCase();
    const resto = esqueleto.slice(m.index + m[0].length);
    if (clave === "UPDATE") {
      // DO UPDATE (ON CONFLICT), FOR UPDATE, eventos de trigger.
      if (["FOR", "DO", "OR", "BEFORE", "AFTER", "OF"].includes(anterior)) continue;
      if (!RE_UPDATE_TABLA.test(resto)) continue;
    } else {
      if (["OR", "BEFORE", "AFTER", "ON"].includes(anterior)) continue;
      if (!/^\s+FROM\b/i.test(resto)) continue;
    }
    const sentencia = sentenciaDesde(esqueleto, m.index);
    if (!tieneWhereAlNivel(sentencia)) hallazgos.push(sentencia.replace(/\s+/g, " ").trim());
  }
  for (const plantilla of ejecuciones(cuerpo).plantillas) {
    for (const s of sentenciasSinWhere(plantilla)) hallazgos.push(`EXECUTE ${s}`);
  }
  return hallazgos;
}

function normalizarNombre(crudo) {
  const partes = crudo.split(".").map((p) => {
    const limpio = p.trim();
    return limpio.startsWith('"') ? limpio.slice(1, -1) : limpio.toLowerCase();
  });
  return partes.length === 1 ? `public.${partes[0]}` : `${partes[0]}.${partes[1]}`;
}

/** Numero de argumentos de entrada (los OUT no cuentan para la identidad). */
function aridad(args) {
  const partes = [];
  let prof = 0;
  let actual = "";
  for (const c of args) {
    if (c === "(") prof++;
    if (c === ")") prof--;
    if (c === "," && prof === 0) {
      partes.push(actual);
      actual = "";
    } else actual += c;
  }
  partes.push(actual);
  return partes.map((p) => p.trim()).filter((p) => p && !/^OUT\s/i.test(p)).length;
}

/**
 * Ultima definicion de cada funcion. `archivos` va en orden de aplicacion:
 * [{ nombre, sql }]. Devuelve el mapa "esquema.nombre/aridad" -> { archivo,
 * cuerpo } y la lista de funciones cuyo cuerpo este guard no sabe leer.
 */
export function funcionesVigentes(archivos) {
  const vigentes = new Map();
  const sinCuerpo = [];
  for (const { nombre: archivo, sql } of archivos) {
    const cadenas = [];
    const esqueleto = lexear(sql.replace(/\r\n/g, "\n"))
      .map((t) => {
        if (t.tipo === "codigo") return t.texto;
        cadenas.push(t);
        return ` ${MARCA}${cadenas.length - 1}${MARCA} `;
      })
      .join("");
    const eventos = [
      ...[...esqueleto.matchAll(RE_CREATE)].map((m) => ({ pos: m.index, tipo: "create", m })),
      ...[...esqueleto.matchAll(RE_DROP)].map((m) => ({ pos: m.index, tipo: "drop", m })),
    ].sort((a, b) => a.pos - b.pos);
    for (const { tipo, m } of eventos) {
      if (tipo === "create") {
        const abre = m.index + m[0].length - 1;
        const cierra = cierreDe(esqueleto, abre);
        if (cierra < 0) continue;
        const clave = `${normalizarNombre(m[1])}/${aridad(esqueleto.slice(abre + 1, cierra))}`;
        const cabecera = sentenciaDesde(esqueleto, cierra + 1);
        const cuerpo = cabecera.match(new RegExp(String.raw`\bAS\s+${MARCA}(\d+)${MARCA}`, "i"));
        if (cuerpo) vigentes.set(clave, { archivo, cuerpo: cadenas[Number(cuerpo[1])].texto });
        else if (/\bBEGIN\s+ATOMIC\b/i.test(cabecera)) sinCuerpo.push(`${clave} (${archivo})`);
        else vigentes.set(clave, { archivo, cuerpo: "" }); // RETURN expr: no escribe
      } else {
        RE_NOMBRE_PEGADO.lastIndex = m.index + m[0].length;
        for (;;) {
          const n = RE_NOMBRE_PEGADO.exec(esqueleto);
          if (!n) break;
          const nombre = normalizarNombre(n[1]);
          let pos = RE_NOMBRE_PEGADO.lastIndex;
          while (/\s/.test(esqueleto[pos] ?? "")) pos++;
          if (esqueleto[pos] === "(") {
            const cierra = cierreDe(esqueleto, pos);
            vigentes.delete(`${nombre}/${aridad(esqueleto.slice(pos + 1, cierra))}`);
            pos = cierra + 1;
          } else {
            for (const k of [...vigentes.keys()]) if (k.startsWith(`${nombre}/`)) vigentes.delete(k);
          }
          while (/\s/.test(esqueleto[pos] ?? "")) pos++;
          if (esqueleto[pos] !== ",") break;
          RE_NOMBRE_PEGADO.lastIndex = pos + 1;
        }
      }
    }
  }
  return { vigentes, sinCuerpo };
}

export function violaciones(archivos) {
  const { vigentes } = funcionesVigentes(archivos);
  return [...vigentes].flatMap(([clave, { archivo, cuerpo }]) =>
    sentenciasSinWhere(cuerpo).map((s) => `${clave} (${archivo}): ${s}`),
  );
}

/** EXECUTE con SQL armado en funciones que nadie reviso a mano todavia. */
export function dinamicasSinRevisar(archivos, revisados = EXECUTE_REVISADOS) {
  const { vigentes } = funcionesVigentes(archivos);
  return [...vigentes]
    .filter(([clave]) => !revisados.has(clave))
    .flatMap(([clave, { archivo, cuerpo }]) =>
      ejecuciones(cuerpo).dinamicas.map((d) => `${clave} (${archivo}): ${d}`),
    );
}

function migracionesDelRepo() {
  return readdirSync(MIGRACIONES)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((nombre) => ({ nombre, sql: readFileSync(join(MIGRACIONES, nombre), "utf8") }));
}

test("detecta UPDATE y DELETE sin WHERE", () => {
  assert.deepEqual(sentenciasSinWhere("BEGIN UPDATE s.t SET a=1; DELETE FROM s.t; RETURN OLD; END"), [
    "UPDATE s.t SET a=1",
    "DELETE FROM s.t",
  ]);
  assert.deepEqual(sentenciasSinWhere("UPDATE ONLY s.t AS x SET a=1 RETURNING *;").length, 1);
});

test("acepta WHERE al nivel de la sentencia, con FROM, USING o CURRENT OF", () => {
  const cuerpo = `
    UPDATE s.t SET a=1 WHERE id;
    UPDATE s.t SET a=u.b FROM s.u WHERE u.id=t.id;
    DELETE FROM s.t USING s.u WHERE u.id=t.id;
    UPDATE s.t SET a=1 WHERE CURRENT OF c;
    UPDATE s.t SET revocada=true,contenido=NULL
      WHERE NOT revocada OR contenido IS NOT NULL;`;
  assert.deepEqual(sentenciasSinWhere(cuerpo), []);
});

test("un WHERE dentro de una subconsulta no cuenta", () => {
  assert.equal(sentenciasSinWhere("UPDATE s.t SET a=(SELECT 1 FROM s.u WHERE u.id=1);").length, 1);
  assert.equal(sentenciasSinWhere("WITH x AS (UPDATE s.t SET a=1 RETURNING id) SELECT * FROM x WHERE true;").length, 1);
});

test("ignora ON CONFLICT DO UPDATE, FOR UPDATE, eventos de trigger, cadenas y comentarios", () => {
  const cuerpo = `
    INSERT INTO s.t(a) VALUES(1) ON CONFLICT(a) DO UPDATE SET a=excluded.a;
    PERFORM 1 FROM s.t WHERE a=1 FOR UPDATE;
    IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN RETURN NEW; END IF;
    -- UPDATE s.t SET a=1;
    /* DELETE FROM s.t; /* anidado */ UPDATE s.t SET a=1; */
    RAISE NOTICE 'UPDATE s.t SET a=1;';
    RAISE NOTICE E'it\\'s UPDATE s.t SET a=1;';
    GRANT EXECUTE ON FUNCTION s.f() TO service_role;`;
  assert.deepEqual(sentenciasSinWhere(cuerpo), []);
  assert.deepEqual(ejecuciones(cuerpo), { plantillas: [], dinamicas: [] });
  assert.equal(sentenciasSinWhere("RAISE NOTICE E'it\\'s'; UPDATE s.t SET a=1;").length, 1);
});

test("revisa las plantillas literales de EXECUTE", () => {
  assert.deepEqual(sentenciasSinWhere("EXECUTE 'UPDATE s.t SET a=1';"), ["EXECUTE UPDATE s.t SET a=1"]);
  assert.deepEqual(sentenciasSinWhere("EXECUTE format('DELETE FROM %I', 'x');"), ["EXECUTE DELETE FROM x"]);
  assert.deepEqual(sentenciasSinWhere("EXECUTE $q$UPDATE s.t SET a=1$q$ USING v;"), ["EXECUTE UPDATE s.t SET a=1"]);
  assert.deepEqual(sentenciasSinWhere("EXECUTE format('UPDATE %I SET a=%L WHERE id=%1$L', t, v) USING i;"), []);
  assert.deepEqual(sentenciasSinWhere("RETURN QUERY EXECUTE 'DELETE FROM s.t WHERE true RETURNING id';"), []);
});

test("el SQL armado de EXECUTE queda para revision a mano", () => {
  const cuerpo = `
    EXECUTE v_sql;
    EXECUTE 'UPDATE s.t SET a=1' || ' WHERE id=' || v;
    EXECUTE format('UPDATE %I SET a=1 %s', t, filtro);
    EXECUTE format('UPDATE ' || t || ' SET a=1 WHERE true');`;
  assert.deepEqual(sentenciasSinWhere(cuerpo), []);
  assert.equal(ejecuciones(cuerpo).dinamicas.length, 4);
  const archivo = { nombre: "1.sql", sql: `CREATE FUNCTION s.f() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ${cuerpo} END $$;` };
  assert.equal(dinamicasSinRevisar([archivo]).length, 4);
  assert.deepEqual(dinamicasSinRevisar([archivo], new Set(["s.f/0"])), []);
});

test("cuenta solo la ultima definicion y respeta DROP FUNCTION", () => {
  const mala = "CREATE FUNCTION s.f(a int) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$ BEGIN UPDATE s.t SET a=1; END $$;";
  const buena = "CREATE OR REPLACE FUNCTION s.f(p int) RETURNS void LANGUAGE plpgsql AS $fn$ BEGIN UPDATE s.t SET a=1 WHERE true; END $fn$;";
  const otraAridad = "CREATE OR REPLACE FUNCTION s.f(a int, b int) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;";
  const conSalida = "CREATE OR REPLACE FUNCTION s.f(a int, OUT r int) LANGUAGE sql AS $$ SELECT 1 $$;";
  const archivo = (nombre, sql) => ({ nombre, sql });
  assert.equal(violaciones([archivo("1.sql", mala), archivo("2.sql", buena)]).length, 0);
  assert.equal(violaciones([archivo("1.sql", buena), archivo("2.sql", mala)]).length, 1);
  assert.equal(violaciones([archivo("1.sql", mala), archivo("2.sql", "DROP FUNCTION IF EXISTS s.f(int);")]).length, 0);
  assert.equal(violaciones([archivo("1.sql", mala), archivo("2.sql", "DROP FUNCTION s.otra(), s.f;")]).length, 0);
  assert.equal(violaciones([archivo("1.sql", mala), archivo("2.sql", otraAridad)]).length, 1);
  assert.equal(violaciones([archivo("1.sql", mala), archivo("2.sql", conSalida)]).length, 0);
});

test("ninguna funcion vigente de supabase/migrations hace UPDATE o DELETE sin WHERE", () => {
  const archivos = migracionesDelRepo();
  const { vigentes, sinCuerpo } = funcionesVigentes(archivos);
  assert.ok(vigentes.size > 200, `solo se leyeron ${vigentes.size} funciones: el lector se rompio`);
  assert.deepEqual(sinCuerpo, [], "Funciones con BEGIN ATOMIC: este guard no las sabe leer; extiendelo.");
  assert.deepEqual(
    violaciones(archivos),
    [],
    "safeupdate (PostgREST) rechaza estos UPDATE o DELETE con 21000. Ponles un WHERE; si de verdad son toda la tabla, WHERE true.",
  );
  assert.deepEqual(
    dinamicasSinRevisar(archivos),
    [],
    "SQL dinamico que este guard no puede leer. Comprueba a mano que no arme un UPDATE o DELETE sin WHERE y anota la funcion en EXECUTE_REVISADOS.",
  );
});

test("habria atrapado revocar_publicaciones de 20261202120000", () => {
  const previas = migracionesDelRepo().filter((a) => a.nombre < "20261214004000");
  assert.deepEqual(
    violaciones(previas).map((v) => v.replace(/ \(.*?\): /, ": ")),
    [
      "metricas_privadas.revocar_publicaciones/0: UPDATE metricas_privadas.publicaciones_cerradas SET revocada=true,contenido=NULL",
      "metricas_privadas.revocar_publicaciones/0: UPDATE metricas_privadas.configuracion SET panel=false",
    ],
  );
});

test("lee la revocar_publicaciones vigente y ya trae WHERE", () => {
  const { vigentes } = funcionesVigentes(migracionesDelRepo());
  const actual = vigentes.get("metricas_privadas.revocar_publicaciones/0");
  assert.ok(actual, "no se encontro metricas_privadas.revocar_publicaciones()");
  assert.ok(actual.archivo >= "20261214004000", `la vigente sale de ${actual.archivo}`);
  assert.match(actual.cuerpo, /UPDATE metricas_privadas\.publicaciones_cerradas/);
  assert.match(actual.cuerpo, /UPDATE metricas_privadas\.configuracion/);
  assert.deepEqual(sentenciasSinWhere(actual.cuerpo), []);
});
