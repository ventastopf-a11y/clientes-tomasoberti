# CRM Mayoristas · Tomás Oberti Supplies

Leé `docs/especificacion-v2.md` antes de tocar código: ahí están las reglas del negocio y el modelo de datos.

## Reglas de trabajo
- **Simple primero.** No sumar funciones que no estén en la especificación. Si algo parece útil, se anota en "Para más adelante" y se pregunta.
- **La v2 se arma en la rama `v2`** y en un proyecto de Supabase aparte. No tocar `main` ni la base de producción hasta que Tomás apruebe el cambio.
- **Los datos viven en tablas con columnas**, no en bloques JSON. Lo que se puede calcular (estado, ventanas, categoría A/B/C, indicadores) se calcula con vistas o funciones SQL, no se guarda a mano.
- **Los parámetros se leen de la tabla `parametros`**, nunca se escriben fijos en el código.
- **La API Key de Contabilium y la clave service_role de Supabase solo van como secretos del servidor.** Nunca en el código, en el navegador ni en el repositorio.
- **Archivos chicos:** separar la interfaz por pantalla. Ningún archivo debería pasar las ~400 líneas.
- **Todo en castellano rioplatense:** la interfaz, los nombres de tablas y columnas y los mensajes de commit.

## Módulos
- **En la v2:** Hoy (tareas), Clientes (lista y ficha), Parámetros, sincronización con Contabilium, Cuentas corrientes y Movimientos (se mantienen como están, se profundizan más adelante).
- **Se sacan:** Ingresos, Viajes, Campañas y Metas.
