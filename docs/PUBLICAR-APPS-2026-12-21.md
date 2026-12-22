# Publicar la próxima versión de las apps (21-dic-2026)

Pasos para firmar y subir los cambios nativos del 21-dic-2026. No le llegan a nadie hasta que la
versión nueva salga en cada tienda.

## Qué trae

| Cambio | Android | iPhone |
|---|---|---|
| Al abrir sin conexión, la pantalla de inicio se quita en cuanto carga la página local; antes la tapaba hasta 15 segundos | sí | sí |
| Las páginas de Google se abren fuera de la app, en el sistema | sí | sí |
| El código sale reducido con R8. Google Play lo pide desde el 15-feb-2027 | sí | no aplica |
| `PrivacyInfo.xcprivacy` va dentro de la app; antes el proyecto de Xcode no lo incluía. Declara once tipos de datos; antes, siete | no aplica | sí |
| El convertidor de video de la app funciona; antes rechazaba todos los videos por un error al leer su tamaño, y quedaba la conversión del navegador | sí | no tenía ese fallo |
| Si la app se cierra de golpe, el aviso llega a Sentry con nombres legibles. Necesita el token de abajo | sí | sí |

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
- **Cuánto dura la pantalla de inicio sin conexión**, en segundos (dos mediciones en Android, una en
  iPhone):

  | | Con el cambio | Sin el cambio |
  |---|---|---|
  | Android 16, recién instalada | 0.9 y 1.1 | 15.7 y 16.1 |
  | Android 16, ya usada | 0.9 y 1.2 | no se midió |
  | Android 11, recién instalada | 1.2 y 1.3 | 15.9 y 16.0 |
  | iPhone 17 Pro (iOS 26.5), recién instalada | 6 o menos | 18 a 20 |

  Con conexión, en Android 16, dura unos 4 segundos.

- **El convertidor de video, en Android 16** (22-dic-2026, versión de tienda). Con la app de antes, un
  video de 3 MB se rechaza con «Video mayor a 200 MB». Con la nueva se convierten cuatro y todos pasan
  la validación del sitio: uno vertical de 4 segundos, uno de 9.5 segundos a 60 cuadros, girado y con
  ubicación (de 20.3 a 2.7 MB), un HEVC en MOV y uno sin sonido. Uno de 12 segundos se rechaza.
  Cancelar a media conversión la detiene, deja convertir otro y no quedan archivos en el teléfono.

- **Los nombres en Sentry** (22-dic-2026, con un Sentry de mentira; al de verdad no se ha subido nada).
  Android: el código y el mapa de R8 salen idénticos con el plugin y sin él, y lo que se sube lleva el
  mismo identificador que va dentro del AAB. iPhone, con Xcode 26: se suben los símbolos de la app y de
  sus dos librerías, con el identificador del binario archivado.

**No se probó:** recibir avisos, entrar con Google o Apple, publicar ni comprar, la cámara de verdad,
un video en HDR, cuánto tarda la conversión en un teléfono real (en el virtual, 44 segundos el de
20 MB), la instalación desde las tiendas, ni un teléfono real.

## Una sola vez: el token de Sentry

Sin él la app se publica igual, pero si se cierra de golpe Sentry solo muestra nombres cortos o
direcciones de memoria.

1. Pedro lo crea en Sentry: Organization Settings → Developer Settings → **Organization Tokens**. Se ve
   una sola vez. Solo sirve para crear versiones y subir mapas.
2. En la PC donde se compila Android, guardarlo como variable de usuario `SENTRY_TOKEN_APPS` (Win+R →
   `rundll32 sysdm.cpl,EditEnvironmentVariables`) y abrir una terminal nueva. No es el
   `VICINO_SENTRY_TOKEN` de los agentes, que solo lee.
3. En la Mac no hace falta guardarlo: el script lo pide.

## Android

En Windows, con la llave de firma (`apps/web/android/keystore.properties`).

1. Traer los cambios y sincronizar:

   ```powershell
   git pull
   pnpm install
   cd apps\web
   npx cap sync android
   ```

2. En `apps/web/android/app/build.gradle`, subir `versionCode` y `versionName`. El 10 (1.9) ya se
   usó; toma el siguiente al último que salga en Play Console.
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

En la Mac, con Xcode 26 y la cuenta de Apple.

1. Traer los cambios y sincronizar:

   ```bash
   git pull
   node scripts/prepare-mac.mjs --check --install --sync-ios
   ```

2. Abrir `apps/web/ios/App/App.xcodeproj`. En target App → Build Phases → Copy Bundle Resources,
   `PrivacyInfo.xcprivacy` tiene que salir una sola vez. Si falta o está dos veces, no seguir.
3. Subir el número de build. Hoy el proyecto dice 1.1 (6); toma el siguiente al último de App Store
   Connect.
4. Product → Archive. En Organizer, clic derecho sobre el archivo → **Generate Privacy Report** y
   comparar con la etiqueta de privacidad de App Store Connect (App Privacy). Tienen que decir lo
   mismo, y también el aviso de privacidad. El manifiesto declara once tipos de datos; la tabla está
   en `ios-prep/HANDOFF-MAC.md`, 7.3. Cuatro son nuevos y **hay que marcarlos en la etiqueta**,
   ligados a la persona y sin rastreo:

   | En la etiqueta | Qué guarda VICINO | Para qué |
   |---|---|---|
   | Phone Number | El teléfono del perfil (opcional) y el WhatsApp que publica el vendedor | App Functionality |
   | Device ID | El identificador con el que llegan los avisos y se actualizan los pases de Wallet | App Functionality |
   | Emails or Text Messages | Los mensajes del chat; Apple cuenta así los mensajes dentro de la app | App Functionality |
   | Product Interaction | Favoritos, días de uso y, con las métricas del panel encendidas, qué se abre y qué se toca | App Functionality y Analytics |

5. Distribute App → App Store Connect → Upload.
6. Subir a Sentry los nombres de esa versión. Toma el archivo más reciente de VICINO y pide el token:

   ```bash
   bash scripts/subir-simbolos-iphone.sh
   ```

   También sirve para la 1.1 (6) que ya está publicada, si su archivo sigue en la Mac: escribe el
   comando y arrastra el `.xcarchive` desde Organizer (clic derecho → Show in Finder) a la Terminal.
   Un archivo nuevo de esa misma versión no sirve, sus nombres no coinciden. Guarda el `.xcarchive` y
   el AAB de cada versión publicada: Sentry borra los símbolos que no usa en 90 días.
7. Instalarla desde TestFlight, hacer la prueba de abajo y mandarla a revisión.

### Qué probar en iPhone

- [ ] Abre y entra al inicio. Entrar con Google y con Apple regresa a la app.
- [ ] Cámara, ubicación y avisos piden permiso y funcionan.
- [ ] «Cómo llegar» y un enlace de Instagram o WhatsApp se abren fuera de la app.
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
