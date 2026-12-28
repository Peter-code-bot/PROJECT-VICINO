# Qué hacer si se filtra una clave

Procedimiento general. Este repositorio es público, así que aquí no va dónde está guardada cada clave ni qué
pasó en cada incidente: eso está en el registro privado del equipo, junto con el inventario de quién usa cada
una. El incidente de 2026 con las claves antiguas de la base está **cerrado en producción desde el
22-nov-2026**: se apagaron y se revocó el secreto que las firmaba.

## Las reglas

1. **Una clave filtrada se cambia; no se esconde.** Borrar el archivo, limpiar el historial de git o cerrar el
   repositorio no la apaga.
2. **Primero la nueva en todos lados, al final se apaga la vieja.** Al revés, se cae lo que todavía la usa. Con
   el App Secret de Meta no se puede: tiene su propio orden, abajo.
3. **El nombre no dice qué hay adentro.** Antes de dar por migrado un sitio, comprueba qué clase de clave tiene.
   Compara huellas (`sha256`), nunca el valor en pantalla. Ojo: algunos paneles devuelven la huella y no el valor.
4. **Una clave nunca pasa por un chat, un archivo del repo ni la línea de comandos**, porque la terminal guarda
   cada renglón. Se copia de un panel al otro.
5. **Cambiar una variable en Vercel no hace nada hasta volver a publicar.**
6. **Se cierra cuando la vieja contesta que no**, no cuando la nueva funciona. Anota la fecha y quién lo comprobó.

Las apps de Android y iPhone abren vicinomarket.com y no llevan claves del servidor: publicar la web las cubre.

## Claves de la base

1. Saca la lista de quién la usa: la web, las funciones, la base, las tareas programadas y las computadoras del
   equipo. Vuelve a contar cada vez; la lista de la última vez ya no sirve. En el repositorio, la web, el
   proceso de video y los guiones usan un nombre, y las funciones otro:

   ```bash
   git grep -l SUPABASE_SERVICE_ROLE_KEY
   git grep -l SB_SECRET_KEY -- supabase/functions
   ```

2. Crea la nueva y ponla en cada sitio. Lo que se compara entre dos sitios se cambia seguido, sin pausa.
3. Publica otra vez la web y las funciones, y comprueba:

   ```bash
   node scripts/smoke-produccion.mjs
   node scripts/check-fallos-silenciosos.mjs
   ```

   Además, con cuentas de prueba: un mensaje cuyo aviso llegue al teléfono y una baja de cuenta.
4. Apaga la vieja. Si también salió el secreto que firma, se revoca aparte: apagar las claves no lo cambia.
5. Haz una petición con la vieja: tiene que contestar **401**.

## Claves de Meta y de «Mis redes»

Son tres, y cada una protege algo distinto:

| Clave | Para qué sirve | Si se filtra |
|---|---|---|
| `WHATSAPP_APP_SECRET` | Comprobar que un aviso de WhatsApp viene de Meta, y firmar lo que VICINO le pide | Se reinicia en Meta |
| `META_APP_SECRET` | Lo mismo para Instagram y Messenger. Vacía, vale la de WhatsApp | Se reinicia en Meta |
| `REDES_LLAVE_MAESTRA_1`, `_2`… | Cifrar las llaves de las cuentas que conecta cada tienda | Se estrena otra y las tiendas vuelven a conectar |

Si salieron todas: primero el App Secret, que es lo que Meta deja de aceptar; después la maestra; al final, las
tiendas vuelven a conectar.

### El App Secret

VICINO acepta un solo valor a la vez, así que hay unos minutos en los que los avisos se rechazan. Los de
WhatsApp, Meta los vuelve a mandar hasta por 7 días. **Con Instagram y Messenger hay menos margen:** tras una
hora de fallos, Meta deja de avisar de esa cuenta. Termina los pasos 3 y 4 antes de que pase esa hora; si no,
hay que volver a prender los avisos.

1. Mira si las dos variables son de la misma app de Meta. Si lo son, se cambian las dos; si hay dos apps, solo
   la que salió.
2. Ten abiertos todos los sitios donde va. **La firma se comprueba dos veces, en la web y en la base, con el
   mismo valor.** Elige una hora de poco uso, lejos de la revisión diaria de cuentas (11:15 UTC, 5:15 en Puebla).
3. En Meta: **Configuración de la app → Básica → Clave secreta → Restablecer**.
4. Pega la nueva en todos los sitios, seguido, y **vuelve a publicar la web**.
5. Comprueba: un mensaje de prueba entra a la bandeja y la respuesta llega. Mira cómo queda Sentry:

   | Qué se ve | Qué falta |
   |---|---|
   | 503 | La web o la base no tienen el valor |
   | 401, con aviso de «secretos distintos» | La web y la base no tienen el mismo |
   | 401, sin aviso | La web sigue con el viejo, o no se volvió a publicar |

6. En «Mis redes», comprueba que las cuentas conectadas siguen bien. No des por hecho que Meta conserva los
   permisos después de restablecer.

Cambiar el App Secret **no toca lo cifrado**: las llaves de las tiendas siguen abriendo.

### La clave maestra

Cada llave guardada dice con qué clave maestra se cifró, y por eso pueden convivir dos. **La que ya se usó no se
cambia ni se quita:** lo cifrado con ella dejaría de abrir.

1. Crea otra (`openssl rand -base64 32`) y agrégala como `REDES_LLAVE_MAESTRA_2`. Publica. Todavía no cifra nada.
2. Cuando esa publicación ya esté en vivo, pon `REDES_LLAVE_MAESTRA_ACTIVA` en `2` y publica **otra vez**. Van
   por separado porque la publicación anterior sigue viva un rato y tiene que poder abrir lo que cifre la nueva.
3. Lo nuevo ya sale con la 2. Lo de antes lo vuelve a cifrar la revisión diaria (`/api/cron/redes-revision`),
   conforme le toca a cada cuenta. Pide que esté encendida «Mis redes» o alguna de las bandejas; con todo
   apagado no revisa nada.
4. Repite hasta que esa revisión conteste `porRecifrar: 0` varios días seguidos. Cuenta solo las que tocaban ese
   día, y son 200 como mucho. `pendientes` puede quedarse arriba de cero por otra cosa: son las cuentas de las
   que Meta no contestó.
5. **Volver a cifrar no protege lo que alguien ya copió.** Si la clave maestra se filtró, cada tienda tiene que
   desconectar su cuenta y volver a conectarla, para que Meta le dé una llave nueva.
6. Deja la 1 puesta. Quitarla no protege nada, y haría falta si se recupera un respaldo de antes del cambio.

Si una clave maestra se **pierde** sin filtrarse, lo cifrado con ella no se recupera: se estrena otra y las
tiendas vuelven a conectar.

## Al terminar

- [ ] La vieja contesta 401, o Meta ya no la acepta.
- [ ] Los avisos al teléfono y los mensajes de prueba llegan.
- [ ] Sentry, un día después, no trae errores nuevos de permisos.
- [ ] El inventario privado dice la fecha, qué se cambió y quién lo comprobó.
- [ ] Si alguien pudo haber leído datos de personas, se avisa a quien ve lo legal ese mismo día.
