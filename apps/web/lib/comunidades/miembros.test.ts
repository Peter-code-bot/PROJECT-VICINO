import assert from "node:assert/strict";
import test from "node:test";
import {
  PAGINA_PADRON,
  filtroPadronDespuesDe,
  puedoSacar,
  siguienteCursorPadron,
  type RolComunidad,
} from "./miembros";

const ROLES: RolComunidad[] = ["owner", "moderator", "member"];

test("quien puede sacar a quien", () => {
  // El dueno saca a miembros y a moderadores, no a si mismo.
  assert.equal(puedoSacar("owner", "member", false), true);
  assert.equal(puedoSacar("owner", "moderator", false), true);
  assert.equal(puedoSacar("owner", "owner", true), false);
  // Un moderador solo saca a miembros: ni a otro moderador ni al dueno.
  assert.equal(puedoSacar("moderator", "member", false), true);
  assert.equal(puedoSacar("moderator", "moderator", false), false);
  assert.equal(puedoSacar("moderator", "owner", false), false);
  assert.equal(puedoSacar("moderator", "moderator", true), false);
  // Un miembro no saca a nadie.
  for (const otro of ROLES) assert.equal(puedoSacar("member", otro, false), false);
});

test("nadie saca al dueno ni se saca a si mismo, sea cual sea el rol", () => {
  for (const mio of ROLES) {
    assert.equal(puedoSacar(mio, "owner", false), false);
    for (const otro of ROLES) assert.equal(puedoSacar(mio, otro, true), false);
  }
});

const fila = (n: number) => ({
  joined_at: `2026-12-0${(n % 9) + 1}T10:00:00.${String(n).padStart(6, "0")}+00:00`,
  user_id: `u-${n}`,
});

test("cursor del padron", () => {
  const llena = Array.from({ length: PAGINA_PADRON }, (_, i) => fila(i));
  // Pagina llena -> el ultimo, con joined_at tal cual (microsegundos incluidos).
  assert.deepEqual(siguienteCursorPadron(llena, PAGINA_PADRON), llena[PAGINA_PADRON - 1]);
  assert.equal(siguienteCursorPadron(llena, PAGINA_PADRON)?.joined_at.endsWith(".000049+00:00"), true);
  // Pagina corta o vacia -> no hay mas.
  assert.equal(siguienteCursorPadron(llena.slice(0, PAGINA_PADRON - 1), PAGINA_PADRON), null);
  assert.equal(siguienteCursorPadron([], PAGINA_PADRON), null);
  // Una pagina de tamano distinto se mide contra su propio tamano.
  assert.deepEqual(siguienteCursorPadron([fila(1), fila(2)], 2), fila(2));
  assert.equal(PAGINA_PADRON, 50);
});

test("el cursor devuelto es una copia: no comparte el objeto de la fila", () => {
  const filas = [fila(1), fila(2)];
  const cursor = siguienteCursorPadron(filas, 2);
  assert.notEqual(cursor, filas[1]);
});

test("filtro keyset: timestamp entre comillas, sin pasar por Date", () => {
  const ts = "2026-12-07T10:15:30.123456+00:00";
  assert.equal(
    filtroPadronDespuesDe({ joined_at: ts, user_id: "abc" }),
    `joined_at.gt."${ts}",and(joined_at.eq."${ts}",user_id.gt."abc")`,
  );
});

test("filtro keyset: escapa comillas y barras invertidas", () => {
  const f = filtroPadronDespuesDe({ joined_at: 'a"b\\c', user_id: "x" });
  assert.equal(f.includes('"a\\"b\\\\c"'), true);
});
