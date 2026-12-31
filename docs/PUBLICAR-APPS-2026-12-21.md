# Publicar la próxima versión de las apps (21-dic-2026)

Pasos para firmar y subir los cambios nativos del 21-dic-2026. No le llegan a nadie hasta que la
versión nueva salga en cada tienda.

## Qué trae

| Cambio | Android | iPhone |
|---|---|---|
| La página pide el token de avisos a un plugin de la app, igual que en Android | no aplica | sí |
| Al abrir sin conexión, la pantalla de inicio se quita en cuanto carga la página local; antes la tapaba hasta 15 segundos | sí | sí |
| Las páginas de Google se abren fuera de la app, en el sistema | sí | sí |
| El código sale reducido con R8. Google Play lo pide desde el 15-feb-2027 | sí | no aplica |
| `PrivacyInfo.xcprivacy` va dentro de la app; antes el proyecto de Xcode no lo incluía. Declara lo mismo que la etiqueta publicada en la App Store y tres datos más | no aplica | sí |
| La app convierte los videos antes de subirlos; en la 1.1 lo hace la página | no aplica | sí |
| El convertidor de video de la app funciona; antes rechazaba todos los videos por un error al leer su tamaño, y quedaba la conversión del navegador | sí | no tenía ese fallo |
| Si la app se cierra de golpe, el aviso llega a Sentry con nombres legibles. Necesita el token de abajo | sí | sí |
| Al volver a la app después de que el teléfono la cerró, ya no se abre otra vez el enlace o el aviso de antes | sí | no aplica |

**Se probó en teléfonos virtuales, no en uno real.** Por eso las dos listas de pruebas de abajo
siguen yendo antes de publicar.

## Qué se probó y qué no

El 21-dic-2026, en máquinas de GitHub, sin secretos y sin escribir en vicinomarket.com. El workflow
era temporal. Sigue en el historial por si hay que repetirlo: `daa9d0b8` lo tiene completo y
`bc7ea457` corrige el encendido del Android 16.

- **Android 16, versión de tienda** firmada con una llave desechable: abre sin cerrarse, no le falta
  ninguna clase y cargan los 17 plugins. 43 llamadas (cámara, galería, ubicación, permisos, enlaces…)
  contestan igual que en la versión de debug. Sin las reglas nuevas de R8, la misma prueba falla: la
  app se cierra al consultar un permiso.
- **iPhone:** compila con Xcode 26.6 para simulador, sin firma. `PrivacyInfo.xcprivacy` queda dentro
  de la app, idéntico al del repo; con el proyecto de antes no quedaba.
- **El token de avisos, en iPhone 17 Pro (iOS 26.5)** (22-dic-2026, simulador): la página reconoce el
  plugin y recibe el token; si Firebase falla, recibe el error en vez de quedarse esperando. El token
  era de mentira, porque un simulador no recibe avisos. Los enlaces `vicino://` siguen abriendo la app.
- **Cuánto dura la pantalla de inicio sin conexión**, en segundos (dos mediciones en Android, una en
  iPhone):

  | | Con el cambio | Sin el cambio |
  |---|---|---|
  | Android 16, recién instalada | 0.9 y 1.1 | 15.7 y 16.1 |
  | Android 16, ya usada | 0.9 y 1.2 | no se midió |
  | Android 11, recién instalada | 1.2 y 1.3 | 15.9 y 16.0 |
  | iPhone 17 Pro (iOS 26.5), recién instalada | 6 o menos | 18 a 20 |

  Con conexión, en Android 16, dura unos 4 segundos.

- **El convertidor de video, en iPhone 17 Pro (iOS 26.5)** (22-dic-2026, simulador). Convierte cinco y
  todos pasan la validación del sitio: los cuatro de Android, que se describen abajo, y uno en HDR y
  girado. El de 20.3 MB queda en 9.9, en 9 segundos. Uno de 12 segundos se rechaza. Cancelar a media
  conversión la detiene, deja convertir otro y no quedan archivos en el teléfono. Con 10 segundos
  exactos el video cabe en 10 MB sin recortarse: baja la calidad.
- **El convertidor de video, en Android 16** (22-dic-2026, versión de tienda). Con la app de antes, un
  video de 3 MB se rechaza con «Video mayor a 200 MB». Con la nueva se convierten cuatro y todos pasan
  la validación del sitio: uno vertical de 4 segundos, uno de 9.5 segundos a 60 cuadros, girado y con
  ubicación (de 20.3 a 2.7 MB), un HEVC en MOV y uno sin sonido. Uno de 12 segundos se rechaza.
  Cancelar a media conversión la detiene, deja convertir otro y no quedan archivos en el teléfono.
