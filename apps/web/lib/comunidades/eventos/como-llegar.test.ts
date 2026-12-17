import assert from "node:assert/strict";
import test from "node:test";
import { enlaceComoLlegar } from "./como-llegar";

test("como llegar con y sin coordenadas", () => {
  assert.equal(
    enlaceComoLlegar({ lat: 19.04, lng: -98.2, nombre: "Parque", direccion: "Calle 1" }),
    "https://www.google.com/maps/dir/?api=1&destination=19.04,-98.2",
  );
  assert.equal(
    enlaceComoLlegar({ lat: null, lng: null, nombre: "Parque Juárez", direccion: "Av. 5 #3, Puebla" }),
    "https://www.google.com/maps/dir/?api=1&destination=Parque%20Ju%C3%A1rez%2C%20Av.%205%20%233%2C%20Puebla",
  );
  assert.equal(
    enlaceComoLlegar({ lat: null, lng: null, nombre: "Parque", direccion: null }),
    "https://www.google.com/maps/dir/?api=1&destination=Parque",
  );
  // Solo una coordenada no basta.
  assert.equal(
    enlaceComoLlegar({ lat: 19.04, lng: null, nombre: "Parque", direccion: null }),
    "https://www.google.com/maps/dir/?api=1&destination=Parque",
  );
});
