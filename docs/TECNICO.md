# Documento técnico — App administrativa ESGILA

Para quien tenga que mantener, desplegar o revisar la app sin haberla construido. Las decisiones de diseño originales están en `ARQUITECTURA.md`, el uso diario en el manual (`docs/manual/`) y la configuración de correo en `correo-recibos.md`.

Última revisión: 23/12/2026 (hasta la migración 0077).

---

## 1. Qué es

Es una aplicación web para administrar ESGILA: alumnas, cobranza, caja, inventario, personal, checador, nómina, gastos, reportes y comunicación interna. Funciona con varias empresas: ESGILA Viñedos, ESGILA CAR, la tiendita y las que se agreguen.

| Pieza | Tecnología | Dónde vive |
|---|---|---|
| Interfaz | React 18 + TypeScript + Tailwind, compilado con Vite | `apps/web` (sitio estático) |
| Base de datos, usuarios, archivos y tiempo real | Supabase (Postgres 15+, Auth, Storage, Realtime) | Proyecto de Supabase de ESGILA |
| Lógica de cálculo pura (nómina, checador, cobros, efectivo) | TypeScript sin dependencias | `packages/domain/src` |
| Funciones de servidor | Supabase Edge Functions (Deno) | `supabase/functions` (hoy solo `send-receipts`) |
| Código | GitHub | `carlosrdz23579-jpg/esgilaapp`, rama `main` |

**Principio central:** la interfaz solo oculta cosas; quien niega es la base de datos. Cada tabla tiene RLS y la UI nunca es la defensa.

---

## 2. Mapa del repositorio

```
apps/web/
  index.html, public/            logo, ícono
  src/main.tsx, App.tsx          arranque y pantalla de entrada (Login.tsx)
  src/components/Shell.tsx       menú, módulos, navegación, contadores
  src/components/*.tsx           una pantalla por módulo (Caja, Payroll, Attendance, Reports, Expenses, Tasks…)
  src/lib/                       utilidades compartidas (ver §5)
packages/domain/src/             cálculos puros + pruebas (*.test.ts)
supabase/migrations/             0001…0077, en orden; se agregan, no se editan
supabase/functions/send-receipts recibos por correo
supabase/seed/                   carga inicial (empresas, calendarios)
supabase/tests/                  checks.sql (pruebas de BD) y supabase_stub.sql (simula auth/storage)
scripts/test-db.sh               corre todas las migraciones y pruebas en un Postgres desechable
docs/                            este documento, arquitectura, manual, correo
```

---

## 3. Reglas de datos (no romperlas)

- **Dinero en centavos enteros** (`bigint`, columnas `*_cents`). Nunca flotantes.
- **Tiempo trabajado en minutos enteros.** Porcentajes de descuento en puntos base (25 % = 2500).
- **Fechas y horas de México** (`America/Mexico_City`). En SQL se usa `app.today_mx()`.
- **Todo dato de negocio lleva `company_id`.** El selector de empresa de la UI solo filtra; el acceso real lo da RLS.
- **Nada se borra.** Se cancela o anula con motivo (`cancelled_at` + `cancel_reason`, `revoked_at`, `hidden_at`). Hay triggers que impiden `DELETE`. Las únicas excepciones son tablas de relación: eventos de un producto y reparto por producto.
- **Historial:** `audit_log` guarda cada alta y cambio por trigger, con quién y cuándo. Solo la ve el director.
- **Versiones de nómina:** cada recálculo crea una versión; las anteriores se pueden consultar o restaurar.

---

## 4. Base de datos

### 4.1 Tablas por área (98 tablas, 16 vistas)

