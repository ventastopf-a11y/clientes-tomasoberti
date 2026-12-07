# Cartera Mayorista · Tomás Oberti Supplies · v2

CRM de clientes mayoristas: qué estado tiene cada cliente, qué hay que hacer con él y cuándo. Las reglas del negocio están en `docs/especificacion-v2.md` y `docs/modelo-logico-v2.md`.

- **Pantallas** (`public/`, sin framework, un archivo por pantalla):
  - `index.html` y `estilos.css`: el armazón y los estilos.
  - `js/app.js`: arranque, pestañas y botones. `js/base.js`: conexión con Supabase. `js/util.js`: formatos y formularios.
  - `js/hoy.js` (Hoy), `js/clientes.js` (lista), `js/ficha.js` y `js/ficha-acciones.js` (ficha del cliente), `js/parametros.js`, `js/cuentas.js` y `js/movimientos.js` (cuentas corrientes, igual que en la v1).
- **Base de datos:** Supabase. `supabase/v2/schema.sql` (tablas y permisos) y `supabase/v2/calculos.sql` (estado, ventanas, categoría A/B/C, indicadores y tareas automáticas: se calculan en la base, no se cargan a mano).
- **Pruebas de los cálculos:** `supabase/v2/pruebas.sql` (en una base de prueba: `psql -f supabase/v2/schema.sql -f supabase/v2/calculos.sql -f supabase/v2/pruebas.sql`).
- **Pase de datos desde la v1:** `node scripts/migrar-v1-a-v2.mjs respaldo.json > seed-v2.sql`. Lo que la v2 no tiene como columna (marcas, forma de pago, pendientes…) queda en las notas del cliente; los prospectos pasan como clientes en captación.

Los datos de clientes **no** se guardan en este repositorio (`seed*.sql` está en `.gitignore`).

## Puesta en marcha de la v2 (proyecto nuevo, sin tocar la v1)

### 1. Supabase: proyecto nuevo
1. En [supabase.com](https://supabase.com) → **New project** (región São Paulo). Nombre sugerido: `cartera-v2`.
2. **SQL Editor → New query:** pegar y correr `supabase/v2/schema.sql`. Después, en otra consulta, `supabase/v2/calculos.sql`.
3. En la v1: **Ajustes → Respaldo → Descargar JSON**. En la compu: `node scripts/migrar-v1-a-v2.mjs respaldo.json > seed-v2.sql` y correr `seed-v2.sql` en el **SQL Editor** del proyecto nuevo.
4. **Authentication → Users → Add user:** el usuario de cada persona (email y contraseña, con "Auto Confirm User").
5. **SQL Editor:** habilitarlas (`movimientos = true` para quien carga pagos):
   ```sql
   insert into public.permitidos (email, movimientos) values ('persona@ejemplo.com', true);
   ```
6. **Storage → comprobantes:** subir los comprobantes de la v1 (el nombre del archivo tiene que quedar igual).
7. **Project Settings → API:** copiar la *Project URL* y la clave *anon public*.

### 2. Vercel: vista previa de la rama v2
1. En el proyecto de Vercel → **Settings → Environment Variables**: cargar `SUPABASE_URL` y `SUPABASE_ANON_KEY` del proyecto nuevo, marcando solo **Preview** y la rama **v2**. Así la v1 (Production) sigue con su base.
2. **Deployments:** volver a desplegar la rama `v2` y abrir su enlace de vista previa.
3. Cuando Tomás apruebe, se pasa `v2` a `main` y se cambian las variables de Production.

### 3. Contabilium: facturas de los clientes de la cartera
Se trae sola todos los días. Solo entran comprobantes (facturas, notas de crédito y débito) de clientes **que ya están en la cartera**; nunca se crean clientes nuevos. El cruce es por Id de Contabilium, CUIT o nombre (razón social o la línea "Facturar a:" de las notas). Lo que no cruza sin dudas queda en **Parámetros → Clientes de Contabilium sin vincular**, para vincularlo a mano o marcarlo como "No es de la cartera".

1. **SQL Editor:** correr `supabase/v2/contabilium.sql`.
2. **Edge Functions → Deploy a new function → Via Editor:** nombre `sincronizar-contabilium`, con los dos archivos de `supabase/functions/sincronizar-contabilium/` (`index.ts` y `contabilium.ts`). En la configuración de la función, **desactivar "Verify JWT"** (la función controla sola quién la llama).
3. **Edge Functions → Secrets:** cargar `CONTABILIUM_EMAIL` (el usuario de Contabilium), `CONTABILIUM_API_KEY` (Contabilium → Configuración → API) y `CLAVE_SINCRONIZACION` (una clave larga inventada). Se cargan solo ahí, nunca en el código ni en el chat.
4. **SQL Editor:** abrir `supabase/v2/programar-sincronizacion.sql`, reemplazar `<URL del proyecto>` y `<CLAVE_SINCRONIZACION>` y correrlo. Queda programada todos los días a las 6:17.
5. En la app, **Parámetros → Contabilium:** "Probar conexión" (no guarda nada), después "Cargar historial desde 01/01/25" y revisar la lista de sin vincular.

Las compras cargadas a mano en la v1 se reemplazan por la factura de Contabilium cuando coinciden cliente, total (±$1) y fecha (±3 días).

## Seguridad
- La clave *anon* es pública por diseño. Los datos los protegen las políticas de `supabase/v2/schema.sql`: solo los emails cargados en `permitidos` pueden leer y escribir, y solo los marcados con `movimientos` cargan pagos.
- La clave *service_role* y la API Key de Contabilium van solo como secretos del servidor, nunca en el código, en el navegador ni en Vercel.
