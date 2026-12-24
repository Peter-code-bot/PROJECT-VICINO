import assert from "node:assert/strict";
import test from "node:test";
import { MENSAJE_GENERICO, traducirErrorComunidad } from "./errores";

// Lo que contesta supabase-js cuando entre nuestro servidor y la base algo se corta, y lo que escribe
// el motor con los codigos que tambien usan las funciones de comunidades.
for (const [error, visto] of [
  [{ code: "", message: "TypeError: fetch failed" }, MENSAJE_GENERICO],
  [{ message: "upstream request timeout" }, MENSAJE_GENERICO],
  [{ message: "<html><body>504 Gateway Time-out</body></html>" }, MENSAJE_GENERICO],
  [{ code: "57014", message: "canceling statement due to statement timeout" }, "La operación tardó demasiado. Intenta de nuevo."],
  [{ code: "PGRST203", message: "Could not choose the best candidate function" }, "Esta función todavía no está disponible. Intenta más tarde."],
  [{ code: "42501", message: "forbidden: requiere admin o moderator" }, "No tienes permiso para hacer eso."],
  [{ code: "PT409", message: "conflict" }, "Alguien cambió esto mientras tanto. Vuelve a abrirlo."],
] as const) {
  test(`nadie lee «${error.message}»`, () => {
    assert.equal(traducirErrorComunidad(error), visto);
  });
}

for (const [message, visto] of [
  ["Faltan datos.", "Faltan datos."],
  ["Llegaste al limite de 10 publicaciones en 24 horas.", "Llegaste al límite de 10 publicaciones en 24 horas."],
  ["Puedes adjuntar hasta 4 imagenes.", "Puedes adjuntar hasta 4 imágenes."],
] as const) {
  test(`se respeta «${visto}»`, () => {
    assert.equal(traducirErrorComunidad({ code: "22023", message }), visto);
    assert.equal(traducirErrorComunidad(visto), visto, "un texto que la accion ya tradujo pasa igual");
  });
}
