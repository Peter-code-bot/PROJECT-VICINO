# Cron en VICINO — runbook

Trabajos programados con `pg_cron` dentro del proyecto Supabase `oxxdkwywprkfghhbnoto`.
Sin valores ni tokens: este archivo describe dónde viven, no cuáles son.

Comprobado contra la base el 28-dic-2026: 30 trabajos, los 30 activos.

---

## Los trabajos

**Las horas son UTC** (Puebla va seis horas atrás). La migración es la última que programa ese trabajo.

### Los que llaman a una edge function

Los tres mandan `POST` con un tope de 30 s y el secreto de más abajo.

| Job | Horario | Función | Migración |
|---|---|---|---|
| `expire-confirmations-6h` | `0 */6 * * *` | `expire-confirmations` | `20260826061500` |
| `send-appointment-reminders` | `*/30 * * * *` | `send-appointment-reminders` | `20260826061500` |
| `purge-verification-documents-hourly` | `7 * * * *` | `purge-verification-documents` | `20260826061500` |

La ventana del recordatorio de 1 h es de 15–75 min antes de la cita. Con el cron cada 30 min le tocan dos corridas: la suya (45–75) y una de repaso (15–45), que solo lo manda si la primera no lo dejó. Por eso tiene que dispararse **al menos** cada 30 min. La de 1 día es más ancha (23–25 h).

### Avisos y vencimientos, dentro de la base

| Job | Horario | Qué hace | Migración |
|---|---|---|---|
| `expire-purchase-requests` | `*/15 * * * *` | vence las solicitudes que pasaron su plazo | `20260826190000` |
| `recordatorios-de-cliente` | `*/15 * * * *` | el recordatorio que quien vende se puso sobre un cliente | `20261226000100` |
| `recordatorios-de-eventos` | `*/15 * * * *` | los eventos de comunidades que están por empezar | `20261229000200` |
| `ventas-por-confirmar` | `*/15 14-23,0-3 * * *` | avisa de ventas sin confirmar, solo de día en Puebla | `20261227000300` |
| `vencer-conexiones-de-red` | `*/10 * * * *` | cierra las conexiones de redes que se quedaron a medias | `20261228000000` |

### Pagos con tarjeta

Ya corren aunque los pagos estén apagados. El primero llama a la función solo si el Vault tiene `pagos_trabajador_url` y `pagos_trabajador_secret`.

| Job | Horario | Qué hace | Migración |
|---|---|---|---|
| `pagos-trabajador-1m` | `* * * * *` | llama a la edge function `pagos-trabajador` | `20261217090600` |
| `pagos-revisar-latido-5m` | `*/5 * * * *` | abre una alerta si falta comparar cobros de hace dos días, o si el trabajador calla y hay tiendas habilitadas | `20261217090600` (la función, en `20261231000900`) |

### Limpieza

| Job | Horario | Qué quita | Migración |
|---|---|---|---|
| `purga_community_post_quota` | `17 4 * * *` | cuentas viejas del tope de publicar en comunidades | `20260912200000` |
| `purgar-clics-enlaces-negocio` | `23 4 * * *` | clics a los enlaces del negocio | `20261108120000` |
| `purgar-eventos-webhook-whatsapp` | `41 4 * * *` | avisos recibidos de WhatsApp | `20261217100000` |
| `purgar-estados-huerfanos-whatsapp` | `43 4 * * *` | estados de envío sin su mensaje | `20261217100000` |
| `purgar-mensajes-whatsapp` | `47 4 * * *` | mensajes de WhatsApp vencidos | `20261217100000` |
| `purgar-conversaciones-whatsapp` | `53 4 * * *` | conversaciones de WhatsApp sin mensajes | `20261217100000` |
| `purgar-eventos-webhook-meta` | `49 4 * * *` | avisos recibidos de Instagram y Messenger | `20261222235500` |
| `purgar-mensajes-meta` | `51 4 * * *` | mensajes de Instagram y Messenger vencidos | `20261222235500` |
| `purgar-conversaciones-meta` | `57 4 * * *` | conversaciones de Instagram y Messenger sin mensajes | `20261222235500` |
| `limpiar-mis-redes` | `*/5 9 * * *` | lo de las redes que una tienda ya desconectó | `20261231001100` |
| `vicino-purgar-metricas-comportamiento` | `23 * * * *` | métricas de comportamiento | `20261202120000` |
| `vicino-purgar-presencia-panel` | `17 * * * *` | presencia que enseña el panel | `20261214190000` |
| `vicino-purgar-activacion-panel` | `32 * * * *` | activación que enseña el panel | `20261215120000` |
| `vicino-purgar-recorrido-compra` | `31 * * * *` | recorrido de compra | `20261215130000` |
| `vicino-purgar-interacciones-panel` | `47 * * * *` | interacciones por sesión | `20261215170000` |
| `vicino-purgar-visitas-diarias` | `27 * * * *` | visitas por día | `20261222150000` |

### Vigilancia

| Job | Horario | Qué hace | Migración |
|---|---|---|---|
| `vicino-guardar-respuestas-que-fallaron` | `13 * * * *` | copia a `vigilancia_privada.respuestas_por_hora` lo que falló en `net._http_response` | `20261231001200` |
| `vicino-certificar-activacion-panel` | `37 * * * *` | cierra el día de «Activación» cuando sus cuentas cuadran | `20261221210000` |
| `vicino-contar-medios-de-eliminadas` | `53 10 * * *` | cuenta los archivos de publicaciones eliminadas; no borra | `20261224000000` |
| `restore-spatial-ref-sys-hourly` | `23 * * * *` | repone la tabla de PostGIS si alguien la toca | `20260826110000` |

