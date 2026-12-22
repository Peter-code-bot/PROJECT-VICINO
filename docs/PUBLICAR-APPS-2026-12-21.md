# Publicar la próxima versión de las apps (21-dic-2026)

Pasos para firmar y subir los cambios nativos del 21-dic-2026. No le llegan a nadie hasta que la
versión nueva salga en cada tienda.

## Qué trae

| Cambio | Android | iPhone |
|---|---|---|
| Al abrir sin conexión, la pantalla de inicio se quita en cuanto carga la página local; antes la tapaba hasta 15 segundos | sí | sí |
| Las páginas de Google se abren fuera de la app, en el sistema | sí | sí |
| El código sale reducido con R8. Google Play lo pide desde el 15-feb-2027 | sí | no aplica |
| `PrivacyInfo.xcprivacy` va dentro de la app; antes el proyecto de Xcode no lo incluía | no aplica | sí |

**Nada de esto se probó en un teléfono ni en un emulador.** Por eso las dos listas de pruebas de
abajo van antes de publicar.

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
- [ ] Publicar un producto con fotos y un video.
- [ ] Avisos: aceptar el permiso, recibir un mensaje de otra cuenta y tocar el aviso.
- [ ] En un chat: teclado, foto ampliada y botón Atrás.
- [ ] «Cómo llegar» y un enlace de Instagram o WhatsApp se abren fuera de la app.
- [ ] Sin conexión, primera vez: borrar los datos de la app, poner modo avión y abrirla. «Sin
      conexión» debe salir enseguida, no a los 15 segundos. Al volver la red, Reintentar abre VICINO.
- [ ] Sin conexión, después de haberla usado: modo avión y abrirla. Sale la misma página.

Si la app se cierra, guardar el registro con `adb logcat -b crash -d` y no promoverla. Para salir
del paso, `minifyEnabled false` y `shrinkResources false` dejan el build como estaba.

Con R8, los fallos nativos llegan a Sentry con nombres cortos, ilegibles, hasta que se le suba el
mapa de cada build ([cómo](https://docs.sentry.io/platforms/android/enhance-errors/proguard/)). No
está montado y necesita un token de Sentry. En Play Console sí se leen: el mapa va dentro del AAB.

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
   comparar con la etiqueta de privacidad de App Store Connect. El manifiesto es de junio y declara
   siete tipos de datos: correo, nombre, ID de usuario, ubicación exacta, fotos, fallos y
   rendimiento. Revisar si hay que sumar otros, como teléfono, mensajes o el identificador de
   avisos: etiqueta, manifiesto y política de privacidad tienen que decir lo mismo.
5. Distribute App → App Store Connect → Upload.
6. Instalarla desde TestFlight, hacer la prueba de abajo y mandarla a revisión.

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