| Área | Tablas principales |
|---|---|
| Empresas y configuración | `companies`, `company_fiscal_entities`, `departments`, `groups`, `pay_schedules`, `payment_methods`, `card_terminals` |
| Usuarios y permisos | `app_users`, `permission_grants`, `audit_log` |
| Empleados | `employees`, `employee_compensation_history` (sueldo, protegido), `compensation_concepts`, `employee_work_schedules`, `schedule_exceptions`, `employee_state_history`, `employee_notes` |
| Checador y asistencia del personal | `checker_imports`, `checker_punches`, `checker_ids`, `attendance_reviews`, `manual_punches`, `day_offs`, `staff_attendance`, `absence_contacts` |
| Nómina | `payroll_runs`, `payroll_versions`, `payroll_lines`, `payroll_confirmations`, `deductions`, `extra_earnings`, `loans`, `loan_payments`, `loan_skips`, `pay_deliveries`, `hour_prices` |
| Clases y maestros | `class_groups`, `class_teachers`, `class_changes`, `warmup_*`, `planning_files`, `indicators`, `indicator_marks` |
| Alumnas | `students`, `families`, `student_enrollments`, `student_status_log`, `student_attendance`, `student_notes`, `trial_classes` |
| Planes y cobranza | `plans`, `plan_prices`, `discipline_rules`, `billing_rules`, `annual_fees`, `subscriptions`, `subscription_members` (alumna → grupo), `subscription_adjustments`, `subscription_pauses`, `plan_prepayments`, `adjustment_skips`, `payment_reminders` |
| Caja | `cash_sessions`, `sales`, `sale_lines`, `sale_payments`, `proofs` (comprobantes), `folio_counters`, `receipt_counters`, `receipt_emails`, `cash_reconciliations` |
| Banco | `bank_statements`, `bank_movements`, `bank_links` |
| Productos e inventario | `products`, `product_events`, `stock_moves` (con autorización), `product_splits`, `profit_applications` |
| Gastos y eventos | `expenses` (con autorización y reparto), `expense_categories`, `recurring_expenses`, `events` |
| Comunicación | `announcements`, `announcement_reads`, `chat_threads`, `chat_members`, `chat_messages`, `calendar_events`, `event_targets`, `parent_feedback`, `tasks`, `task_notes` |
| Importaciones EVO (temporales) | `evo_imports`, `evo_concepts` |

Las vistas más usadas son `sale_balances` (saldo por recibo), `stock_levels` (existencias; solo lo autorizado) y `paid_months`. Todas usan `security_invoker`, es decir, respetan el RLS de quien consulta.

### 4.2 Esquemas

- `public`: tablas, vistas y las funciones que la app llama con `supabase.rpc(...)`.
- `app`: funciones internas como `has_perm`, `is_director`, `can_cash`, `audit`, los triggers `guard_*` y los cálculos. PostgREST no expone este esquema.

### 4.3 Patrones que se repiten

- **`guard_*` (trigger BEFORE):** valida lo que RLS no puede expresar. Por ejemplo: «solo se revoca, no se edita», «nadie se da permisos a sí mismo» o «no puedes confirmar la nómina de otro».
- **Funciones `security definer`:** para operaciones de varios pasos (cobrar, cancelar, cerrar caja, autorizar). Todas revisan el permiso al inicio y fijan `search_path`.
- **Banderas de sesión** (`set_config('app.algo','on',true)`): permiten que una función autorizada haga un cambio que el guard normalmente bloquea. Ejemplos: `app.purchase_review` y `app.payroll_fn`.
- **Valores nuevos de enum** (permisos nuevos): van en su propia migración antes de usarse. Ejemplo: 0071 antes de 0072.

---

## 5. Interfaz (apps/web)

- **`Shell.tsx`:** la lista `MODULES` define el menú, sus secciones y quién las ve. Para agregar una pantalla, se agrega ahí.
- **Navegación entre módulos:** se hace con el evento `esgila:go` (`'modulo:seccion'`). Antes de disparar el evento, la pestaña destino se guarda en `localStorage` como `esgila:<clave>.tab`.
- **`lib/auth.tsx` → `useAuth()`:** da el usuario, las empresas, `companyId` (o `'all'`) y `can(modulo, accion)`. `can` es solo para mostrar u ocultar.
- **`lib/supabase.ts`:** el cliente, con la llave **publishable/anon**. La llave `service_role` jamás va en la web.
- **Otras utilidades de `lib/`:**
  - `usePersisted`: estado que sobrevive a recargar, en `localStorage`.
  - `useCached`: caché de reportes que solo se recarga con «Actualizar».
  - `owed.ts`: cálculo de adeudos.
  - `attendanceData.ts`: checador más inhábiles y registro manual.
  - `unread.ts`: contadores rojos.
  - `exportXlsx.ts`: exportar a Excel.
- **Modo oscuro:** clase `dark` en `<html>`, con reglas en `index.css`. Están generadas para todos los colores de Tailwind; si se usa un color nuevo, ya tiene su versión oscura.
- **`packages/domain`:** se importa como `@domain/...`. Cualquier regla de cálculo (nómina, retardos, cobros) va ahí, con su prueba.

