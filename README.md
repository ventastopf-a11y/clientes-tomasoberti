# Cartera Mayorista · Tomás Oberti Supplies

App para llevar la cartera de clientes mayoristas: seguimientos, recuperación, ingresos de mercadería, compras con sus artículos, cuentas corrientes y movimientos.

- **Frontend:** una sola página (`public/index.html`), sin framework. Se publica en Vercel.
- **Datos:** Supabase (Postgres con tiempo real, login y Storage para los comprobantes). `public/cloud.js` conecta la app con Supabase.
- **Facturas y cotizaciones de Contabilium:** se leen en el navegador, sin costo (pdf.js).

Los datos de clientes **no** se guardan en este repositorio.

## Puesta en marcha

### 1. Supabase
1. Crear un proyecto en [supabase.com](https://supabase.com) (región São Paulo).
2. **SQL Editor → New query:** pegar y correr `supabase/schema.sql`.
3. **SQL Editor → New query:** pegar y correr el archivo de datos exportado (`seed-datos.sql`, no está en el repo).
4. **Authentication → Users → Add user:** crear el usuario de cada persona (email y contraseña, con "Auto Confirm User").
5. **SQL Editor:** habilitar a esas personas:
   ```sql
   insert into public.permitidos (email) values ('persona@ejemplo.com');
   ```
6. **Storage → comprobantes:** subir los comprobantes exportados (el nombre del archivo tiene que quedar igual).
7. **Project Settings → API:** copiar la *Project URL* y la clave *anon public*.

### 2. Vercel
1. **Add New → Project →** importar este repositorio.
2. **Environment Variables:** `SUPABASE_URL` y `SUPABASE_ANON_KEY` (los valores del paso 1.7).
3. **Deploy.** El build (`npm run build`) arma `dist/` con `config.js`.

### 3. Contabilium: facturas de los clientes de la cartera
Se trae solo todos los días. Un cliente nuevo se carga a mano en la app y en la siguiente carga se vincula solo, con sus facturas anteriores. Solo entran facturas, notas de crédito y notas de débito de clientes **que ya están en la cartera**; nunca se crean clientes. El cruce es por Id de Contabilium, CUIT o nombre (el nombre del cliente o "Facturar a nombre de"), y solo cuando hay un único cliente posible. Lo demás queda en **Ajustes → Clientes de Contabilium sin vincular**, para vincularlo a mano o marcarlo como "No es de la cartera".

- La factura entra como compra en la ficha, con número y artículos. Si esa compra ya estaba cargada a mano (mismo número, o mismo monto ±$1 y fecha ±3 días), se completa en vez de duplicarse.
- Las notas de crédito restan de la factura que anulan (o de la última anterior) y las de débito suman. Si la factura queda en cero, sale de la ficha.
- Las compras nuevas entran como **mayoristas**; si alguna fue minorista, se corrige en la ficha.

Pasos, todos en el proyecto de Supabase de la app:
1. **SQL Editor:** correr `supabase/contabilium.sql` (solo agrega tablas nuevas).
2. **Edge Functions → Deploy a new function → Via Editor:** nombre `sincronizar-contabilium`, con los tres archivos de `supabase/functions/sincronizar-contabilium/` (`index.ts`, `cartera.ts` y `contabilium.ts`). Desactivar **"Verify JWT"**.
3. **Edge Functions → Secrets:** `CONTABILIUM_EMAIL`, `CONTABILIUM_API_KEY` y `CLAVE_SINCRONIZACION` (una clave larga inventada). Solo ahí, nunca en el código ni en un chat.
4. **SQL Editor:** abrir `supabase/programar-sincronizacion.sql`, reemplazar `<URL del proyecto>` y `<CLAVE_SINCRONIZACION>` y correrlo (todos los días a las 6:17).
5. En la app, **Ajustes → Contabilium:** "Probar conexión", después "Cargar historial desde 01/01/25" y revisar los sin vincular.

## Seguridad
- La clave *anon* es pública por diseño. Los datos los protegen las políticas de `schema.sql`: solo los emails cargados en `permitidos` pueden leer y escribir.
- La clave *service_role* nunca va en el código ni en Vercel.
