# Cambiar los Términos o el Aviso de Privacidad

La web lleva a la vez el texto que vale y el que viene. Cuál vale lo decide la base (`legal_documents`), con su reloj. El día del cambio no se publica nada.

## Anunciar un cambio, en este orden

1. **El archivo.** Copia el texto actual de `apps/web/components/legal/textos/` con la versión nueva en el nombre (`terminos-1.2.tsx`) y edita la copia. El que ya se publicó no se toca: hay quien lo aceptó.
2. **El renglón.** Al final de su lista en `packages/shared/src/constants/privacy.ts`: `{ version: "1.2", actualizado: "26 de enero de 2030" }`.
3. **Publica la web.** Nadie nota nada: el texto nuevo no se enseña hasta que la base lo anuncie.
4. **Después, la base**, con una migración:

   ```sql
   INSERT INTO public.legal_documents (documento, version, publicado_en, vigente_desde, sustancial, resumen)
   VALUES ('terminos', '1.2', now(), '2030-01-26 00:00 America/Mexico_City', true, 'Una frase: qué cambia. La lee todo el mundo.');
   ```

   Faltando menos de 30 días, la base lo rechaza. Si cambian los dos documentos, ponles la misma fecha: así se confirma una sola vez.
5. **Comprueba**: `node scripts/check-legal-versions.mjs` pasa y, en la web, «Leer el documento» abre el texto nuevo con su fecha.

Un cambio que no es sustancial lleva `sustancial = false` y `vigente_desde = now()`: no se anuncia y vale en cuanto se aplica. El orden es el mismo. También hay que confirmarlo, y a quien tiene la app abierta no le sale aviso: aplícalo a una hora tranquila.

## Qué ve la gente

- **Mientras se anuncia:** un aviso en la app. El texto que viene está en `/terminos/proximos` y `/privacidad/proxima`, sin cuenta, y dice desde qué día vale. `/terminos` y `/privacidad` siguen con el actual.
- **Ese día:** `/terminos` y `/privacidad` pasan solas al nuevo. Al entrar a cualquier página, quien tiene cuenta lo confirma en `/confirmar-cuenta`. A quien tenía la app abierta le sale un aviso y confirma ahí mismo, sin perder lo que estaba escribiendo.
- **Si la web no trae el texto que vale** (se saltó el paso 3, o se regresó a una versión anterior): nadie se queda detenido, se sigue viendo el de antes, no se guarda que alguien aceptó y llega un aviso a Sentry. Se pide en cuanto la web lo traiga. Sí esperan las cuentas nuevas, quien vaya a empezar a vender o a volver, y quien ya vende y quiera guardar su perfil: la base no los deja avanzar sin confirmar. A las cuentas nuevas se lo explica `/confirmar-cuenta`.

## Deshacer

- **Antes de la fecha, posponer:**

  ```sql
  UPDATE public.legal_documents SET vigente_desde = '2030-02-26 00:00 America/Mexico_City'
   WHERE documento = 'terminos' AND version = '1.2' AND vigente_desde > now();
  ```

- **Antes de la fecha, retirar:** lo mismo con `SET sustancial = false, vigente_desde = 'infinity'`. Deja de anunciarse y nunca empieza a valer. Esa versión ya no se vuelve a usar.
- **Después de la fecha** no se deshace: hay quien lo aceptó. Se corrige con otra versión. Y no regreses la web a una que no traiga el texto que vale.

## Cuando ya pasó la fecha

Quita el archivo y el renglón del texto viejo en la siguiente publicación. Mientras siga ahí, es el que sale si la base no contesta. Las pruebas que nombran esa versión se cambian con él: `git grep '"1\.1"' -- '*.test.ts'`.
