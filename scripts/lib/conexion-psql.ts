/**
 * Una sesion de psql con la forma de PGlite (exec y query), para probar lo que pasa a la vez en un PostgreSQL de verdad:
 * PGlite tiene una sola conexion y no puede ver quien espera a quien.
 *
 * El servidor y la base salen de las variables PG*.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { setTimeout as pausa } from "node:timers/promises";
import type { Base } from "./pglite-redes";

const BIEN = "00000";

/** Corre un guion entero. Si algo falla se detiene ahi y lo dice. */
export function correrGuion(sql: string): void {
  const { error, status, stderr } = spawnSync("psql", ["-qX", "-v", "ON_ERROR_STOP=1", "-o", "/dev/null", "-f", "-"], {
    input: sql, encoding: "utf8", env: { ...process.env, PGCLIENTENCODING: "UTF8" },
  });
  if (error) throw error;
  assert.equal(status, 0, stderr);
}

/** Un valor como literal de SQL. El tipo se lo pone la columna o el parametro que lo recibe. */
function literal(valor: unknown): string {
  if (valor === null || valor === undefined) return "null";
  const texto = Array.isArray(valor) ? `{${valor.map((uno) => JSON.stringify(uno)).join(",")}}` : String(valor);
  return `'${texto.replaceAll("'", "''")}'`;
}

export class Conexion implements Base {
  private readonly psql: ChildProcessByStdio<Writable, Readable, null>;
  private readonly lineas: AsyncIterator<string>;
  private alto: { avisar: () => void; puerta: Promise<void> } | null = null;

  constructor(readonly nombre: string) {
    this.psql = spawn("psql", ["-qAtX"], {
      env: { ...process.env, PGCLIENTENCODING: "UTF8", PGAPPNAME: nombre, PGOPTIONS: "-c statement_timeout=20000" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.lineas = createInterface({ input: this.psql.stdout })[Symbol.asyncIterator]();
  }

  /** Si lo que se pide espera un candado, la promesa espera con ello. */
  private async pedir(sql: string): Promise<string[]> {
    this.psql.stdin.write(`${sql}\n;\n\\echo FIN :SQLSTATE :LAST_ERROR_MESSAGE\n`);
    const respuesta: string[] = [];
    for (;;) {
      const { value, done } = await this.lineas.next();
      if (done) throw new Error(`${this.nombre} se desconecto`);
      const fin = /^FIN (\w{5}) ?(.*)$/.exec(value);
      if (!fin) respuesta.push(value);
      else if (fin[1] === BIEN) return respuesta;
      else throw Object.assign(new Error(fin[2]), { code: fin[1] });
    }
  }

  async query<T>(sql: string, valores: unknown[] = []): Promise<{ rows: T[] }> {
    const armada = sql.replace(/\$(\d+)/g, (_, n: string) => literal(valores[Number(n) - 1]));
    if (!/^\s*select\b/i.test(armada)) {
      await this.pedir(armada);
      return { rows: [] };
    }
    const [filas] = await this.pedir(`select coalesce(jsonb_agg(t), '[]') from (${armada}) t`);
    return { rows: JSON.parse(filas!) as T[] };
  }

  async exec(sql: string): Promise<void> {
    const alto = sql === "commit" ? this.alto : null;
    if (alto) {
      this.alto = null;
      alto.avisar();
      await alto.puerta;
    }
    await this.pedir(sql);
  }

  /** La proxima transaccion hace todo lo suyo y se detiene justo antes de guardar, hasta que la suelten. */
  detener(): { lista: Promise<void>; soltar: () => void } {
    let avisar!: () => void;
    let soltar!: () => void;
    const lista = new Promise<void>((resolver) => { avisar = resolver; });
    const puerta = new Promise<void>((resolver) => { soltar = resolver; });
    this.alto = { avisar, puerta };
    return { lista, soltar };
  }

  /** Vuelve cuando otra conexion la tiene detenida. Si nadie la detiene, el candado no esta. */
  async esperaAOtra(vigia: Base): Promise<void> {
    for (let vez = 0; vez < 100; vez++) {
      const { rows } = await vigia.query(
        "select pid from pg_stat_activity where application_name = $1 and cardinality(pg_blocking_pids(pid)) > 0", [this.nombre]);
      if (rows.length > 0) return;
      await pausa(50);
    }
    assert.fail(`${this.nombre} no espero a nadie`);
  }

  cerrar(): void {
    this.psql.stdin.end();
  }
}
