-- 0054  Los eventos ya se pueden editar (nombre, fechas, notas): queda registro de cada cambio.
drop trigger if exists aud_events on public.events;
create trigger aud_events after insert or update on public.events for each row execute function app.audit();
