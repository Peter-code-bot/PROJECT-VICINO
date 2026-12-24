// Decide que recordatorios de citas tocan ahora. Sin imports ni red: index.ts
// lee las citas, pregunta aqui y escribe lo que salga.
//
// Las citas guardan fecha y hora de Puebla (siempre UTC-6, sin horario de
// verano) y la funcion corre en UTC. Gemela de
// apps/web/lib/comunidades/eventos/hora-puebla.ts: esta funcion se despliega
// sola y no puede importar de apps/web.
const DESFASE_PUEBLA_H = 6;
const MS_MINUTO = 60_000;
const MS_HORA = 60 * MS_MINUTO;
const MS_DIA = 24 * MS_HORA;

// Los recordatorios suenan en el telefono: el de un dia antes solo sale entre
// estas dos horas de Puebla.
const ABRE = 8 * MS_HORA;
const CIERRA = 22 * MS_HORA;

// El de una hora antes sale en la corrida del cron que cae de 75 a 45 minutos antes
// de la cita. Si esa no pudo, media hora despues hay otra: la de repaso.
const UNA_HORA = { desde: 75 * MS_MINUTO, repaso: 45 * MS_MINUTO, hasta: 15 * MS_MINUTO };

const FECHA_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** "16:00" o "16:00:00", como llega un `time` de Postgres. */
const HORA_RE = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

interface Publicacion {
  titulo?: string | null;
}

export interface Cita {
  id: string;
  buyer_id: string;
  seller_id: string;
  appointment_date: string;
  appointment_start: string | null;
  products_services: Publicacion | Publicacion[] | null;
}

export interface Aviso {
  user_id: string;
  tipo: "recordatorio_cita_1d" | "recordatorio_cita_1h";
  titulo: string;
  mensaje: string;
  data: { appointment_id: string };
}

/** Lo que toca enviar de una cita, y la bandera que evita repetirlo. */
export interface Recordatorio {
  cita: string;
  marca: "reminder_1d_sent" | "reminder_1h_sent";
  /** Ya hubo una corrida para este aviso: solo sale si consta que aquella no lo dejo. */
  repaso: boolean;
  avisos: Aviso[];
}

/** Que dia es hoy y cual es manana en Puebla, como "YYYY-MM-DD". */
export function fechasEnPuebla(ahora: Date): { hoy: string; manana: string } {
  const enPuebla = ahora.getTime() - DESFASE_PUEBLA_H * MS_HORA;
  const fecha = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  return { hoy: fecha(enPuebla), manana: fecha(enPuebla + MS_DIA) };
}

/** Instante (ms) en que empieza la cita; null si su fecha o su hora no se entienden. */
function inicioDeLaCita(cita: Cita): number | null {
  const f = FECHA_RE.exec(cita.appointment_date);
  const h = HORA_RE.exec(cita.appointment_start ?? "");
  if (!f || !h) return null;
  const [hora, minuto] = [Number(h[1]), Number(h[2])];
  if (hora > 23 || minuto > 59) return null;
  return Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]), hora + DESFASE_PUEBLA_H, minuto);
}

/** Si la cita empieza dentro de [desde, hasta) ms contados desde ahora. */
function empiezaEntre(cita: Cita, ahora: Date, desde: number, hasta: number): boolean {
  const inicio = inicioDeLaCita(cita);
  if (inicio === null) return false;
  const falta = inicio - ahora.getTime();
  return falta >= desde && falta < hasta;
}

/** Que hora es en Puebla, en ms desde que empezo el dia. */
const horaEnPuebla = (ms: number): number => (ms - DESFASE_PUEBLA_H * MS_HORA) % MS_DIA;

/**
 * El aviso de un dia antes sale la vispera a la hora de la cita, de una hora
 * antes a una despues. El de una cita de madrugada espera a que abra, y el de
 * una de noche se adelanta para salir antes de que cierre. Los topes van una
 * hora hacia adentro para que quepa la ventana entera: cuatro corridas del cron
 * para cualquier cita.
 */
function tocaUnDiaAntes(cita: Cita, ahora: Date): boolean {
  const inicio = inicioDeLaCita(cita);
  if (inicio === null || cita.appointment_date !== fechasEnPuebla(ahora).manana) return false;
  const reloj = horaEnPuebla(ahora.getTime());
  const aviso = Math.min(Math.max(horaEnPuebla(inicio), ABRE + MS_HORA), CIERRA - MS_HORA);
  return reloj >= ABRE && reloj < CIERRA && reloj > aviso - MS_HORA && reloj <= aviso + MS_HORA;
}

/** El mismo aviso para quien compra y para quien vende. */
function avisosDe(cita: Cita, aviso: Pick<Aviso, "tipo" | "titulo" | "mensaje">): Aviso[] {
  return [cita.buyer_id, cita.seller_id].map((user_id) => ({
    user_id,
    ...aviso,
    data: { appointment_id: cita.id },
  }));
}

function tituloDe(cita: Cita): string {
  const publicacion = Array.isArray(cita.products_services) ? cita.products_services[0] : cita.products_services;
  return publicacion?.titulo ?? "Servicio";
}

const horaDe = (cita: Cita): string => (cita.appointment_start ?? "").slice(0, 5);

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

/** "martes 22". El aviso puede leerse tarde, y entonces «mañana» solo seria otro dia. */
function diaDe(cita: Cita): string {
  const fecha = new Date(`${cita.appointment_date}T00:00:00Z`);
  return `${DIAS[fecha.getUTCDay()]} ${fecha.getUTCDate()}`;
}

/**
 * `para1d` y `para1h` son las citas confirmadas que aun no tienen ese aviso.
 * - 1 dia: es manana en Puebla y toca avisar a esta hora (tocaUnDiaAntes).
 * - 1 hora: empieza dentro de 15 a 75 minutos (UNA_HORA). El de repaso no dice
 *   «en 1 hora», porque ya falta menos.
 */
export function recordatoriosPorEnviar(
  citas: { para1d: Cita[]; para1h: Cita[] },
  ahora: Date,
): Recordatorio[] {
  const de1d = citas.para1d.filter((cita) => tocaUnDiaAntes(cita, ahora));
  const de1h = citas.para1h.filter((cita) => empiezaEntre(cita, ahora, UNA_HORA.hasta, UNA_HORA.desde));

  return [
    ...de1d.map((cita): Recordatorio => ({
      cita: cita.id,
      marca: "reminder_1d_sent",
      repaso: false,
      avisos: avisosDe(cita, {
        tipo: "recordatorio_cita_1d",
        titulo: "Cita mañana",
        mensaje: `Recordatorio: "${tituloDe(cita)}" mañana, ${diaDe(cita)}, a las ${horaDe(cita)}`,
      }),
    })),
    ...de1h.map((cita): Recordatorio => {
      const repaso = empiezaEntre(cita, ahora, UNA_HORA.hasta, UNA_HORA.repaso);
      const cuando = repaso ? "en menos de 1 hora" : "en 1 hora";
      return {
        cita: cita.id,
        marca: "reminder_1h_sent",
        repaso,
        avisos: avisosDe(cita, {
          tipo: "recordatorio_cita_1h",
          titulo: `Cita ${cuando}`,
          mensaje: `Tu cita "${tituloDe(cita)}" es ${cuando} (${horaDe(cita)})`,
        }),
      };
    }),
  ];
}
