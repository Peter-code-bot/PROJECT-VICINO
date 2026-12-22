package com.vicino.mx;

import android.util.Log;
import android.webkit.WebView;
import com.capacitorjs.plugins.splashscreen.SplashScreenPlugin;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;

/**
 * Quita la pantalla de inicio en cuanto carga la pagina local "Sin conexion"
 * (server.errorPath en capacitor.config.ts).
 *
 * Con red la quita la web (capacitor-init.tsx). Sin red la web no llega, y la
 * pagina local no puede hacerlo sola: Capacitor solo inyecta su puente en
 * https://vicinomarket.com, no en https://localhost. Se quedaba tapada hasta el
 * techo de 15 s del splash (docs/ANDROID-SIN-RED-2026-10-19.md).
 */
final class SplashSinRed extends WebViewListener {

    private static final String TAG = "VicinoSplash";
    private static final String PLUGIN = "SplashScreen";

    private final Bridge bridge;

    /**
     * Al fallar una navegacion, Android avisa tambien de que "termino" la pagina
     * que fallo, y para entonces getUrl() ya devuelve la local, que apenas se
     * esta pidiendo. Quitar el splash ahi ensenaria un instante el error generico
     * del WebView. Por eso se espera a que la local haya empezado.
     */
    private boolean empezoLaLocal = false;

    SplashSinRed(Bridge bridge) {
        this.bridge = bridge;
    }

    @Override
    public void onPageStarted(WebView webView) {
        empezoLaLocal = esPaginaSinRed(webView);
    }

    @Override
    public void onPageLoaded(WebView webView) {
        if (empezoLaLocal && esPaginaSinRed(webView)) quitarSplash();
    }

    private boolean esPaginaSinRed(WebView webView) {
        String paginaSinRed = bridge.getErrorUrl();
        return paginaSinRed != null && paginaSinRed.equals(webView.getUrl());
    }

    private void quitarSplash() {
        PluginHandle splash = bridge.getPlugin(PLUGIN);
        if (splash == null || !(splash.getInstance() instanceof SplashScreenPlugin)) return;
        // hide() solo existe como llamada desde la web. Esta no viene de ninguna
        // pagina, asi que no hay a quien contestar: resolve() no hace nada.
        PluginCall llamada = new PluginCall(null, PLUGIN, PluginCall.CALLBACK_ID_DANGLING, "hide", new JSObject()) {
            @Override
            public void resolve() {}
        };
        try {
            ((SplashScreenPlugin) splash.getInstance()).hide(llamada);
        } catch (RuntimeException fallo) {
            // Mejor el techo de 15 s que cerrar la app justo al abrirla sin red.
            Log.w(TAG, "No se pudo quitar la pantalla de inicio", fallo);
        }
    }
}
