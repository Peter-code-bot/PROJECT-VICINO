# Lo que necesitaba las manos de Pedro: en qué quedó

> **Registro cerrado el 28-dic-2026.** La lista del 12 y 13 de septiembre, punto por punto. El texto original
> está en el registro privado del equipo, porque este repositorio es público. Lo vigente está en
> [PROGRESS.md](../PROGRESS.md) y en Notion.

| # | Tema | Cómo quedó |
|---|---|---|
| 1 | Upstash, el límite de peticiones | **Cerrado el 4-oct-2026.** Se comprueba con `node scripts/verificar-rate-limit.mjs` |
| 2 | Correo propio con Resend | **Pendiente al 23-dic-2026, último dato anotado.** Pasos abajo |
| 3 | Subir la app a Google Play | Esa versión (1.6) ya se reemplazó. Los pasos vigentes: [PUBLICAR-APPS-2026-12-21.md](PUBLICAR-APPS-2026-12-21.md) |
| 4 | Cambiar el secreto de la base | **Cerrado el 22-nov-2026.** Procedimiento general: [RUNBOOK-claves-filtradas.md](RUNBOOK-claves-filtradas.md) |
| 5 | Proyecto de Supabase para pruebas | El de esa jornada se borró. El que lo reemplazó se maneja con `scripts/staging/` |
| 6 | Comunidades | En producción. El contrato del chat también: [CONTRATO-iniciar-conversacion.md](CONTRATO-iniciar-conversacion.md) |

## Correo propio, en este orden

1. Pon primero la protección contra abusos en Supabase (*Authentication → Settings → Bot and Abuse
   Protection*). Antes de encenderla, la web tiene que mandar su comprobante: si no, nadie puede entrar ni
   crear una cuenta con correo.
2. Decide el tope de correos por hora. No dejes el que aparezca solo.
3. Entonces, el SMTP de Resend. El dominio tiene que estar verificado ahí.

En **PowerShell**, sin escribir la llave en la línea de comandos, porque la terminal guarda cada línea:

```powershell
node scripts/aplicar-config-otp.mjs --ver
$s = Read-Host "Clave de Resend" -AsSecureString
$env:RESEND_SMTP_PASS = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
node scripts/aplicar-config-otp.mjs
Remove-Item Env:\RESEND_SMTP_PASS
```

El primero solo lee y compara. Para comprobarlo, crea tres cuentas con correos distintos en la misma hora:
las tres tienen que recibir su código.
