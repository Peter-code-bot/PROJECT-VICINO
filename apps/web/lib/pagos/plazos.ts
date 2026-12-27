/**
 * Los plazos y los topes de Pago al recibir, como se le dicen a la gente. Los aplica la base: la prueba de al lado los
 * compara con la ultima version de cada funcion, para que un cambio alla no deje a la ayuda prometiendo lo de antes.
 */
export const PLAZOS_DE_PAGO = {
  apartar: "12 horas",
  apartarPerecedero: "30 minutos",
  codigo: "60 minutos",
  entrega: "72 horas",
  /** Quien vende tiene lo mismo para contestar. */
  reclamar: "24 horas",
  reclamarPerecedero: "2 horas",
  borrarMiCuenta: "120 días",
} as const;

/** Lo que lleva los plazos cortos: las categorias con clase_plazo 'comida'. */
export const PERECEDEROS = "comida, despensa o flores";

export const TOPES_DE_PAGO = {
  minimo: "$10",
  maximo: "$1,500",
  primerasVentas: 5,
  maximoPrimerasVentas: "$500",
  semanaDelVendedor: "$5,000",
  digitosDelCodigo: 6,
  fotosDelReclamo: 3,
} as const;
