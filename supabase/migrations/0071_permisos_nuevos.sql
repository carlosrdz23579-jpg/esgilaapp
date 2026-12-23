-- =====================================================================
-- 0071 · Permisos nuevos (van solos en este archivo: Postgres no deja usar un valor nuevo
--        de un tipo en la misma transacción en que se agrega).
--  · manual_punches: registrar a mano a qué hora llegó/salió cada quien (ej. Ángel en recepción).
--  · tasks: crear tareas y asignarlas a otras personas (las propias las puede hacer cualquiera).
-- =====================================================================
alter type app.perm_module add value if not exists 'manual_punches';
alter type app.perm_module add value if not exists 'tasks';
