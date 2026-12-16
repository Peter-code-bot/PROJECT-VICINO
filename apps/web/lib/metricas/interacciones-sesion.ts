import { z } from "zod";
import { esEventoDeControl, etiquetaDeControl, seccionesDeInteraccion, type EventoDeControl } from "./interacciones-controles";

export const eventosDeSesion = {
  inicio_vista: { pantalla: "Inicio", accion: "Vieron Inicio" },
  inicio_abrir_ficha: { pantalla: "Inicio", accion: "Tocaron una ficha" },
  inicio_guardar: { pantalla: "Inicio", accion: "Tocaron Favoritos" },
  inicio_categoria: { pantalla: "Inicio", accion: "Tocaron una categoría" },
  inicio_ir_siguiendo: { pantalla: "Inicio", accion: "Tocaron Siguiendo" },
  siguiendo_vista: { pantalla: "Siguiendo", accion: "Vieron Siguiendo" },
  siguiendo_abrir_tienda: { pantalla: "Siguiendo", accion: "Tocaron una tienda" },
  siguiendo_abrir_ficha: { pantalla: "Siguiendo", accion: "Tocaron una ficha" },
  siguiendo_ir_inicio: { pantalla: "Siguiendo", accion: "Tocaron Para ti" },
  tienda_vista: { pantalla: "Tienda", accion: "Vieron una tienda" },
  tienda_abrir_ficha: { pantalla: "Tienda", accion: "Tocaron una ficha" },
  tienda_seguir: { pantalla: "Tienda", accion: "Tocaron Seguir o Siguiendo" },
  tienda_contactar: { pantalla: "Tienda", accion: "Tocaron Mensaje o Contactar" },
} as const;

export type EventoDeSesion = keyof typeof eventosDeSesion;
const evento = z.custom<EventoDeSesion>(value => typeof value === "string" && Object.hasOwn(eventosDeSesion, value));
export type EventoDeInteraccion = EventoDeSesion | EventoDeControl;
const eventoAmpliado = z.union([evento, z.custom<EventoDeControl>(esEventoDeControl)]);
const fecha = z.iso.date();
const conteo = z.number().int().nonnegative().nullable();
const conteosDeInteraccion = z.object({ personas: conteo, sesiones: conteo, pulsaciones: conteo });
export type ConteosDeInteraccion = z.infer<typeof conteosDeInteraccion>;

export const interaccionesPanelSchema = z.discriminatedUnion("estado", [
  z.object({ estado: z.literal("sin_medicion") }),
  z.object({ estado: z.literal("cobertura_parcial") }),
  z.object({
    estado: z.literal("disponible"), inicio: fecha, fin: fecha,
    filas: z.array(conteosDeInteraccion.extend({ evento })).max(Object.keys(eventosDeSesion).length),
    pantallas: z.array(conteosDeInteraccion.extend({ pantalla: z.enum(["inicio", "siguiendo", "tienda"]) })).length(3),
  }),
]);

export const sesionesCuentaSchema = z.discriminatedUnion("estado", [
  z.object({ estado: z.literal("sin_autorizacion") }),
  z.object({ estado: z.literal("disponible"), eventos: z.array(z.object({
    sesion_id: z.string().uuid(), evento: eventoAmpliado, ocurrio_en: z.string().datetime({ offset: true }),
    publicacion_id: z.string().uuid().nullable(),
  })).max(150) }),
]);

export const interaccionesSeccionesSchema = z.discriminatedUnion("estado", [
  z.object({ estado: z.literal("sin_medicion") }),
  z.object({ estado: z.literal("recopilando"), desde: z.iso.datetime({ offset: true }) }),
  z.object({
    estado: z.literal("disponible"), desde: fecha, hasta: fecha,
    secciones: z.array(z.object({
      seccion: z.enum(Object.keys(seccionesDeInteraccion) as [keyof typeof seccionesDeInteraccion]),
      personas: conteo,
      filas: z.array(conteosDeInteraccion.extend({
        evento: eventoAmpliado, ultima_hora: z.iso.datetime({ offset: true }).nullable(),
        horas: z.array(z.object({ hora: z.iso.datetime({ offset: true }), pulsaciones: z.number().int().nonnegative() })).max(24).nullish(),
      })),
    })).max(Object.keys(seccionesDeInteraccion).length),
  }),
]);

export type InteraccionesSecciones = z.infer<typeof interaccionesSeccionesSchema> | { estado: "error" };

export function etiquetaDeInteraccion(evento: EventoDeInteraccion) {
  return esEventoDeControl(evento) ? etiquetaDeControl(evento) : eventosDeSesion[evento];
}

export type InteraccionesPanel = z.infer<typeof interaccionesPanelSchema> | { estado: "error" };
export type SesionesCuenta = z.infer<typeof sesionesCuentaSchema>;
export type ConsultaSesiones = { estado: "inicial" | "usuario_invalido" | "requiere_verificacion" | "error" | "sin_autorizacion" | "sin_medicion" }
  | { estado: "disponible"; usuario: string; eventos: Array<Extract<SesionesCuenta, { estado: "disponible" }>["eventos"][number] & { titulo: string | null }> };
