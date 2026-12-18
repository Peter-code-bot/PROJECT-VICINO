import assert from "node:assert/strict";
import test from "node:test";
import {
  hrefProducto,
  juntarComercios,
  siguienteCursorDirectorio,
  textoTotalComercios,
  unirComercios,
  type ComercioLeido,
  type ProductoLeido,
} from "./directorio";

function comercio(n: number): ComercioLeido {
  return {
    user_id: `u${n}`,
    nombre: `Tienda ${n}`,
    nombre_orden: `tienda ${n}`,
    foto: null as unknown as string,
    categoria_negocio: "comida",
    trust_level: "nuevo",
  };
}

function producto(creador: string, n: number, extra: Partial<ProductoLeido> = {}): ProductoLeido {
  return {
    id: `${creador}-p${n}`,
    creador_id: creador,
    titulo: `Producto ${n}`,
    precio: 100 + n,
    modo_precio: "precio",
    imagen_principal: null as unknown as string,
    categoria: "comida",
    categoria_slug: "comida",
    slug: `producto-${n}`,
    ...extra,
  };
}

test("el cursor sale solo con la pagina llena, de la ultima fila", () => {
  assert.equal(siguienteCursorDirectorio([comercio(1), comercio(2)], 3), null);
  assert.equal(siguienteCursorDirectorio([], 3), null);
  assert.deepEqual(siguienteCursorDirectorio([comercio(1), comercio(2), comercio(3)], 3), {
    nombreOrden: "tienda 3",
    userId: "u3",
  });
  assert.equal(siguienteCursorDirectorio(Array.from({ length: 29 }, (_, i) => comercio(i))), null);
  assert.ok(siguienteCursorDirectorio(Array.from({ length: 30 }, (_, i) => comercio(i))));
});

test("la ruta de la publicacion usa la categoria principal y escapa", () => {
  assert.equal(hrefProducto({ categoria: "comida", categoria_slug: "postres", slug: "pay" }), "/postres/pay");
  assert.equal(hrefProducto({ categoria: "comida", categoria_slug: null as unknown as string, slug: "pay" }), "/comida/pay");
  assert.equal(hrefProducto({ categoria: "comida", categoria_slug: "comida", slug: "a b/c" }), "/comida/a%20b%2Fc");
  assert.equal(hrefProducto({ categoria: "comida", categoria_slug: "comida", slug: null as unknown as string }), null);
  assert.equal(hrefProducto({ categoria: "", categoria_slug: "", slug: "x" }), null);
});

test("juntar respeta el orden de la pagina, el tope por comercio e ignora ajenos", () => {
  const juntos = juntarComercios(
    [comercio(2), comercio(1)],
    [
      producto("u1", 1),
      producto("u1", 2),
      producto("u1", 3),
      producto("u1", 4),
      producto("u9", 1),
      producto("u2", 1, { precio: null as unknown as number }),
    ],
    3,
  );
  assert.deepEqual(
    juntos.map((c) => c.userId),
    ["u2", "u1"],
  );
  assert.deepEqual(
    juntos[1]!.productos.map((p) => p.id),
    ["u1-p1", "u1-p2", "u1-p3"],
  );
  assert.equal(juntos[0]!.productos[0]!.precio, null);
  assert.equal(juntos[1]!.productos[0]!.href, "/comida/producto-1");
  assert.deepEqual(juntarComercios([comercio(5)], [])[0]!.productos, []);
});

test("unir no repite a nadie y conserva el orden", () => {
  const a = juntarComercios([comercio(1), comercio(2)], []);
  const b = juntarComercios([comercio(2), comercio(3)], []);
  assert.deepEqual(
    unirComercios(a, b).map((c) => c.userId),
    ["u1", "u2", "u3"],
  );
});

test("el total en palabras", () => {
  assert.equal(textoTotalComercios(1), "1 comercio");
  assert.equal(textoTotalComercios(0), "0 comercios");
  assert.equal(textoTotalComercios(412), "412 comercios");
});