**Solo los tres primeros y `pagos-trabajador-1m` hacen HTTP.** Los demás nunca aparecen en `net._http_response`: si buscas uno ahí y no está, no es un fallo.

Las tareas de Vercel (`crons` en `apps/web/vercel.json`) son otra cosa: `recompute-rankings`, `wallet-sync`, `redes-revision` y `whatsapp-latido`.

---

## El secreto

Los tres primeros jobs mandan `Authorization: Bearer <CRON_SECRET>`; el de pagos lleva el suyo, aparte. El `command` del job no lleva el valor: lo pide al Vault **en cada disparo**, por nombre (`cron_secret`), no por id.

### Los dos lados que deben coincidir

```
Supabase Vault  (nombre 'cron_secret')  ──emite──▶  Bearer del request
                                                          │
                                                          ▼
Supabase Edge Functions env (CRON_SECRET) ──valida──▶  200 o 401
```

Si esos dos no coinciden, cada disparo recibe **401**. El vault seguirá teniendo un valor y el job seguirá activo: el síntoma solo se ve en `net._http_response`. Pasó con los recordatorios de cita hasta el 26-ago-2026 (`20260826060000`).

**Vercel es un circuito aparte.** El `CRON_SECRET` de Vercel protege las rutas de `apps/web/app/api/cron/`, que las dispara Vercel Cron, no `pg_cron`. No pasa por el vault ni por estas edge functions. **No hace falta que su valor coincida** con el de aquí.

### Rotarlo

Cambia el vault y las Edge Functions **en la misma ventana**, en cualquier orden: entre un cambio y el otro los disparos devuelven 401 y se reintentan al ciclo siguiente. No hace falta reprogramar los jobs: toman el valor nuevo solos.

---

## Diagnosticar

`pg_net` registra cada respuesta HTTP en `net._http_response` y la borra a las 6 horas. Es la única traza de lo que hacen los jobs, así que cada hora se copia lo que falló a `vigilancia_privada.respuestas_por_hora`, donde dura una semana. La alarma `.github/workflows/fallos-silenciosos.yml` lee las dos.

**`succeeded` en `cron.job_run_details` no dice que la función contestó bien:** `pg_cron` lo anota en cuanto la petición queda en la fila. La respuesta está en `net._http_response`.

**Nunca incluyas la columna `command` de `cron.job` en una salida que vayas a compartir.** Un job creado a mano podría llevar ahí el secreto.

```sql
-- ultimos 20 disparos: status y error
SELECT id, created, status_code, error_msg
FROM net._http_response
ORDER BY created DESC
LIMIT 20;
```

```sql
-- que horas de la ultima semana tuvieron fallas, cuales no se pudieron mirar y en cuales no contesto nadie
-- si desde es mas tarde que anterior, lo de en medio no se guardo y ya se perdio
SELECT desde, hasta, respuestas, fallas, tropiezo, anterior
FROM (
  SELECT *, lag(hasta) OVER (ORDER BY hasta) AS anterior
  FROM vigilancia_privada.respuestas_por_hora
) h
WHERE fallas <> '[]' OR tropiezo IS NOT NULL OR respuestas = 0 OR desde > anterior
ORDER BY hasta DESC;
```

```sql
-- estado de los jobs, sin la columna command
SELECT jobid, jobname, schedule, active
FROM cron.job
ORDER BY jobname;
```

```sql
-- ultima corrida de cada job (LEFT JOIN para ver los que nunca corrieron)
SELECT DISTINCT ON (j.jobid)
       j.jobname, j.active, d.status, d.start_time, d.return_message
FROM cron.job j
LEFT JOIN cron.job_run_details d ON d.jobid = j.jobid
ORDER BY j.jobid, d.start_time DESC NULLS LAST;
```

### Cómo leerlo

| Síntoma | Causa probable |
|---|---|
| `status_code` 401 o 403 | el vault y las Edge Functions no coinciden |
| `status_code` NULL y `error_msg` con contenido | ni siquiera hubo respuesta HTTP: DNS, red, o la función no está desplegada |
| El job existe pero `job_run_details` está vacío | nunca disparó — revisa `active`, y que `pg_cron` esté sobre la base correcta |
| El job no aparece en `cron.job` | nunca se creó, o se creó con otro nombre |
| Nada en `net._http_response` para un job que no hace HTTP | esperado |

Si el secreto falta del vault, el job igual se registra y cada disparo recibe 401 desde la edge function (el check del bearer rechaza la cadena vacía): visible y seguro de depurar.

---

## Antes de tocar nada

1. **No apliques otra vez `20260531000001_pg_cron_schedules.sql`.** Programa los recordatorios con el nombre `send-appointment-reminders-30min`, que ya no se usa: habría dos trabajos y los recordatorios saldrían dos veces. El nombre bueno lo dejó `20260826060000`.
2. Los nombres son la llave de `cron.schedule`: programar uno que ya existe lo reemplaza; con otro nombre, lo duplica.
3. Varias migraciones se saltan el paso de programar si no existe `pg_cron`. En un entorno sin la extensión nadie avisa: comprueba la lista de arriba.

---

*Procedencia: los nombres, los horarios y que estén activos salen de `cron.job` en producción (28-dic-2026, sin leer la columna `command` más que para saber si llama por HTTP). Lo demás, de las migraciones citadas.*
