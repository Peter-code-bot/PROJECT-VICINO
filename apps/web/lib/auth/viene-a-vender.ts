import { destinoAutenticadoSeguro } from "./destino-seguro";

const A_VENDER = new Set(["/empezar-a-vender", "/vender"]);

/** Si quien crea su cuenta llegó para vender: por vicinomarket.com/vende o porque tocó «Vender». */
export const vieneAVender = (next: unknown): boolean => A_VENDER.has(destinoAutenticadoSeguro(next).split(/[?#]/, 1)[0] ?? "");
