# Recibos por correo (Gmail)

La app manda el recibo de cada pago al correo de la alumna (campo **Correo** de su ficha):

- **Al momento de cobrar o abonar.** Al cobrar hay una casilla **✉ Enviar recibo por correo**, que viene palomeada.
- **Al cerrar la caja** se manda lo que no se haya podido mandar en el momento, por ejemplo por falta de internet o un error.
- **Si quitas la palomita**, la venta queda como **📭 pendiente de recibo**:
  - no se manda sola, ni al cerrar la caja;
  - aparece en Caja → Hoy y en Pendientes y tareas;
  - se manda cuando quieras desde el recibo, con **✉ Enviar por correo**, y deja de estar pendiente.
- **Desde cualquier recibo** se puede mandar o reenviar, también a otro correo. Desde el recibo también se puede marcar uno como «No mandar este recibo».

Cada envío queda registrado: a quién, cuándo y si falló. Así no se manda dos veces el mismo pago.

## 1. Crear la cuenta de Gmail

Gmail **no acepta guiones bajos** en las direcciones, así que `recibos_EsgilaCAR@gmail.com` no se puede crear. Usa, por ejemplo, `recibos.esgilacar@gmail.com` o `recibosesgila@gmail.com`. El nombre que ven los papás como remitente sale de la empresa, por ejemplo "ESGILA CAR".

## 2. Sacar la contraseña de aplicación

Google no deja usar la contraseña normal desde un programa; hace falta una "contraseña de aplicación" de 16 letras.

1. Entra a la cuenta nueva → https://myaccount.google.com/security
2. Activa la **Verificación en 2 pasos**. Es obligatoria para lo siguiente.
3. Ve a https://myaccount.google.com/apppasswords. Escribe el nombre "ESGILA app" y dale **Crear**.
4. Copia las 16 letras que aparecen. No se vuelven a mostrar.

## 3. Ponerla en Supabase (solo una vez)

Hay dos formas.

**Desde la terminal**, en la carpeta del proyecto:

```bash
supabase secrets set GMAIL_USER=recibos.esgilacar@gmail.com GMAIL_APP_PASSWORD=abcdabcdabcdabcd
supabase functions deploy send-receipts
```

**Desde el panel de Supabase**:

1. Abre Edge Functions → Secrets y agrega `GMAIL_USER` y `GMAIL_APP_PASSWORD`.
2. Despliega la función `supabase/functions/send-receipts`.

La contraseña **nunca** se guarda en el código ni en la base de datos.

## 4. Correr la migración

En el SQL Editor, corre `0074_recibos_por_correo.sql`.

## Notas

- Gmail gratis permite unos **500 correos al día**, de sobra para los cobros diarios.
- Una sucursal que no quiera mandar recibos automáticos se apaga con `companies.email_receipts = false`. El botón manual sigue funcionando.
- Si una alumna no tiene correo, el recibo queda marcado "sin correo" y no se manda nada.
- Si la cuenta no está configurada, cerrar la caja funciona igual: solo no se mandan correos.

## Si el correo no es de Gmail

Usa los mismos secretos (`GMAIL_USER` es el correo y `GMAIL_APP_PASSWORD` es su contraseña, o la contraseña de aplicación si el proveedor la pide) y agrega el servidor de salida:

- Outlook / Microsoft 365: `SMTP_HOST=smtp.office365.com`, `SMTP_PORT=587`
- Hosting propio (cPanel, GoDaddy, etc.): el servidor SMTP que te da el proveedor, normalmente con puerto 465
