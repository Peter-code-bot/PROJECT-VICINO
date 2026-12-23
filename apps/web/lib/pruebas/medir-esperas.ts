/**
 * Cuenta las esperas seguidas de una pagina de servidor: lo que se pide a la vez
 * es una sola, y lo que se pide cuando ya contesto lo anterior es otra. Sin reloj,
 * para que una maquina lenta no cambie el resultado.
 */
interface Pedida {
  nombre: string;
  contestar: () => void;
}

const VUELTAS_DE_CALMA = 10;
const VUELTAS_SIN_AVANZAR = 1000;

export function medirEsperas() {
  const esperas: string[][] = [];
  let pendientes: Pedida[] = [];

  return {
    /** Cada tanda, con los nombres de lo que se pidio en ella. */
    esperas,
    /** Se llama al pedir algo: no contesta hasta que nadie pide nada mas. */
    pedir: (nombre: string) =>
      new Promise<void>((contestar) => {
        pendientes = [...pendientes, { nombre, contestar }];
      }),
    /** Corre la pagina y va contestando por tandas. */
    async correr<T>(trabajo: Promise<T>): Promise<T> {
      let acabo = false;
      const marcar = () => {
        acabo = true;
      };
      trabajo.then(marcar, marcar);
      for (let ociosas = 0; !acabo; ociosas++) {
        if (ociosas > VUELTAS_SIN_AVANZAR) throw new Error("medirEsperas: la pagina no termina ni pide nada");
        const antes = pendientes.length;
        for (let i = 0; i < VUELTAS_DE_CALMA; i++) await new Promise((seguir) => setImmediate(seguir));
        if (pendientes.length === 0 || pendientes.length !== antes) continue;
        const tanda = pendientes;
        pendientes = [];
        ociosas = 0;
        esperas.push(tanda.map(({ nombre }) => nombre).sort());
        for (const { contestar } of tanda) contestar();
      }
      return trabajo;
    },
  };
}