---

## 6. Seguridad

### 6.1 Modelo
- **Roles** (`app_users.role`): `director`, `admin`, `rrhh`, `empleado`.
- **Permisos** (`permission_grants`): módulo × acción × alcance (empresa, departamento, grupo o empleado). `has_perm()` los evalúa en cada política.
- **Reglas en la base de datos:**
  - el director tiene todo;
  - RR. HH. nunca recibe permisos de dinero;
  - nadie se asigna permisos a sí mismo;
  - nadie da un permiso mayor que el suyo;
  - solo un director cambia roles o activa y desactiva a otro director;
  - debe quedar al menos un director activo.
- **Archivos:** 4 buckets privados (`avatars`, `fotos-alumnas`, `comprobantes`, `planeaciones`). El acceso se revisa por ruta (la primera carpeta es el `company_id` o el usuario) y se sirve con URLs firmadas de corta duración.

### 6.2 Revisión del 23/12/2026
Revisé todas las tablas, políticas, funciones, grants y buckets, más la función de correo y la interfaz. `npm audit` no encontró vulnerabilidades. Lo que encontré y corregí en la migración **0077**:

| Hallazgo | Riesgo | Corrección |
|---|---|---|
| 15 políticas de actualización con `with check (true)`, en gastos, eventos, tareas, notas, planeaciones, etc. | **Medio.** Alguien con permiso en una sucursal podía mover un registro a otra cambiando su `company_id`. | La fila nueva debe cumplir la misma regla que la vieja. |
| `folio_counters` y `receipt_counters` sin RLS y con permisos de escritura | **Medio.** Un usuario podía alterar la numeración de folios y recibos, o hacer que los cobros fallaran. | RLS activado y sin acceso directo; solo las funciones de cobro los mueven. |
| `student_credit()` sin revisar permiso | **Bajo.** Con el ID de una alumna se podía consultar su saldo a favor. | Exige permiso de caja, cobranza o alumnas en su sucursal. |
| `group_load`, `group_taken` y `plan_price_at` sin revisar sesión | **Bajo.** Cupos y precios visibles sin estar activo. | Exigen usuario activo. |
| Todas las funciones de la API ejecutables por `anon` (el permiso por omisión de Postgres) | **Bajo.** Aun así revisaban permiso, pero no hace falta exponerlas. | Solo `authenticated`; las funciones futuras tampoco quedan abiertas. |
| Planeación personal aceptaba `employee_id` vacío | **Bajo.** Se podían crear registros basura. | Ahora es obligatorio. |
| Un usuario con permiso de Usuarios podía desactivar a un director y cambiar correo o id | **Medio.** | Solo un director activa o desactiva a otro director; correo e id no se cambian. |
| `audit_log` con permisos de escritura para usuarios | **Bajo.** RLS ya lo impedía. | Revocados. |
| Buckets sin límite de tamaño ni tipo | **Bajo.** Archivos enormes o de cualquier tipo. | Fotos de hasta 5 MB (jpg, png o webp), comprobantes de hasta 15 MB (imagen o PDF), planeaciones de hasta 25 MB. |

Lo que revisé y está bien:
- No hay `dangerouslySetInnerHTML` ni `eval`, así que no hay riesgo de inyección de HTML (XSS) en la app.
- La función de correo escapa el HTML que manda.
- Las vistas respetan RLS.
- Las funciones definer fijan `search_path`.
- No hay llaves secretas en el código.
- `.env.local` no se sube al repositorio.

### 6.3 Lo que se configura en Supabase, fuera del código (revisar)
1. **Auth:**
   - contraseña mínima de 8 caracteres o más;
   - «Leaked password protection» activado;
   - confirmación de correo activada;
   - verificación en 2 pasos (MFA) para directores y administración.
2. **Registro abierto:** cualquiera puede crear una cuenta, pero queda pendiente y no ve nada hasta que un director la activa. Si no se usa, se puede cerrar el registro en Auth.
3. **Llaves:** la `service_role` solo vive en los secretos de las Edge Functions. Si alguna vez se compartió, hay que rotarla en Settings → API.
4. **Respaldos:** confirmar que los respaldos diarios estén activos (plan Pro: 7 días; con PITR, por minuto). Probar una restauración al menos una vez.

---

## 7. Variables y secretos

