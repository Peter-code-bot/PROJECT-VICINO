# Subir la app de iPhone a TestFlight sin Mac

GitHub compila la app en una de sus Mac, Apple la firma y queda en TestFlight. Se lanza a mano desde
[Actions](https://github.com/Peter-code-bot/PROJECT-VICINO/actions/workflows/testflight.yml); ningún
cambio ni PR la dispara.

## Preparación, una sola vez

Son tres pantallas. La llave de Apple no se pega en ningún chat ni archivo del repositorio.

### 1. Crear el entorno protegido en GitHub

Abre <https://github.com/Peter-code-bot/PROJECT-VICINO/settings/environments/new>.

1. En **Name** escribe `app-store` y pulsa **Configure environment**.
2. Marca **Required reviewers**, agrega `Peter-code-bot` y `Alejandro-estradar05`, y marca **Prevent
   self-review**: quien lanza una corrida no puede aprobarla; la aprueba la otra persona.
3. Quita la marca de **Allow administrators to bypass configured protection rules**.
4. Pulsa **Save protection rules**.
5. En **Deployment branches and tags** elige **Selected branches and tags** → **Add deployment branch
   or tag rule** → **Branch** → escribe `master` → **Add rule**.

### 2. Crear la llave en Apple

Abre <https://appstoreconnect.apple.com/access/integrations/api> con una cuenta que sea **Account
Holder** o **Admin** del equipo de VICINO.

1. Si sale **Request Access**, solo la cuenta Account Holder puede pedirlo.
2. En **Team Keys**, pulsa **Generate API Key** o el botón **+**. Tiene que ser de equipo: una llave
   de **Individual Keys** no puede firmar.
3. Nombre: `VICINO GitHub`. En **Access** elige **Admin** y pulsa **Generate**.
4. Copia el **Issuer ID** (arriba de la lista) y el **Key ID** (en el renglón de la llave).
5. Pulsa **Download API Key**. El archivo `.p8` **solo se puede bajar una vez**.

### 3. Guardar los tres secretos

Abre <https://github.com/Peter-code-bot/PROJECT-VICINO/settings/environments>, entra a `app-store` y,
en **Environment secrets**, pulsa **Add environment secret** una vez por renglón. No uses *Repository
secrets*: esos los puede leer cualquier workflow del repositorio. Si los pones ahí, la corrida se
detiene antes de compilar.

| Nombre exacto | Qué se pega |
|---|---|
| `APP_STORE_CONNECT_KEY_ID` | El Key ID, 10 letras y números |
| `APP_STORE_CONNECT_ISSUER_ID` | El Issuer ID, con sus guiones |
| `APP_STORE_CONNECT_KEY_P8` | Todo el texto del archivo `.p8` abierto con el Bloc de notas, con las líneas `BEGIN` y `END` |

Después borra el `.p8` de Descargas y vacía la papelera, o guárdalo en tu gestor de contraseñas.

## Subir una versión

1. El cambio tiene que estar en `master`, con `MARKETING_VERSION` mayor que la versión publicada en la
   App Store (`apps/web/ios/App/App.xcodeproj/project.pbxproj`, dos veces).
2. Abre [Subir a TestFlight](https://github.com/Peter-code-bot/PROJECT-VICINO/actions/workflows/testflight.yml)
   → **Run workflow** → rama `master` → **Run workflow**.
3. Al terminar de compilar pide permiso, y lo da la otra persona, no quien la lanzó. **Antes de
   darlo**, comprueba con quien la lanzó que fue suya y que nadie más ha cambiado lo que usa la llave desde la última vez:
   [los guiones](https://github.com/Peter-code-bot/PROJECT-VICINO/commits/master/scripts/testflight) y
   [el workflow](https://github.com/Peter-code-bot/PROJECT-VICINO/commits/master/.github/workflows/testflight.yml).
   Si algo no cuadra, o la corrida es de otro día, **Reject**: subiría la app de ese día. Si todo
   cuadra, en esa corrida **Review deployments** → marca `app-store` → **Approve and deploy**.
4. Cuando acabe, Apple la procesa en unos minutos y aparece en
   [App Store Connect](https://appstoreconnect.apple.com/apps) → VICINO → **TestFlight**.

La compilación se numera sola: el número del proyecto y el de la corrida. Con `7` en el proyecto, la
tercera corrida sube la `7.3`. Así nunca se repite, que es lo que Apple rechaza.

Subirla no la publica: la App Store sigue igual hasta que se mande a revisión desde App Store Connect.
Los probadores internos la reciben sin revisión, solos si su grupo tiene la distribución automática; si
no, hay que agregarla al grupo. Cada compilación dura 90 días en TestFlight.

La corrida también guarda 90 días el archivo `app-sin-firma`, con los símbolos (`dSYMs`) de esa
versión. Son los que Sentry necesita para mostrar con nombres un cierre de la app. No se suben solos:
cómo hacerlo está en [PUBLICAR-APPS](PUBLICAR-APPS-2026-12-21.md#iphone).

## Si falla

Después de arreglarlo, empieza de nuevo con **Run workflow**. *Re-run failed jobs* no vuelve a revisar
el entorno ni los secretos, y repite el número.

| Dice | Qué hacer |
|---|---|
| No se pudo leer el entorno, no pide aprobación, deja que un administrador se la salte, o tiene que aceptar solo `master` | Falta algo del paso 1 |
| Hay secretos de Apple en *Repository secrets* | Cualquier rama pudo leerlos: revoca esa llave (al final de esta página), bórralos [de ahí](https://github.com/Peter-code-bot/PROJECT-VICINO/settings/secrets/actions) y repite los pasos 2 y 3 con una llave nueva |
| Falta el secreto… | Falta uno de los tres del paso 3 |
| `APP_STORE_CONNECT_KEY_P8` no es el contenido completo | Vuelve a pegar el `.p8` entero, con `BEGIN` y `END` |
| La 1.x ya está en la App Store | Sube `MARKETING_VERSION` en `master` y vuelve a lanzarlo |
| Apple no reconoció la llave | El Key ID, el Issuer ID o el `.p8` son de otra llave, o la llave está revocada. Vuelve a pegar los tres |
| Esa llave no puede firmar | No es de equipo o no es **Admin**. El rol no se puede cambiar: crea otra y revoca esa. Si ya es Admin, es un permiso de la cuenta y lo resuelve [Apple](https://developer.apple.com/contact/) |
| Apple no dejó firmar, y el motivo habla de un contrato (`agreement`, `PLA`) | La cuenta Account Holder tiene que aceptarlo en <https://developer.apple.com/account> |
| Apple no confirmó la subida, y el motivo habla de un número repetido (`DUPLICATE`, `already been used`) | Esa compilación ya está arriba: mírala en TestFlight. Para subir otra, **Run workflow** |
| La corrida no avanza y dice *Waiting* o *Queued* | Hay otra esperando permiso. Apruébala o recházala |
| El sitio que abre «se esperaba» `https://vicinomarket.com` y dice otro | No se subió nada. Cambió `server.url` en `apps/web/capacitor.config.ts`; si nadie lo tocó, fue una dependencia: no apruebes otra corrida hasta saber cuál |
| Un permiso «se esperaba» y dice otra cosa | La app firmada salió sin avisos, sin «Continuar con Apple» o sin enlaces. No se subió nada; hay que revisar `App.entitlements` y los permisos de `com.vicino.mx` en Apple |

## Por qué está hecho así

- **La llave es de administrador** porque Apple solo deja firmar con el certificado que ella guarda a
  las llaves de ese rol. Con ella se puede casi todo en App Store Connect, y el repositorio es público.
  Quien aprueba necesita la [verificación en dos pasos](https://github.com/settings/security) en su
  cuenta de GitHub, y conviene revocar la llave si no se va a publicar en un tiempo; para volver a
  subir se repiten los pasos 2 y 3.
- Por eso compilar y firmar van en **dos máquinas**. La que instala las dependencias y compila no ve
  la llave. La que la usa no instala nada, solo corre `scripts/testflight/` de `master` y espera tu
  aprobación: por eso importa mirar qué cambió antes de darla.
- **Compila sin firma** para no crear un certificado de desarrollo nuevo en cada corrida; Apple tiene
  un tope. Los permisos se dejan puestos en el archivo y Apple los conserva al firmar. Antes de subir
  se comprueba que estén.

Para quitar el acceso: en la pantalla del paso 2, **Edit** → marca la llave → **Revoke Key**. Nada más
deja de funcionar.
