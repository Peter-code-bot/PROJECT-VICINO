import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { clearLocation, readLocation, writeLocation, updateLocationLabel, isValidRadius, nombreDePunto, COOKIE_LOCATION, COOKIE_RADIUS, RECENT_LOCATIONS_KEY, STORAGE_KEY } from "./location-storage";

const prior = { lat: 19.04, lng: -98.2, radius: 10000, name: "Anterior" };
const next = { lat: 19.07238, lng: -98.22414, radius: 25000, name: "Centro", fullName: "Centro, Puebla, México" };
let cookies: Map<string, string>;
let escritas: string[];
let storage: Map<string, string>;
let events: CustomEvent[];
let rejectRadius: boolean;
let blockCookieAccess: boolean;
let rejectMirror: boolean;
let descriptors: Record<string, PropertyDescriptor | undefined>;

beforeEach(() => {
  cookies = new Map([[COOKIE_LOCATION, "19.040,-98.200"], [COOKIE_RADIUS, "10000"]]);
  storage = new Map([[STORAGE_KEY, JSON.stringify(prior)]]);
  events = [];
  escritas = [];
  rejectRadius = blockCookieAccess = rejectMirror = false;
  descriptors = Object.fromEntries(["document", "window", "localStorage"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    get cookie() {
      if (blockCookieAccess) throw new Error("blocked");
      return [...cookies].map(([key, value]) => `${key}=${value}`).join("; ");
    },
    set cookie(value: string) {
      if (blockCookieAccess) throw new Error("blocked");
      escritas.push(value);
      const [pair] = value.split(";");
      const [key, data] = pair!.split("=");
      if (rejectRadius && key === COOKIE_RADIUS && data === "25000") return;
      if (value.includes("max-age=0")) cookies.delete(key!);
      else cookies.set(key!, data!);
    },
  } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { dispatchEvent: (event: CustomEvent) => { events.push(event); } } });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { if (rejectMirror) throw new Error("quota"); storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  } });
});

afterEach(() => {
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("canonical cookies confirm success before one event; repeated Listo emits none", () => {
  assert.equal(writeLocation(next), true);
  assert.equal(cookies.get(COOKIE_LOCATION), "19.072,-98.224");
  assert.equal(cookies.get(COOKIE_RADIUS), "25000");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0]!.detail, { ...next, lat: 19.072, lng: -98.224, accuracy: undefined });
  assert.equal(readLocation()?.fullName, next.fullName);
  assert.equal(writeLocation(next), true);
  assert.equal(events.length, 1);
});

test("a rejected radius cookie rolls back the point and preserves mirror/event/state", () => {
  rejectRadius = true;
  assert.equal(writeLocation(next), false);
  assert.equal(cookies.get(COOKIE_LOCATION), "19.040,-98.200");
  assert.equal(cookies.get(COOKIE_RADIUS), "10000");
  assert.equal(storage.get(STORAGE_KEY), JSON.stringify(prior));
  assert.equal(events.length, 0);
  assert.equal(readLocation()?.name, "Anterior");
});

test("mirror quota failure does not suppress canonical success or refresh event", () => {
  rejectMirror = true;
  assert.equal(writeLocation(next), true);
  assert.equal(events.length, 1);
  assert.equal(readLocation()?.lat, 19.072);
});

test("cookie denial is confirmed failure without event", () => {
  blockCookieAccess = true;
  assert.equal(writeLocation(next), false);
  assert.equal(events.length, 0);
});

test("corrupt radii cannot be persisted, and an existing corrupt cookie is sanitized", () => {
  for (const radius of [NaN, Infinity, -1, 0, 499, 50001]) {
    assert.equal(isValidRadius(radius), false);
    assert.equal(writeLocation({ ...next, radius }), false);
  }
  assert.equal(events.length, 0);
  cookies.set(COOKIE_RADIUS, "10000junk");
  assert.equal(readLocation()?.radius, 10000);
});

test("reading a local mirror without canonical cookie never applies it", () => {
  cookies.clear();
  assert.equal(readLocation(), null);
  assert.equal(cookies.size, 0);
  assert.equal(events.length, 0);
});

test("label enrichment updates only the mirror and label consumers, preserving radius", () => {
  assert.equal(writeLocation(next), true);
  const previousCookies = [...cookies];
  const label = { name: "Dirección GPS", fullName: "Dirección GPS, Puebla" };
  assert.equal(updateLocationLabel(next, label), true);
  assert.deepEqual([...cookies], previousCookies);
  assert.equal(readLocation()?.name, label.name);
  assert.equal(readLocation()?.radius, next.radius);
  assert.equal(events.filter(event => event.type === "vicino_location_updated").length, 1);
  assert.equal(events.filter(event => event.type === "vicino_location_label_updated").length, 1);
  assert.equal(JSON.parse(storage.get(STORAGE_KEY)!).lat, 19.072);
});

/** Los decimales que solo tiene el punto exacto, en el almacenamiento y en las cookies. */
const quedaElExacto = () => /07238|22414/.test(JSON.stringify([...storage, ...cookies]));

test("the phone never keeps the exact point: neither when choosing it nor when naming it", () => {
  assert.equal(writeLocation({ ...next, accuracy: 12 }), true);
  assert.equal(quedaElExacto(), false);
  assert.doesNotMatch(storage.get(STORAGE_KEY)!, /accuracy/);
  assert.equal(updateLocationLabel(next, { name: "Dirección GPS", fullName: "Dirección GPS" }), true);
  assert.equal(quedaElExacto(), false);
  assert.equal(JSON.stringify(events.map(event => event.detail)).includes("07238"), false);
  assert.equal("marca" in readLocation()!, false);
  // El alta llama por sus números, y con más decimales, al punto que se quedó sin dirección.
  assert.equal(writeLocation({ ...next, name: "19.0724, -98.2241", fullName: undefined }), true);
  assert.equal(JSON.parse(storage.get(STORAGE_KEY)!).name, "19.072, -98.224");
});

