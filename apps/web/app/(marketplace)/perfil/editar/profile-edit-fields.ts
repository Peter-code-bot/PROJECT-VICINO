import { USERNAME_MAX_LENGTH } from "@vicino/shared";
import type { EditField } from "./profile-edits";

export type TextEditField = Exclude<EditField, "foto" | "es_vendedor" | "seller_type" | "metodos_pago_aceptados" | "facebook_messenger">;
type FieldInfo = {
  label: string;
  help?: string;
  placeholder?: string;
  max?: number;
  multiline?: boolean;
  contact?: boolean;
};

export const fieldInfo: Record<TextEditField, FieldInfo> = {
  nombre: { label: "Nombre", help: "Usa el nombre por el que te conocen. Aparece en tu perfil público.", max: 100 },
  username: { label: "ID de usuario", help: "Usa de 3 a 30 caracteres con letras minúsculas (a–z), números o guion bajo (_). Por ejemplo, ana_lopez.", max: USERNAME_MAX_LENGTH },
  bio: { label: "Biografía", help: "Cuéntales un poco de ti a quienes visiten tu perfil.", max: 500, multiline: true },
  ubicacion: { label: "Zona", help: "Se muestra junto a tu nombre. Cada publicación tiene su propia ubicación.", placeholder: "Col. Roma, CDMX", max: 200 },
  nombre_negocio: { label: "Nombre de la tienda", max: 100 },
  descripcion_negocio: { label: "Descripción de la tienda", placeholder: "¿Qué productos o servicios ofreces?", max: 1000, multiline: true },
  whatsapp_numero: { label: "WhatsApp", help: "Selecciona el país y escribe tu número local.", contact: true },
  google_maps_url: { label: "Google Maps", help: "En la ficha de Maps, abre Compartir y copia el enlace.", placeholder: "https://maps.app.goo.gl/…", max: 500, contact: true },
  google_resenas_url: { label: "Reseñas de Google", help: "Copia el enlace de Pedir reseñas en tu Perfil de Negocio de Google.", placeholder: "https://g.page/r/…/review", max: 300, contact: true },
  instagram_usuario: { label: "Instagram", help: "Escribe tu usuario, con o sin @, o pega el enlace de tu perfil.", placeholder: "@mitienda", contact: true },
  facebook_ruta: { label: "Facebook", help: "Pega el enlace de tu página o escribe su usuario. Puedes usar el enlace que genera Compartir en Facebook.", placeholder: "https://www.facebook.com/…", contact: true },
  tiktok_usuario: { label: "TikTok", help: "Escribe tu usuario o pega el enlace de tu perfil.", placeholder: "@mitienda", contact: true },
  youtube_ruta: { label: "YouTube", help: "Escribe el @ de tu canal o pega su enlace.", placeholder: "@micanal", contact: true },
  x_usuario: { label: "X", help: "Escribe tu usuario, con o sin @.", placeholder: "@mitienda", contact: true },
  linkedin_ruta: { label: "LinkedIn", help: "Pega el enlace de tu empresa o perfil.", placeholder: "linkedin.com/company/mi-tienda", contact: true },
  threads_usuario: { label: "Threads", help: "Escribe tu usuario, con o sin @.", placeholder: "@mitienda", contact: true },
  pinterest_usuario: { label: "Pinterest", help: "Escribe tu usuario o pega el enlace de tu perfil.", placeholder: "mitienda", contact: true },
  telegram_usuario: { label: "Telegram", help: "Escribe tu usuario o pega el enlace de tu perfil.", placeholder: "@mitienda", contact: true },
};

export const sections = {
  "datos-personales": { label: "Datos personales", fields: ["nombre", "username", "bio", "ubicacion"] },
  negocio: { label: "Modo Vendedor y negocio", fields: ["nombre_negocio", "descripcion_negocio"] },
  contacto: {
    label: "Contacto y redes sociales",
    fields: [
      "whatsapp_numero", "google_maps_url", "google_resenas_url", "facebook_ruta",
      "instagram_usuario", "tiktok_usuario", "youtube_ruta", "x_usuario", "linkedin_ruta",
      "threads_usuario", "pinterest_usuario", "telegram_usuario",
    ],
  },
} satisfies Record<string, { label: string; fields: TextEditField[] }>;

export type EditSection = keyof typeof sections;
export const sectionKeys = Object.keys(sections) as EditSection[];
export const fieldLabels: Record<EditField, string> = {
  ...Object.fromEntries(Object.entries(fieldInfo).map(([field, info]) => [field, info.label])) as Record<TextEditField, string>,
  foto: "Foto de perfil",
  es_vendedor: "Modo Vendedor",
  seller_type: "Tipo de vendedor",
  metodos_pago_aceptados: "Métodos de pago",
  facebook_messenger: "Messenger",
};
