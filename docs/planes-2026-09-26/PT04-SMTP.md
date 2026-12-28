# Plan PT04-SMTP

**Pendiente:** correo propio para los códigos y la recuperación de contraseña, con su protección contra abusos.

> El plan completo del 26-sep-2026, con la configuración que se leyó ese día, está en el registro privado del
> equipo. Aquí queda lo que hace falta para hacerlo. El estado está en
> [PENDIENTES-PEDRO](../PENDIENTES-PEDRO-2026-09-12.md), renglón 2.

## Objetivo

Que los correos de acceso salgan de `no-reply@vicinomarket.com` por Resend, con un tope por hora razonable.

## El orden, que no se cambia

1. En el código: que entrar, crear la cuenta, pedir otro código y recuperar la contraseña manden el comprobante
   del captcha, y que la política de contenido (CSP) permita a su proveedor. Con esto puesto y el captcha
   apagado, nada cambia.
2. Probarlo en la base de pruebas, y en un Android y un iPhone.
3. Publicar la web.
4. Encender el captcha en Supabase. Si se enciende antes de publicar, nadie entra con correo.
5. Verificar el dominio en Resend (SPF, DKIM y DMARC) y poner el SMTP con `scripts/aplicar-config-otp.mjs`.
6. Subir el tope de correos.

## Cómo se comprueba

- Un código correcto, uno incorrecto y uno pedido otra vez; una recuperación; y un correo que ya tiene cuenta.
- Tres cuentas nuevas en la misma hora: las tres reciben su código.
- En las cabeceras del correo, SPF y DKIM dicen `pass`.
- Al apagar el captcha en Supabase, todo sigue funcionando: ese es el camino para regresar.

**Responsable:** Pedro, para Resend, el dominio y Supabase. El código y las pruebas, Claude.
