import assert from "node:assert/strict";
import test from "node:test";
import {
  PAGINA_PADRON,
  aQuienPasarla,
  cambiarRolEnPadron,
  filtroPadronDespuesDe,
  quitarDelPadron,
  unirPadron,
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

test("la comunidad se le puede pasar a cualquiera menos a quien la administra, y salen primero los moderadores", () => {
  const persona = (user_id: string, role: string) => ({ user_id, role, joined_at: "2026-12-01", nombre: user_id, foto: null });
  const lista = [persona("ana", "member"), persona("yo", "owner"), persona("beto", "moderator"), persona("caro", "member"), persona("dani", "moderator")];
  // Entre iguales se respeta el orden del padron: primero quien lleva mas tiempo.
  assert.deepEqual(aQuienPasarla(lista).map((m) => m.user_id), ["beto", "dani", "ana", "caro"]);
  assert.deepEqual(aQuienPasarla([persona("yo", "owner")]), []);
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

const miembro = (id: string, role = "member") => ({
  user_id: id,
  role,
  joined_at: "2026-12-01T10:00:00.000001+00:00",
  nombre: id,
  foto: null,
});

test("padron compartido: quitar y cambiar rol sin mutar la lista original", () => {
  const lista = [miembro("a"), miembro("b"), miembro("c", "moderator")];
  const sin = quitarDelPadron(lista, "b");
  assert.deepEqual(sin.map((m) => m.user_id), ["a", "c"]);
  assert.equal(lista.length, 3);
  const con = cambiarRolEnPadron(lista, "a", "moderator");
  assert.equal(con[0]?.role, "moderator");
  assert.equal(lista[0]?.role, "member");
  assert.equal(con[1], lista[1]);
  // Un id que no esta deja la lista igual.
  assert.deepEqual(cambiarRolEnPadron(lista, "zz", "moderator"), lista);
  assert.deepEqual(quitarDelPadron(lista, "zz"), lista);
});

test("padron compartido: unirPadron no repite a nadie y conserva el orden", () => {
  const unida = unirPadron([miembro("a"), miembro("b")], [miembro("b"), miembro("c")]);
  assert.deepEqual(unida.map((m) => m.user_id), ["a", "b", "c"]);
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
