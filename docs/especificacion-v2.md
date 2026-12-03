# Especificación · CRM Mayoristas v2

Versión de trabajo del 03/12/2026. El documento de negocio completo está en el proyecto "CRM Tomas Oberti" de Claude.

## 1. Contexto
- Unos 120 clientes mayoristas registrados, de los cuales cerca de 80 compraron en 2026.
- Una vendedora.
- Las ventas se facturan en Contabilium, que tiene API REST.

## 2. Regla del mínimo mayorista
- Mínimo: **$1.000.000 con IVA** (parámetro `monto_minimo`). Se compara contra el total con IVA del comprobante.
- **Alta:** el primer pedido tiene que superar el mínimo por sí solo.
- **Ventanas:** cada pedido que cae fuera de una ventana abre una nueva de `dias_ventana` (30) días. Todos los pedidos dentro de ese plazo suman.
- Estados de la ventana:
  - `abierta`: no venció ni llegó al mínimo. Muestra cuánto falta y cuántos días quedan.
  - `cumplida`: la suma llegó al mínimo.
  - `no_cumplida`: venció sin llegar. No dispara ninguna acción; queda en el historial.
- Las notas de crédito restan en la ventana donde caen.
- Tarea automática: ventana `abierta` a la que le quedan `dias_aviso_ventana` días o menos (parámetro, por defecto 7).

## 3. Estados del cliente
- **Captación (manuales):** `prospecto` → `contactado` → `negociando`.
- **Cartera (calculados con los días desde la última compra):**
  - `activo`: `dias_riesgo` (60) días o menos
  - `en_riesgo`: entre `dias_riesgo` y `dias_inactivo` (90)
  - `inactivo`: más de `dias_inactivo`
- `perdido`: manual, con el motivo. Tiene prioridad sobre el cálculo, salvo que vuelva a comprar.
- Un cliente en captación pasa a la cartera con su primer pedido.

## 4. Acción por estado (tabla `estados`)

| Estado | Acción sugerida | Plazo (días) |
|---|---|---|
| prospecto | Primer contacto (llamado o WhatsApp) | 7 |
| contactado | Mandar lista de precios y catálogo | 3 |
| negociando | Hacer seguimiento de la propuesta | 5 |
| activo | Contacto para reposición o novedades | 30 |
| en_riesgo | Llamar para saber por qué no repuso y ofrecer una promo | 3 |
| inactivo | Campaña de reactivación o visita | 7 |
| perdido | Revisar de nuevo | 180 |

Cuando un cliente cambia de estado, se crea una tarea con esa acción y vencimiento = hoy + plazo.

## 5. Tablas
- `clientes`: id, id_contabilium, razon_social, cuit, zona, rubro, vendedor, estado_manual (captación o perdido), motivo_perdido, descuento_especial (0, 5, 10 o 15), notas, creado
- `contactos`: id, cliente_id, nombre, rol, telefono, email
- `pedidos`: id, cliente_id, id_comprobante_contabilium (único), numero, tipo_fc, fecha, total_sin_iva, total_con_iva, unidades
- `pedido_items`: pedido_id, codigo, concepto, cantidad, precio_unitario, subtotal (se guarda ya, se usa más adelante)
- `interacciones`: id, cliente_id, fecha, canal, resultado, notas, usuario
- `tareas`: id, cliente_id, accion, vence, origen (estado / ventana / manual), hecha, hecha_el, usuario
- `estados`: estado, accion_sugerida, plazo_dias
- `parametros`: clave, valor (monto_minimo, dias_ventana, dias_aviso_ventana, dias_riesgo, dias_inactivo, corte_a, corte_b)
- `sincronizaciones`: id, desde, hasta, inicio, fin, comprobantes_leidos, pedidos_nuevos, error
- Se mantienen de la v1: `permitidos`, `movimientos` (cuentas corrientes) y sus políticas.

**Vistas calculadas:** `v_ventanas`, `v_estado_cliente`, `v_indicadores_cliente`, `v_categoria_abc`, `v_comparacion_anual`.

## 6. Indicadores (solo para consultar)
- Por cliente: total del año, cantidad de pedidos, ticket promedio, días promedio entre compras.
- Comparación entre años, por cliente y en total: monto, pedidos y unidades. Se compara el acumulado del año contra el mismo período del año anterior.
- **Categoría A/B/C:** ranking por el total con IVA de los últimos 12 meses. A = el 20% que más compra, B = el 30% siguiente, C = el 50% restante (parámetros `corte_a` = 20 y `corte_b` = 50).

## 7. Sincronización con Contabilium
- Corre en el servidor (Edge Function de Supabase con tarea programada), una vez por día.
- Token: POST `https://rest.contabilium.com/token` (client_credentials, con el correo y la API Key). Ambos se guardan como secretos.
- GET `/api/comprobantes/search?fechaDesde&fechaHasta&page`, con un máximo de 92 días por consulta y resultados paginados.
- Campos: `Id`, `Numero`, `TipoFc`, `FechaEmision`, `IdCliente`, `RazonSocial`, `ImporteTotalNeto`, `ImporteTotalBruto`, `Items[]` (`Codigo`, `Concepto`, `Cantidad`, `PrecioUnitario`, `Subtotal`). Si `Items` no viene en la búsqueda, se usa `/api/comprobantes/getById?id=`.
- Reglas de la sincronización:
  - Quedarse solo con los `IdCliente` cargados en `clientes`.
  - Excluir cotizaciones y presupuestos. El tipo se filtra después de traer los datos, porque la API ignora ese filtro.
  - Las notas de crédito se guardan con montos y unidades negativos.
  - No duplicar comprobantes (clave: `id_comprobante_contabilium`).
- Carga inicial: 2025 y 2026, en tramos de 3 meses.
- Límite: unas 25 consultas cada 10 segundos.
- **Pendiente:** confirmar los nombres de los campos con una prueba real de un mes. Hoy salen del código de una integración pública, no de la documentación oficial.

## 8. Pantallas
- **Hoy:** tareas vencidas y del día, y ventanas abiertas por vencer.
- **Clientes:** lista con filtros por estado y categoría, y ficha con datos, contactos, pedidos, ventanas, interacciones, tareas e indicadores.
- **Parámetros:** editar `parametros` y `estados`.
- **Cuentas corrientes y Movimientos:** se traen tal cual están en la v1.

## 9. Plan de trabajo
1. Especificación y CLAUDE.md (esta rama)
2. Esquema SQL de la v2 en un proyecto de Supabase nuevo
3. Sincronización con Contabilium y prueba con un mes
4. Carga del historial 2025–2026
5. Pantallas
6. Migración de clientes, contactos y movimientos desde la v1
7. Aprobación de Tomás y pase a producción

## 10. Para más adelante
- Umbral de "En riesgo" a medida de cada cliente
- Análisis por producto
- Profundizar Cuentas corrientes
