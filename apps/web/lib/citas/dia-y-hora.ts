/** "2026-12-24" y "16:00", que ya son hora de Puebla, como los dicen los avisos: "24/12 a las 4:00 PM". */
export function diaYHora(fecha: string, hora: string): string {
  const [, mes, dia] = fecha.split("-");
  const [h = 0, minuto = 0] = hora.split(":").map(Number);
  return `${dia}/${mes} a las ${h % 12 || 12}:${String(minuto).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
