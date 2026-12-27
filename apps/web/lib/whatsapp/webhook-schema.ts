import { z } from "zod";

/**
 * Forma minima que debe tener un aviso de Meta para molestar a la base. El
 * desglose de verdad (entry/changes/value/messages/statuses) lo hace el RPC
 * ingerir_webhook_whatsapp campo por campo; aqui solo se descarta lo que ni
 * siquiera parece un webhook de Graph API. `looseObject` deja pasar las
 * claves que Meta agregue despues.
 */
export const cuerpoWebhookMetaSchema = z.looseObject({
  object: z.string().min(1).max(64),
  // Meta agrupa hasta 1000 cambios por aviso.
  entry: z.array(z.looseObject({})).max(1000).optional(),
});

export type CuerpoWebhookMeta = z.infer<typeof cuerpoWebhookMetaSchema>;

/**
 * El de WhatsApp. Un aviso junta eventos de varias clases y Meta agrega campos
 * nuevos: lo que no se conoce, venga como venga, no puede tirar a los demas.
 * Por eso `entry` no se mira por dentro: el RPC lo cuenta en `ignorados` y sigue.
 */
export const cuerpoWebhookWhatsAppSchema = cuerpoWebhookMetaSchema.extend({
  entry: z.array(z.unknown()).max(1000).optional(),
});

export const OBJETO_WHATSAPP = "whatsapp_business_account";

const cuenta = z.number().int().nonnegative();

/** Lo que devuelve el RPC. Se valida porque es lo que se responde a Meta y lo que se mide. */
export const resumenIngestaSchema = z.looseObject({
  duplicado: z.boolean(),
  nuevos: cuenta,
  estados: cuenta,
  sin_canal: cuenta,
  ignorados: cuenta,
  // Los que agrega 20261227000800: lo contestado desde el telefono del negocio, lo
  // editado, lo eliminado y lo que la base no pudo guardar, con el codigo del ultimo.
  ecos: cuenta.optional(),
  editados: cuenta.optional(),
  eliminados: cuenta.optional(),
  fallidos: cuenta.optional(),
  // Desde 20261231000600: los avisos de una cuenta entera que dejaron un número por reconectar.
  desconectados: cuenta.optional(),
  codigo: z.string().max(10).optional(),
});

export type ResumenIngesta = z.infer<typeof resumenIngestaSchema>;