- **Volver a la app, en Android 16** (22-dic-2026, versión de tienda, 16 recorridos con la app de antes
  y con la nueva). Con la de antes, el enlace o el aviso ya abierto salía otra vez si el teléfono había
  cerrado la app, si la persona salió con Atrás y volvió por «recientes», o si se cayó la página. Con
  la nueva sale el inicio. Lo que se toca después, enlace o aviso, se abre en las dos.

- **Los nombres en Sentry** (22-dic-2026, con un Sentry de mentira; al de verdad no se ha subido nada).
  Android: el código y el mapa de R8 salen idénticos con el plugin y sin él, y lo que se sube lleva el
  mismo identificador que va dentro del AAB. iPhone, con Xcode 26: se suben los símbolos de la app y de
  sus dos librerías, con el identificador del binario archivado.

**No se probó:** recibir avisos, entrar con Google o Apple, publicar ni comprar, la cámara de verdad,
un video en HDR en Android, cuánto tarda la conversión en un teléfono real (en el virtual, 44 segundos el de
20 MB), la instalación desde las tiendas, ni un teléfono real.

## Una sola vez: el token de Sentry

Sin él la app se publica igual, pero si se cierra de golpe Sentry solo muestra nombres cortos o
direcciones de memoria.

1. **Crearlo, en la organización de VICINO.** Entra a Sentry y mira la dirección de la página: tiene
   que decir `vicino-5r`. Si tu cuenta tiene más de una organización, cámbiala arriba a la izquierda; un
   token creado en otra no sirve y el error solo dice que no tiene permiso. Settings → Developer
   Settings → **Organization Tokens** → crear uno nuevo, con un nombre que lo explique, como «mapas de
   las apps». Sus permisos vienen fijos: crear versiones y subir mapas. No lee errores ni datos de nadie.
   Lo puede crear cualquier miembro de la organización, y a los dueños les llega un correo de aviso.
2. **Guardarlo en el gestor de contraseñas, en ese momento.** Sentry lo enseña una sola vez. No va en un
   chat, un correo, una nota ni un archivo del proyecto.
3. **En la PC donde se compila Android**, ponerlo como variable de usuario:
   - Win+R → `rundll32 sysdm.cpl,EditEnvironmentVariables` → Enter.
   - En la lista de arriba (variables de usuario), «Nueva». Nombre: `SENTRY_TOKEN_APPS`. Valor: el token,
     pegado desde el gestor. Aceptar en las dos ventanas.
   - **Cerrar del todo el programa desde donde compilas** (la terminal, Android Studio o el editor, con
     todas sus ventanas) y volver a abrirlo. Un programa que ya estaba abierto no ve la variable nueva, y
     abrir otra pestaña no basta.

   Para saber si quedó, sin enseñarlo, en una ventana nueva de PowerShell:
   `[bool]$env:SENTRY_TOKEN_APPS`. Tiene que decir `True`.
4. **En la Mac no hace falta guardarlo:** el script lo pide. Se copia del gestor y se pega; al pegarlo no
   se ve nada, es normal.
5. **Comprobar que el mapa llegó,** después de compilar una versión. En Sentry, proyecto `capacitor` →
   Project Settings → Processing: el de Android está en **ProGuard** y los del iPhone en **Debug Files**.
   Tiene que haber una fila con la fecha y la hora de ese build. Si no está, el final del build de
   Android dice por qué.

**Hay tres tokens de Sentry y no se cambian entre sí:**

| Nombre | Para qué | Dónde vive |
|---|---|---|
| `SENTRY_TOKEN_APPS` | Los mapas de las dos apps. Es el de esta sección | Gestor de contraseñas y la PC que compila Android |
| `SENTRY_AUTH_TOKEN` | Los mapas de la web, en cada publicación | Variables de Vercel |
| `VICINO_SENTRY_TOKEN` | Que los agentes lean los errores. No sube nada | La PC donde trabajan los agentes |

El build de Android y el script de la Mac le pasan el primero a Sentry con el nombre del segundo. Es a
propósito: no hay que crear `SENTRY_AUTH_TOKEN` en ninguna computadora.

**Si se pierde, deja de servir o alguien más lo vio:**

1. Crear otro (paso 1) y guardarlo (paso 2).
2. Cambiar el valor de `SENTRY_TOKEN_APPS` en la PC, y cerrar y abrir el programa (paso 3).
3. Quitar el anterior en Organization Tokens. Eso solo lo puede hacer un dueño (Owner) o un Manager de
   la organización. Si alguien lo vio, este paso va primero.

Los mapas que ya se subieron se quedan, y las apps publicadas no se enteran: el token no va dentro de
ellas. El mapa de un build que salió sin token se puede subir después: el de Android, con el paso 3 de
abajo, mientras no cambie el código; el de iPhone, con su `.xcarchive`.

## Android

En Windows, con la llave de firma (`apps/web/android/keystore.properties`).

