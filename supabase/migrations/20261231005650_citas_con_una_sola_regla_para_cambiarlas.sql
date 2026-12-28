-- Una sola regla para cambiar una cita: la de sus dos personas. Nadie ve ni puede hacer nada distinto.
--
-- «Participants can update» ya deja a quien compra y a quien vende. En la base hay además otra para lo mismo, hecha a mano y sin
-- migración, y la base revisa las dos. Aquí se va la repetida.
--
-- FRENO. Como su nombre no está escrito en ningún lado, se busca por lo que dice: solo se quita una regla que deje a quien compra,
-- a quien vende o a los dos, y nada más. Si alguna dice otra cosa, enseña su texto y no se cambia nada. Si no hay ninguna repetida,
-- tampoco cambia nada.
--
-- ORDEN CON LA WEB: da igual. La web no nombra reglas.
-- Sin BEGIN/COMMIT: la transacción la pone quien la aplica. Se puede repetir.
-- Reversión: docs/rollback/20261231005650_citas_con_una_sola_regla_para_cambiarlas_rollback.sql
-- Prueba: scripts/test-citas-con-una-sola-regla-sql.ts

SET LOCAL lock_timeout = '5s';

DO $una$
DECLARE
  v        RECORD;
  v_buena  BOOLEAN := false;
  v_quitar TEXT[] := '{}';
BEGIN
  FOR v IN
    SELECT p.policyname, p.cmd, p.roles::text[] AS roles, p.qual, coalesce(p.with_check, p.qual) AS revisa,
           -- Sin paréntesis ni el (select auth.uid()), cada condición unida con OR tiene que ser una de estas.
           (SELECT bool_and(regexp_replace(translate(replace(c.texto, '( SELECT auth.uid() AS uid)', 'auth.uid()'), '()', ''), '\s+', ' ', 'g')
                     ~ '^ ?(auth\.uid = (buyer_id|seller_id)|(buyer_id|seller_id) = auth\.uid|auth\.uid = ANY ARRAY\[(buyer_id, seller_id|seller_id, buyer_id)\]) ?$')
              FROM regexp_split_to_table(p.qual || ' OR ' || coalesce(p.with_check, p.qual), ' OR ') AS c(texto)) AS solo_sus_personas
      FROM pg_catalog.pg_policies p
     WHERE p.schemaname = 'public' AND p.tablename = 'appointments' AND p.cmd IN ('UPDATE', 'ALL') AND p.permissive = 'PERMISSIVE'
  LOOP
    IF v.policyname = 'Participants can update' THEN
      v_buena := v.roles = ARRAY['authenticated'] AND v.solo_sus_personas
        AND v.qual LIKE '%buyer_id%' AND v.qual LIKE '%seller_id%' AND v.revisa LIKE '%buyer_id%' AND v.revisa LIKE '%seller_id%';
    ELSIF v.cmd = 'UPDATE' AND v.solo_sus_personas AND v.roles <@ ARRAY['authenticated', 'public'] THEN
      v_quitar := v_quitar || v.policyname::text;
    ELSE
      RAISE EXCEPTION 'citas: la regla «%» no dice lo mismo que la de sus dos personas (%; %; %). No se cambia nada.',
        v.policyname, v.roles, v.qual, v.revisa;
    END IF;
  END LOOP;

  IF v_buena IS NOT TRUE THEN
    RAISE EXCEPTION 'citas: la regla de sus dos personas no es la revisada. No se cambia nada.';
  END IF;

  FOR v IN SELECT unnest(v_quitar) AS nombre LOOP
    EXECUTE format('DROP POLICY %I ON public.appointments', v.nombre);
    RAISE NOTICE 'citas: se quitó la regla repetida «%»', v.nombre;
  END LOOP;
END
$una$;

-- Lo que tiene que quedar. Si algo no cuadra, no se aplica nada.
DO $verify$
BEGIN
  IF (SELECT array_agg(p.policyname::text) FROM pg_catalog.pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = 'appointments' AND p.cmd IN ('UPDATE', 'ALL') AND p.permissive = 'PERMISSIVE')
     IS DISTINCT FROM ARRAY['Participants can update'] THEN
    RAISE EXCEPTION 'citas: no quedó una sola regla para cambiarlas';
  END IF;
END
$verify$;
