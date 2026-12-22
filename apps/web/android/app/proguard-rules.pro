# Reglas de R8 para la version de tienda (buildTypes.release en build.gradle).
#
# Capacitor ya trae las suyas: conservan cada plugin entero, VicinoVideoPlugin
# incluido, porque extiende Plugin. Aqui va solo lo que les falta.
#
# No agregar -dontobfuscate, -dontoptimize ni -dontshrink, ni conservar paquetes
# enteros: Google Play mide cuanto codigo queda sin reducir.

# Capacitor lee por reflexion las anotaciones de los plugins. Sus reglas de la 8.4.3
# conservan las clases anotadas, pero no las anotaciones: R8 da por hecho que
# getAnnotation() devuelve null y la app se cierra al pedir el primer permiso.
# Son las reglas que Capacitor incluye desde la 8.6.0; al subir a esa version o a
# una posterior, este bloque sobra.
# https://github.com/ionic-team/capacitor/issues/8589
-keep @interface com.getcapacitor.annotation.** { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}