test("an exact point saved by an earlier version is rounded on read, keeping its name, radius and recents", () => {
  const exacto = { ...next, accuracy: 12 };
  const delMapa = { lat: 19.07238, lng: -98.22414, name: "Punto del mapa (19.0724, -98.2241)", fullName: "Punto del mapa (19.0724, -98.2241)", timestamp: 7 };
  cookies.set(COOKIE_LOCATION, "19.072,-98.224");
  cookies.set(COOKIE_RADIUS, "25000");
  storage.set(STORAGE_KEY, JSON.stringify(exacto));
  storage.set(RECENT_LOCATIONS_KEY, JSON.stringify([{ ...exacto, timestamp: 9 }, delMapa, "basura", null]));
  assert.deepEqual(readLocation(), { ...next, lat: 19.072, lng: -98.224 });
  assert.equal(quedaElExacto(), false);
  assert.deepEqual(JSON.parse(storage.get(RECENT_LOCATIONS_KEY)!), [
    { ...next, lat: 19.072, lng: -98.224, timestamp: 9 },
    { lat: 19.072, lng: -98.224, name: nombreDePunto(19.072, -98.224), fullName: nombreDePunto(19.072, -98.224), timestamp: 7 },
    "basura", null,
  ]);
  assert.doesNotMatch(storage.get(RECENT_LOCATIONS_KEY)!, /0724|2241/);
  assert.doesNotMatch([...storage.values()].join(), /accuracy/);
  // Ya redondeado no se vuelve a escribir: cada escritura avisa a las otras pestañas.
  let escrituras = 0;
  const { localStorage } = globalThis;
  const guardar = localStorage.setItem;
  localStorage.setItem = (llave, valor) => { escrituras += 1; guardar(llave, valor); };
  readLocation();
  assert.equal(escrituras, 0);
});

test("without a cookie the old exact mirror is still rounded, and unreadable data is left alone", () => {
  cookies.clear();
  storage.set(STORAGE_KEY, JSON.stringify(next));
  storage.set(RECENT_LOCATIONS_KEY, "{no es json");
  assert.equal(readLocation(), null);
  assert.equal(quedaElExacto(), false);
  assert.equal(JSON.parse(storage.get(STORAGE_KEY)!).name, next.name);
  assert.equal(storage.get(RECENT_LOCATIONS_KEY), "{no es json");
});

test("a neighbour chosen in another tab keeps its own name", () => {
  assert.equal(writeLocation(next), true);
  // La otra pestaña: mismo punto redondeado, otra marca.
  storage.set(STORAGE_KEY, JSON.stringify({ ...JSON.parse(storage.get(STORAGE_KEY)!), name: "Vecino", marca: "otra" }));
  assert.equal(updateLocationLabel(next, { name: "Antigua", fullName: "Antigua" }), false);
  assert.equal(readLocation()?.name, "Vecino");
});

test("removing the location leaves neither cookies nor mirror, tells the screen once, and says whether it worked", () => {
  assert.equal(writeLocation(next), true);
  events.length = 0;
  assert.equal(clearLocation(), true);
  assert.equal(cookies.size, 0);
  assert.equal(storage.has(STORAGE_KEY), false);
  assert.equal(readLocation(), null);
  assert.deepEqual(events.map(event => [event.type, event.detail]), [["vicino_location_updated", null]]);
  // Una dirección que llega tarde ya no nombra nada.
  assert.equal(updateLocationLabel(next, { name: "Tarde", fullName: "Tarde" }), false);
  blockCookieAccess = true;
  assert.equal(clearLocation(), false);
  assert.equal(events.length, 1);
});

for (const [protocol, segura] of [["https:", true], ["http:", false]] as const) {
  test(`over ${protocol} the zone cookies ${segura ? "always" : "never"} carry Secure: writing, restoring and removing`, () => {
    Object.defineProperty(globalThis, "location", { configurable: true, value: { protocol } });
    try {
      assert.equal(writeLocation(next), true);
      rejectRadius = true;
      assert.equal(writeLocation({ ...next, radius: 5000 }), true);
      assert.equal(writeLocation(next), false);
      assert.equal(clearLocation(), true);
      assert.equal(escritas.length, 10);
      assert.deepEqual(escritas.map((cookie) => /; Secure$/.test(cookie)), escritas.map(() => segura));
    } finally { Reflect.deleteProperty(globalThis, "location"); }
  });
}

test("late labels cannot replace another point, including a newer point in the same grid", () => {
  assert.equal(writeLocation(next), true);
  const replacement = { ...next, lat: next.lat + 0.00001, name: "Elección más reciente" };
  assert.equal(writeLocation(replacement), true);
  assert.equal(updateLocationLabel(next, { name: "Antigua", fullName: "Antigua" }), false);
  assert.equal(updateLocationLabel(prior, { name: "Antigua", fullName: "Antigua" }), false);
  assert.equal(readLocation()?.name, replacement.name);
  assert.equal(events.filter(event => event.type === "vicino_location_label_updated").length, 0);
});

test("blocked metadata storage never undoes the confirmed point or emits a label event", () => {
  assert.equal(writeLocation(next), true);
  rejectMirror = true;
  assert.equal(updateLocationLabel(next, { name: "Dirección GPS", fullName: "Dirección GPS" }), false);
  assert.equal(readLocation()?.name, next.name);
  assert.equal(events.length, 1);
});
