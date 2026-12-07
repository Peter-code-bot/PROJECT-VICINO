/**
 * Por que fallo el CLI de Supabase, en una linea. Lo usa scripts/gen-types.mjs.
 *
 * El CLI 3.x escribe el error como JSON en la SALIDA ESTANDAR
 * ({"_tag":"Error","error":{"code","message"}}) y deja en stderr solo avisos.
 * Hasta el 6-dic-2026 gen-types.mjs leia la primera linea de stderr: el 401 de
 * un token caducado salia como "Warning: --project-id is deprecated", y el
 * motivo real nunca se imprimia.
 *
 * El CLI podria repetir el token en un error de auth: se tacha, y se recorta la
 * linea para no volcar nada largo.
 */

const ES_AVISO = /^(npm warn|warning\b|target:)/i;

export const motivoDelFallo = (salida, error, token) => {
  let motivo = null;
  try {
    const json = JSON.parse(salida.trim());
    if (json?._tag === 'Error' && json.error?.message) {
      motivo = [json.error.code, json.error.message].filter(Boolean).join(': ');
    }
  } catch {
    // La salida no era el JSON de error: se mira stderr.
  }
  motivo ??= error
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !ES_AVISO.test(l));
  motivo ??= 'sin detalle: el CLI solo dejo avisos; correlo a mano para ver el error';
  return (token ? motivo.split(token).join('***') : motivo).slice(0, 200);
};