1. Traer los cambios y sincronizar:

   ```powershell
   git pull
   pnpm install
   cd apps\web
   npx cap sync android
   ```

2. En `apps/web/android/app/build.gradle` el proyecto ya dice 1.10 (11), la siguiente a la 1.9 (10).
   Si Play Console ya tiene ese número, subir `versionCode` y `versionName`.
3. Construir. Sale en `app\build\outputs\bundle\release\app-release.aab`:

   ```powershell
   cd android
   .\gradlew.bat bundleRelease
   ```

   Con el token puesto, al final sube a Sentry el mapa de esta versión. Sin él, el build termina igual
   y avisa: «falta SENTRY_TOKEN_APPS; el mapa de este build no se subió». Si lo único que falla es
   `uploadSentryProguardMappingsRelease`, el AAB ya está hecho y sirve. Con el token corregido, y sin
   cambiar nada del código entre medio, se repite solo la subida:

   ```powershell
   .\gradlew.bat :app:uploadSentryProguardMappingsRelease
   ```

4. Subirlo a **prueba interna**, no directo a producción. Si a R8 le falta una regla, la app falla
   solo en esta versión; la de debug sigue bien y no avisa.
5. En Play Console, abrir **App bundle explorer** y mirar ofuscación, optimización y reducción.
   Cada una tiene que llegar a 25 %; en el build de prueba del 21-dic salieron cerca de 90 %.
6. Instalarla **desde Play** y hacer la prueba de abajo. Si todo pasa, promoverla a producción.

### Qué probar en Android

- [ ] Abre y entra al inicio. Entrar con Google abre una pestaña del sistema y regresa a la app.
- [ ] Cámara y galería: cambiar la foto de perfil. **Es la prueba clave de R8**: si falta una regla,
      la app se cierra justo al pedir el permiso.
- [ ] Ubicación: aceptar el permiso y ver el inicio con distancias.
- [ ] Publicar un producto con fotos y un video **grabado con ese teléfono**, de hasta 10 segundos: la
      barra avanza y el video publicado se ve derecho y con sonido. Si el teléfono graba en HDR,
      probar también uno así; el teléfono virtual no puede.
- [ ] Avisos: aceptar el permiso, recibir un mensaje de otra cuenta y tocar el aviso.
- [ ] Abrir VICINO desde un enlace, pasar a otra app y cerrarla como lo hace Android:
      `adb shell am kill com.vicino.mx`. Al volver sale el inicio, no el enlace de antes. Con un aviso,
      igual. Sin cable, volver varias horas después; si Android no la cerró, sigue donde estaba.
- [ ] Otra vez cerrada así, tocar **otro** enlace y **otro** aviso: se abre el que tocaste.
- [ ] Abrir desde un enlace, salir con Atrás y volver por «recientes»: sale el inicio.
- [ ] En un chat: teclado, foto ampliada y botón Atrás.
- [ ] «Cómo llegar» y un enlace de Instagram o WhatsApp se abren fuera de la app.
- [ ] Sin conexión, primera vez: borrar los datos de la app, poner modo avión y abrirla. «Sin
      conexión» debe salir enseguida, no a los 15 segundos. Al volver la red, Reintentar abre VICINO.
- [ ] Sin conexión, después de haberla usado: modo avión y abrirla. Sale la misma página.

Si la app se cierra, guardar el registro con `adb logcat -b crash -d` y no promoverla. Para salir
del paso, `minifyEnabled false` y `shrinkResources false` dejan el build como estaba.

En Play Console los cierres se leen siempre: el mapa va dentro del AAB. En Sentry, solo los de las
versiones compiladas con el token puesto.

## iPhone

En la Mac, con Xcode 26 y la cuenta de Apple. Sin Mac, GitHub la compila y la sube a TestFlight:
[TESTFLIGHT-DESDE-GITHUB.md](TESTFLIGHT-DESDE-GITHUB.md). La etiqueta de privacidad y las pruebas de
abajo valen igual. Esa vía **no** sube los nombres a Sentry, y a GitHub no se le da el token: hay que
bajar `app-sin-firma` de la corrida antes de 90 días y, en una Mac con el proyecto, descomprimirlo y
correr el script del paso 6 con la ruta del `VICINO.xcarchive` que trae.

1. Traer los cambios y sincronizar:

   ```bash
   git pull
   node scripts/prepare-mac.mjs --check --install --sync-ios
   ```

2. Abrir `apps/web/ios/App/App.xcodeproj`. En target App → Build Phases → Copy Bundle Resources,
   `PrivacyInfo.xcprivacy` tiene que salir una sola vez. Si falta o está dos veces, no seguir.
3. El proyecto ya dice 1.2 (7): la 1.1 está publicada y Apple pide una versión mayor. Si App Store
   Connect ya tiene ese número de build, tomar el siguiente.
