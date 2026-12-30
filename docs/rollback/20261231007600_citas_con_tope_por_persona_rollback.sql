-- Reversion de 20261231007600_citas_con_tope_por_persona.sql.
-- Quita el tope de citas y la regla de solo cancelarlas, y devuelve a la app lo que podia escribir en `bookings` (20260827130000). No toca ninguna cita, y la web no cambia.
-- Se corre a mano como postgres, entera; se puede repetir.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS appointments_con_tope_trg ON public.appointments;
DROP FUNCTION IF EXISTS public.appointments_con_tope();
DROP TRIGGER IF EXISTS appointments_solo_se_cancela_trg ON public.appointments;
DROP FUNCTION IF EXISTS public.appointments_solo_se_cancela();
GRANT INSERT ON public.bookings TO authenticated;
GRANT UPDATE (fecha, hora_inicio, hora_fin, duracion, estatus, notas, updated_at) ON public.bookings TO authenticated;

COMMIT;
