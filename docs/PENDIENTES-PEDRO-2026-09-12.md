# Lo que necesita tus manos — 12 de septiembre de 2026

Todo lo que Claude no puede hacer por ti porque implica crear cuentas, pegar credenciales o subir a una tienda. Cada punto trae el orden, los comandos y cómo comprobar que quedó.

## 1. Upstash: el freno de peticiones (antes que el SMTP)

> **Cerrado el 4-oct-2026.** Las dos variables están en Vercel y producción frena desde el
> PR #52: ese día la petición 21 a `/auth/callback-server` se rechazó. Desde `6eb060c` el
> build de producción falla si faltan. Lo de abajo queda como registro.

Hoy Vercel **no tiene** `UPSTASH_REDIS_REST_URL` ni `UPSTASH_REDIS_REST_TOKEN` en Production (comprobado con `vercel env ls production` el 12-sep). Sin ellas, todos los limitadores de `apps/web/lib/rate-limit.ts` son un no-op: login, escrituras, búsqueda, reportes, códigos de verificación. Medido el mismo día: 48 de 48 peticiones a `/auth/callback-server` pasaron sin freno (`node scripts/verificar-rate-limit.mjs`).

1. En [console.upstash.com](https://console.upstash.com) crea una base **Redis**, región **us-west-1** (la base y las funciones ya viven en us-west; el Redis se consulta antes de responder). Tipo regional, sin TLS extra: el cliente usa la API REST.
2. Copia **UPSTASH_REDIS_REST_URL** y **UPSTASH_REDIS_REST_TOKEN** de la pestaña *REST API* de esa base. Los nombres los fija `Redis.fromEnv()`: no se renombran.
3. En Vercel → proyecto `vicinomarket` → *Settings* → *Environment Variables* → añade las dos con alcance **Production** (y Preview si quieres que los previews también frenen).
4. **Redeploy** del último deployment de producción (las variables solo entran en despliegues nuevos).
5. Verifica por comportamiento, no por configuración:

```bash
node scripts/verificar-rate-limit.mjs
```

Debe decir «FRENO VIVO» y que la primera frenada fue la #21. Si dice «SIN FRENO», falta el redeploy o las credenciales no son las de esa base.

## 2. SMTP propio con Resend (después de Upstash)

Sin SMTP propio Supabase capa **todo el proyecto a 2 correos por hora**: la tercera persona que se registra en una hora no recibe su código. Va después de Upstash porque subir el techo de correos sin freno abre el mail bombing por el botón de reenviar.

Requisitos: dominio verificado en Resend (el mismo desde el que ya envías con `RESEND_FROM_*`) y una API key de Resend con permiso de envío. La contraseña SMTP de Resend **es** una API key.

En **PowerShell** (la clave nunca se teclea en la línea de comandos: PSReadLine guarda cada línea en `ConsoleHost_history.txt`):

```powershell
node scripts/aplicar-config-otp.mjs --ver
$s = Read-Host "Clave de Resend" -AsSecureString
$env:RESEND_SMTP_PASS = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
node scripts/aplicar-config-otp.mjs
Remove-Item Env:\RESEND_SMTP_PASS
```

El `--ver` primero solo lee y compara. El segundo aplica código de 6 dígitos + plantilla + SMTP (`smtp.resend.com`, puerto 465, usuario `resend`). Comprobación: regístrate con tres correos distintos en la misma hora; los tres deben recibir código.

## 3. Google Play: subir el AAB a la pista interna

Generado y firmado el 12-sep-2026 con la upload key `C:\Users\pedro\keystores\vicino-upload.jks` (alias `vicino-upload`, CN=VICINO Upload; **no** con `apps/web/android/app/vicino-release.keystore`, que el build no usa):

| Dato | Valor |
|---|---|
| Archivo | `apps/web/android/app/build/outputs/bundle/release/app-release.aab` (copia en el Escritorio: `VICINO-1.6-versionCode7.aab`) |
| versionCode / versionName | 7 / 1.6 (`apps/web/android/app/build.gradle`) |
| Tamaño | 8,449,903 bytes |
| SHA-256 | `c8eac0a7d36ec30db5bc4a09ec8b1c9da841374527390422badf38f7abefae69` |
| applicationId | `com.vicino.mx`, minSdk 24, targetSdk 36 |

Es el build de las **13:30**, regenerado a petición de la sesión de Play Store: el manifest ya **no** declara `READ_MEDIA_IMAGES` ni `READ_MEDIA_VIDEO` (la Play Console exigía la declaración de permisos de fotos y videos, y la app no los necesita: todas las subidas usan `<input type="file">`, que abre el selector del sistema; `CAMERA` sigue declarado para la selfie de verificación). Un AAB anterior de las 13:09 (SHA-256 `f51db069…8e4b39`) **no se debe subir**. Al probar en un dispositivo, comprueba que «subir foto de producto», la foto del chat y la selfie de verificación siguen abriendo galería y cámara.

La sesión de Play Store ya dejó guardado en la consola (12-sep): declaración de ID de publicidad = No, Seguridad de los datos (ubicación precisa + registros de fallas y diagnóstico por Sentry), las listas de verificadores seleccionadas (conteo en Notion) y el sitio web en Configuración de la tienda. El bump 6→7 y el cambio del manifest están commiteados juntos (`ef721b9`).

Lo que queda es tuyo, en [Play Console](https://play.google.com/console) → `com.vicino.mx`:

1. *Testing* → *Closed testing* → el borrador de la versión: **quita el AAB 6**, sube `VICINO-1.6-versionCode7.aab`, notas de la versión, *Review release* y envía a revisión. La declaración de permisos de fotos y videos desaparece sola cuando el AAB 6 deje de estar en la versión. Si ya lo hiciste, salta este punto.
2. **Verificadores**: la cuenta es personal y Google exige **12 verificadores que acepten el enlace de participación y sigan 14 días seguidos** antes de poder pedir acceso a producción. El conteo de listas seleccionadas está en Notion; para tener margen, consigue 15-20 correos y confirma en *Panel* → *Prueba cerrada* cuántos han aceptado. El calendario real es de ~3 semanas desde que envíes la prueba.
3. **Verificación de desarrolladores de Android** (aviso de Google): registra el paquete `com.vicino.mx` antes del **30-sep-2026**. La página ya muestra 1 paquete registrado; confirma que sea ese.
4. **Deep links («dominios no verificados»)**, no bloquea la revisión, pero conviene cerrarlo en el siguiente AAB (versionCode 8):
   - `www.vicinomarket.com` responde 308 al apex y el verificador de Google no sigue redirecciones; con www dentro del filtro `autoVerify` fallaba la verificación entera. Ya lo moví al filtro manual en `AndroidManifest.xml` (entra con el próximo build; el AAB 7 lo lleva como antes).
     - *Nota del 7-nov-2026.* La justificación no se sostiene: en Android 12+ cada host de un filtro `autoVerify` se verifica por separado, y un host del filtro manual no se verifica nunca. En Android 11 o anterior sí es todo o nada, pero sobre todos los hosts web del manifiesto, así que ahí da igual en qué filtro esté www. www vuelve al filtro verificado en el AAB 10 (`AndroidManifest.xml`; ver `docs/APP-LINKS-WWW-2026-11-07.md`).
   - `apps/web/public/.well-known/assetlinks.json` solo trae la huella de la **upload key** (`2C:81:C7…`). Play firma la app con **otra** clave: copia la huella SHA-256 de *Configuración* → *Integridad de la app* → *Firma de apps* → *Certificado de clave de firma de apps* y pásamela (o añádela tú como segundo elemento del arreglo `sha256_cert_fingerprints`). Sin eso, los enlaces `https://vicinomarket.com/...` no abrirán la app instalada desde Play.

## 4. Decisión: el secreto JWT del proyecto salió en una transcripción

> **Cerrado el 22-nov-2026.** Las claves legacy están apagadas y el secreto HS256,
> revocado: ni ese secreto ni la clave de `8416eee` abren ya nada. Lo de abajo queda
> como registro.

Al leer la configuración de PostgREST por la Management API (`GET /v1/projects/<ref>/postgrest`) la respuesta incluye `jwt_secret` y se imprimió en la sesión de Claude del 12-sep. No se usó para nada. Con ese secreto se pueden firmar JWT válidos para cualquier usuario mientras esté vigente.

> **CORREGIDO EL 13-SEP: este apartado decía algo falso y caro.**
>
> Decía que rotar «invalida todas las sesiones activas». **No es cierto.** El
> JWKS del proyecto anuncia únicamente **ES256**, así que los tokens de usuario
> van firmados con la asimétrica y rotar el secreto HS256 **no desloguea a
> nadie**:
>
> ```
> curl -s https://oxxdkwywprkfghhbnoto.supabase.co/auth/v1/.well-known/jwks.json
> → algoritmos: ES256/EC
> ```
>
> Esa frase convertía una rotación barata en una que parecía exigir ventana
> nocturna. No hace falta: la ventana de riesgo real son los pasos 4-5 del
> runbook, en los que las push devuelven 401.

Rotarlo en Supabase → *Settings* → *API* → *JWT Settings* → *Generate a new JWT
secret* invalida las claves `anon`/`service_role` **legacy**, y eso sí obliga a
preparar antes sus consumidores. El inventario completo y verificado —doce, de
los que cinco se ven afectados— está ahora en `docs/RUNBOOK-claves-filtradas.md`.

**Y hay algo más urgente que esto.** Comprobado el 13-sep: el repositorio es
**PÚBLICO** y el commit `8416eee` sigue teniendo dentro una clave
`service_role` vigente hasta 2036, con las claves legacy **encendidas**. O sea
que hoy funciona. Eso no es una decisión pendiente, es una fuga activa; el
`jwt_secret` de este apartado salió en una transcripción privada y no se usó.
Mitigación reversible mientras se ejecuta la rotación:
`gh repo edit Peter-code-bot/PROJECT-VICINO --visibility private`.

## 5. Proyecto Supabase de pruebas

`vicino-pruebas-2026-09-12` (ref `eubrewrdayqpruponkkd`) se **borró** al cerrar la jornada (DELETE por la Management API, 12-sep 23:2x; quedan solo VICINO, ATHENEA, el proyecto personal y C21-Batera). Si hace falta otro, el procedimiento que funcionó está en la memoria de la sesión: crear el proyecto Free/micro en la org, replicar `supabase/migrations` en orden con placeholders de las 3 policies legacy de `media_assets`, `CREATE INDEX CONCURRENTLY` fuera de bloque, y copiar las funciones que solo existen en producción.

## 6. Comunidades: ya está en producción

Cinco migraciones aplicadas con ledger (`20260912200000` base, `210000` enum, `220000` moderación, `230000` visibilidad/solicitudes/moderadores/centro, `240000` correcciones de la revisión adversarial) y el frontend en master (`15a2ab3`, `775f472`, `454dfd8`). Revisión: 53 hallazgos (1 crítico, corregido en `775f472`; 19 importantes, todos cerrados; sugerencias restantes anotadas en la memoria). Verificación con sesión real: 8 de 8 escenarios sobre lo corregido, con capturas.

Lo que sigue siendo tuyo o de Alejandro:

- **Liquid Glass**: los 15 puntos candidatos con ruta y componente están en `openspec/changes/2026-09-05-comunidades/LIQUID-GLASS-PUNTOS.md`; nada se implementó a la espera de tu plan.
- **Contrato de chat** (`feat/chat-intencion-idempotente`, sin desplegar): `docs/CONTRATO-iniciar-conversacion.md`. Cuando Alejandro lo apruebe: `node scripts/apply-migration.mjs 20260912300000_iniciar_conversacion_idempotente.sql`, luego `20260912310000_get_or_create_chat_on_conflict.sql`, y `node scripts/gen-types.mjs`.
  - *Nota del 27-dic-2026.* Ya está: las dos migraciones están aplicadas y la app usa el contrato (`ab744d1`, `apps/web/lib/chat/iniciar-conversacion.ts`).
- **Panel de moderación**: las seis páginas (`listings`, `messages`, `reviews`, `users`, `critical`, `community-posts`) tenían el mismo embed roto `reporter:profiles!reporter_id` (la FK apunta a `auth.users`, no a `profiles`) y devolvían «sin reportes» con reportes pendientes; ya van con una segunda consulta (`apps/web/lib/admin/reporteros.ts`). Conviene que alguien abra el panel en producción con tu cuenta admin y confirme que lista lo que hay.
- **Sugerencias no bloqueantes que quedaron anotadas** (memoria de la sesión): oráculo débil de bloqueo con el mando vía el directorio, TOCTOU en la rama ENTRAR, interbloqueo teórico entre la cascada de `auth.users` y `alternar_membresia_comunidad`, «Volver» con `router.back()` desde una notificación en pestaña nueva, hilo localizado por cursor con empate exacto de `created_at`, y lecturas paginadas sin freno propio.


---

# Añadido el 13-sep: los ajustes de Auth que hay que fijar ANTES del SMTP

Leído de la configuración real del proyecto el 13-sep (Management API,
`/config/auth`). Esto es lo que el plan pedía comprobar antes de tocar el SMTP,
y explica por qué ese orden no es cosmético.

| Ajuste | Valor HOY | Qué significa |
|---|---|---|
| `smtp_host` | `null` | No hay SMTP propio |
| `rate_limit_email_sent` | **2** | **2 correos por hora para TODO el proyecto** |
| `security_captcha_enabled` | **false** | Nada distingue a un humano en `/auth/v1/signup`, `/otp` y `/recover` |
| `rate_limit_verify` | 30 | Intentos de verificación por hora y por IP |
| `rate_limit_otp` | 30 | Envíos de OTP por hora |
| `smtp_max_frequency` | 60 | Segundos mínimos entre envíos al mismo correo |
| `mailer_otp_exp` | 600 | Vida del código, en segundos (10 min) |

**Por qué el orden importa.** Hoy el techo de 2 correos/hora es, de hecho, el
freno: la tercera persona que se registra en una hora no recibe su código. En
cuanto pongas el SMTP de Resend ese techo sube, y entonces el único límite que
queda es `rate_limit_email_sent` — **sin captcha debajo**. Subir el techo sin
haber puesto antes algo que distinga a un humano es abrir el mail bombing por
el botón de reenviar.

**Lo que no cubren los guards de Next.** Los limitadores de OTP de
`lib/rate-limit.ts` protegen las Server Actions. Un atacante no las usa: llama
directamente a `https://<ref>.supabase.co/auth/v1/otp` y `/auth/v1/verify` con
la llave anon, que viaja en el bundle del cliente. Por ese camino el único
freno son los `rate_limit_*` de la tabla de arriba. Por eso el plan pedía
comprobarlos **antes**, y por eso son los que hay que fijar.

**Orden recomendado:**

1. Activar captcha (hCaptcha ya está preseleccionado como proveedor) —
   *Authentication → Settings → Bot and Abuse Protection*.
2. Fijar `rate_limit_email_sent` a un valor consciente, no al que venga por
   defecto al activar SMTP.
3. Entonces sí, el SMTP de Resend (apartado 2 de este documento).