4. Product → Archive.
5. Distribute App → App Store Connect → Upload.
6. Subir a Sentry los nombres de esa versión. Toma el archivo más reciente de VICINO y pide el token:

   ```bash
   bash scripts/subir-simbolos-iphone.sh
   ```

   También sirve para la 1.1 (6) que ya está publicada, si su archivo sigue en la Mac: escribe el
   comando y arrastra el `.xcarchive` desde Organizer (clic derecho → Show in Finder) a la Terminal.
   Un archivo nuevo de esa misma versión no sirve, sus nombres no coinciden. Guarda el `.xcarchive` y
   el AAB de cada versión publicada: Sentry borra los símbolos que no usa en 90 días.
7. Instalarla desde TestFlight y hacer la prueba de abajo. Antes de mandarla a revisión, corregir la
   etiqueta de privacidad si sigue pendiente: es la sección que viene.

**Con la 1.2 instalada en algún teléfono, no regresar la web (Instant Rollback) a un despliegue anterior
al de este cambio.** Esa web no sabe pedirle el token a la app: quien cierre sesión y vuelva a entrar se
queda sin avisos, y no queda registro.

### La etiqueta de privacidad: faltan tres datos y un uso

La que ve la gente en la App Store se comparó el 22-dic-2026 con lo que declara la app compilada: el
manifiesto de VICINO, el de Sentry y los de Firebase. No necesita una versión nueva, así que se puede
corregir ya. Lo hace una cuenta Account Holder, Admin o App Manager.

En [App Store Connect](https://appstoreconnect.apple.com/apps) → VICINO → **App Privacy**, junto a
*Data Types*, **Edit** → marcar los tres → **Continue**. Después, abrir cada uno y contestar lo de la
tabla; ninguno es para rastrear. Abrir también **Search History**, que ya está marcado, y sumarle el
uso **Analytics**. Al final, **Publish**.

| Marcar | Qué es | Para qué | Ligado a la persona |
|---|---|---|---|
| User Content → **Other User Content** | Publicaciones, reseñas, comunidades y reportes | App Functionality | Sí |
| Diagnostics → **Other Diagnostic Data** | Lo que Sentry y Firebase guardan para explicar un fallo | App Functionality y Analytics | Sí |
| Other Data → **Other Data Types** | Los intereses que se eligen al registrarse, la universidad de quien se verifica, y el modelo, idioma y versión del teléfono, que Firebase usa en los avisos | App Functionality, Analytics y Product Personalization | Sí |

Quien compile en una Mac puede volver a compararlo: en Organizer, clic derecho sobre el archivo →
**Generate Privacy Report**. Ahí Sentry y Firebase salen como no ligados a la persona. En la etiqueta van
ligados porque algunos errores llevan el identificador de la cuenta: eso no se corrige. La tabla completa
está en `ios-prep/HANDOFF-MAC.md`, 7.3.

### Qué probar en iPhone

- [ ] Abre y entra al inicio. Entrar con Google y con Apple regresa a la app.
- [ ] Cámara y ubicación piden permiso y funcionan.
- [ ] Avisos: aceptar el permiso, cerrar la app, recibir un mensaje de otra cuenta y tocar el aviso.
      **Es la prueba clave de la 1.2**: el token llega por un camino nuevo y un simulador no recibe
      avisos. Quien siga en la 1.1 los recibe igual que hasta ahora.
- [ ] «Cómo llegar» y un enlace de Instagram o WhatsApp se abren fuera de la app.
- [ ] Publicar un producto con un video **grabado con ese iPhone**, de hasta 10 segundos: la barra
      avanza y el video publicado se ve derecho, con sonido y con colores normales. Los iPhone suelen
      grabar en HDR.
- [ ] Sin conexión, primera vez: borrar la app, instalarla, poner modo avión y abrirla. «Sin
      conexión» debe salir enseguida. Al volver la red, Reintentar abre VICINO.

## Fechas

- **Hacia el 25-dic-2026** caduca en TestFlight la 1.1 (6), subida el 26-sep-2026: cada build dura
  90 días. Solo afecta a quien la instaló desde TestFlight; la de App Store no caduca.
  La prueba interna de TestFlight no pasa por revisión (`ios-prep/HANDOFF-MAC.md`, 8.3).
- **Revisión en Navidad:** Apple acepta envíos, pero en 2024 avisó de que tardaría más del 20 al 26
  de diciembre ([aviso](https://developer.apple.com/news/?id=iwvebnw2)). El de 2026 no lo encontré.
- **15-feb-2027:** Google Play pide 25 % de ofuscación, optimización y reducción a las apps con más
  de 10 MB de código, y pone topes de memoria
  ([requisitos](https://support.google.com/googleplay/android-developer/answer/18852573)). La
  memoria se ve en Play Console → Android vitals; no la hemos revisado.