| Dónde | Nombre | Qué es |
|---|---|---|
| `apps/web/.env.local` (no se sube) y el hosting | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | URL y llave pública del proyecto |
| Secretos de Edge Functions | `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Cuenta que manda los recibos |
| Secretos de Edge Functions (opcional) | `SMTP_HOST`, `SMTP_PORT` | Si el correo no es Gmail |
| Automáticos de Supabase | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Los usa `send-receipts` |

---

## 8. Cómo se trabaja

### 8.1 Probar antes de subir
```bash
# Lógica pura
cd packages/domain/src && node --experimental-strip-types --test *.test.ts
# Base de datos: todas las migraciones y pruebas en Postgres 16 desechable
scripts/test-db.sh
# Interfaz
cd apps/web && npm ci && npx tsc -p tsconfig.json --noEmit && npm run build
```
`checks.sql` simula usuarios con distintos permisos y comprueba que cada regla de seguridad niegue lo que debe. Cada migración nueva agrega su prueba ahí, y se registra en la lista de repetibles de `test-db.sh` (todas deben poder correrse dos veces).

### 8.2 Migraciones
- Se numeran en orden: `00NN_nombre.sql`. **Nunca se edita una que ya se corrió en producción**; se corrige con una nueva.
- **Hoy** se corren a mano en el SQL Editor de Supabase, en orden.
- **Recomendado:**
  1. Un segundo proyecto de Supabase de pruebas (gratis), donde se corre primero.
  2. Pasarlas con la CLI: `supabase link` y luego `supabase db push`. La CLI lleva el registro de cuáles ya se aplicaron y evita saltarse o repetir una.
- Las que agregan valores a un enum van solas y antes de las que los usan (0017, 0029, 0035, 0071).

### 8.3 Edge Functions
```bash
supabase functions deploy send-receipts
supabase secrets set GMAIL_USER=... GMAIL_APP_PASSWORD=...
```

### 8.4 Desplegar la interfaz
`npm run build` genera `apps/web/dist`, que es un sitio estático. Se sube al hosting configurado con las dos variables `VITE_*`. En el menú lateral aparece «versión dd/mm/aa hh:mm» con la fecha de compilación, para saber qué versión tiene abierta cada quien.

> Pendiente de documentar: en qué servicio está publicado el sitio y quién tiene acceso.

---

## 9. Operación

| Tarea | Cómo |
|---|---|
| Dar acceso a alguien | Se registra, y un director lo activa en Configuración → Usuarios y permisos, con su rol y permisos por sucursal. |
| Quitar acceso | En Usuarios, desactivar la cuenta. Sus permisos y su historial se conservan. |
| Saber quién cambió algo | `audit_log` (director): tabla, fila, antes y después, usuario y hora. |
| Agregar una sucursal o la tiendita | Empresas y sucursales → nueva empresa, con sus formas de pago, categorías y permisos. |
| Un cobro quedó mal | Se cancela con motivo, y si no es tuyo lo autoriza quien tenga Caja → Configurar. Nunca se edita. |
| Restaurar datos | Respaldos de Supabase (Database → Backups). Restaurar sobrescribe todo: hacerlo primero en el proyecto de pruebas. |
| Un correo no llegó | Arriba del recibo se ve el estado. La tabla `receipt_emails` guarda el error. Los logs están en Edge Functions → send-receipts → Logs. |

---

## 10. Riesgos conocidos y deuda técnica

1. **Migraciones a mano sobre producción:** es el riesgo más grande hoy (ver §8.2).
2. **Cálculos en el navegador:**
   - Algunos reportes (Resumen, Retención) y los adeudos (`owed.ts`) bajan los datos y calculan en el navegador.
   - Con miles de alumnas o varios años de historial se pondrán lentos.
   - Cuando pase, hay que moverlos a funciones o vistas SQL.
3. **Dos conceptos de «evento»:** `events` (ventas y utilidad) y `calendar_events` (calendario). Conviene unificarlos.
4. **Importaciones de EVO:** se pueden retirar cuando ya no se usen.
5. **Correo:** depende de Gmail y su límite de unos 500 al día. Si crece, conviene un servicio transaccional (Resend, SES).
6. **Sin monitoreo de errores en producción:** conviene agregar Sentry o similar.
7. **`README.md`:** su tabla de migraciones llega solo a la 0028. Este documento es la referencia vigente.
