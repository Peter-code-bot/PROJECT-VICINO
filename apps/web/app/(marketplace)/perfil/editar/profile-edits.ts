import { CAMPOS_TEXTO_ENLACES_NEGOCIO } from "@vicino/shared";

export const personalFields = ["nombre", "bio", "ubicacion", "foto"] as const;
export const sellerFields = ["es_vendedor", "seller_type", "nombre_negocio", "descripcion_negocio", "metodos_pago_aceptados"] as const;
export const contactFields = [...CAMPOS_TEXTO_ENLACES_NEGOCIO, "facebook_messenger"] as const;

export type ProfileField = (typeof personalFields)[number] | (typeof sellerFields)[number];
export type EditField = ProfileField | (typeof contactFields)[number] | "username";
export type EditValues = Partial<Record<EditField, string | boolean | null>>;
export type EditErrors = Partial<Record<EditField, string>>;
export interface ProfileEditResult {
  saved: EditValues;
  fieldErrors: EditErrors;
  error?: string;
}
