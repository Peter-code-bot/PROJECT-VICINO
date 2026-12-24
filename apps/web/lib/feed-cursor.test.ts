import assert from "node:assert/strict";
import test from "node:test";
import { makeFeedCursor, parseFeedCursor } from "./feed-cursor";

const uuid = "550e8400-e29b-41d4-a716-446655440000";

test("parseFeedCursor accepts microsecond Z timestamps without normalizing bytes", () => {
  const timestamp = "2026-06-18T10:00:00.123456Z";
  const result = parseFeedCursor(`${timestamp}|${uuid}`);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.cursor.createdAt, timestamp);
  assert.equal(result.cursor.id, uuid);
});

test("parseFeedCursor accepts microsecond +00:00 timestamps without normalizing bytes", () => {
  const timestamp = "2026-06-18T10:00:00.123456+00:00";
  const result = parseFeedCursor(`${timestamp}|${uuid}`);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.cursor.createdAt, timestamp);
  assert.equal(result.cursor.id, uuid);
});

test("parseFeedCursor rejects malformed delimiters, UUIDs, and timezone-less timestamps", () => {
  const invalid = [
    `2026-06-18T10:00:00.123456Z${uuid}`,
    `2026-06-18T10:00:00.123456Z|${uuid}|extra`,
    "2026-06-18T10:00:00.123456Z|not-a-uuid",
    `2026-06-18T10:00:00.123456|${uuid}`,
  ];

  for (const cursor of invalid) {
    assert.deepEqual(parseFeedCursor(cursor), {
      ok: false,
      error: "Cursor invalido",
    });
  }
});

test("el cursor lleva cómo terminó la página: de qué cuenta es la última y cuántas suyas van seguidas", () => {
  const timestamp = "2026-06-18T10:00:00.123456+00:00";
  // Los de una base sembrada a mano no siempre llevan versión: se aceptan igual.
  for (const cuenta of ["7c9e6679-7425-40de-944b-e07fc1f90ae7", "11111111-1111-1111-1111-111111111111"]) {
    for (const seguidas of [1, 2]) {
      const cursor = makeFeedCursor(timestamp, uuid, { cuenta, seguidas });
      assert.deepEqual(parseFeedCursor(cursor), { ok: true, cursor: { createdAt: timestamp, id: uuid, racha: { cuenta, seguidas } } });
    }
  }
  assert.deepEqual(parseFeedCursor(makeFeedCursor(timestamp, uuid)), { ok: true, cursor: { createdAt: timestamp, id: uuid } });
});

test("si esa parte no es una cuenta y un 1 o un 2, el cursor no vale", () => {
  const cuenta = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  for (const final of [cuenta, `${cuenta}|`, `${cuenta}|0`, `${cuenta}|3`, `${cuenta}|2.0`, `${cuenta}|1|1`, "|1", "no-es-una-cuenta|1", `${cuenta},id.gt.0|1`]) {
    assert.deepEqual(parseFeedCursor(`2026-06-18T10:00:00.123456Z|${uuid}|${final}`), { ok: false, error: "Cursor invalido" }, final);
  }
});

test("makeFeedCursor preserves timestamp bytes", () => {
  const timestamp = "2026-06-18T10:00:00.123456+00:00";

  assert.equal(makeFeedCursor(timestamp, uuid), `${timestamp}|${uuid}`);
});
