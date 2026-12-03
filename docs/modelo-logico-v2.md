# Modelo lógico · CRM Mayoristas v2

**Tomás Oberti Supplies** · Versión del 03/12/2026

Este documento describe **qué guarda el CRM, cómo se relacionan los datos y qué reglas calculan cada cosa**. No habla de pantallas ni de código: es el mapa de la lógica que tiene que respetar cualquier implementación.

---

## 1. Contexto del negocio

| Dato | Valor |
|---|---|
| Clientes mayoristas registrados | ~120 |
| Clientes que compraron en 2026 | ~80 |
| Personas que usan el CRM | Tomás y una vendedora |
| Sistema de facturación | Contabilium (con API) |
| Descuentos especiales | 0%, 5%, 10% o 15% sobre la lista (solo informativo) |

**Objetivo de la v2:** saber en qué estado está cada cliente mayorista, qué hay que hacer con él y cuándo, con las ventas cargadas solas desde Contabilium.

---

## 2. Mapa de entidades

```mermaid
erDiagram
  CLIENTES ||--o{ CONTACTOS : tiene
  CLIENTES ||--o{ PEDIDOS : compra
  PEDIDOS ||--o{ PEDIDO_ITEMS : detalla
  CLIENTES ||--o{ INTERACCIONES : registra
  CLIENTES ||--o{ TAREAS : genera
  CLIENTES ||--o{ MOVIMIENTOS : "cuenta corriente"
  ESTADOS ||--o{ TAREAS : "sugiere acción"
```

Hay tres tipos de datos:

- **Cargados por personas:** clientes, contactos, interacciones, tareas manuales, parámetros y movimientos de cuenta corriente.
- **Traídos de Contabilium:** pedidos y el detalle de sus ítems.
- **Calculados, nunca cargados a mano:** estado del cliente, ventanas del mínimo, categoría A/B/C, indicadores y comparación entre años.

---

## 3. Entidades

### 3.1 CLIENTES
Un registro por cliente mayorista.

| Campo | Qué es | Origen |
|---|---|---|
| id | Identificador interno | Automático |
| id_contabilium | El IdCliente en Contabilium. Es el puente con las ventas | Manual o al migrar |
| razon_social | Nombre del cliente | Manual |
| cuit | CUIT | Manual |
| zona | Zona o localidad | Manual |
| rubro | Tipo de negocio | Manual |
| vendedor | Quién lo atiende | Manual |
| estado_manual | Solo para prospecto, contactado, negociando o perdido. Vacío si está en cartera | Manual |
| motivo_perdido | Por qué se perdió | Manual |
| descuento_especial | 0, 5, 10 o 15 | Manual (solo consulta) |
| notas | Observaciones libres | Manual |

### 3.2 CONTACTOS
Varias personas por cliente: dueño, comprador, pagos, etc.

| Campo | Qué es |
|---|---|
| cliente_id | A qué cliente pertenece |
| nombre, rol | Quién es y qué hace |
| telefono, email | Cómo contactarlo |

### 3.3 PEDIDOS
Un registro por comprobante de Contabilium. **Es el motor del CRM:** de acá salen la última compra, el estado, las ventanas, la categoría y los indicadores.

| Campo | Qué es | Campo en Contabilium |
|---|---|---|
| cliente_id | Cliente del CRM | Se cruza por IdCliente |
| id_comprobante_contabilium | Clave única, evita duplicados | Id |
| numero | Número de comprobante | Numero |
| tipo_fc | Factura o nota de crédito | TipoFc |
| fecha | Fecha de emisión | FechaEmision |
| total_con_iva | **Se usa para el mínimo y la categoría** | ImporteTotalBruto |
| total_sin_iva | Para consulta | ImporteTotalNeto |
| unidades | Suma de cantidades de los ítems | Σ Items.Cantidad |

Las **notas de crédito** se guardan con monto y unidades **negativos**, así restan en todos los cálculos.

### 3.4 PEDIDO_ITEMS
El detalle por producto de cada pedido: código, concepto, cantidad, precio unitario y subtotal. Se guarda desde el principio, pero se usa más adelante para el análisis por producto.

### 3.5 INTERACCIONES
El historial de cada contacto con el cliente.

| Campo | Qué es |
|---|---|
| cliente_id, fecha | Con quién y cuándo |
| canal | Llamado, WhatsApp, visita, mail |
| resultado | Qué pasó |
| notas, usuario | Detalle y quién lo cargó |

### 3.6 TAREAS
Lo que hay que hacer, con fecha límite.

| Campo | Qué es |
|---|---|
| cliente_id | Con quién |
| accion | Qué hay que hacer |
| vence | Para cuándo |
| origen | `estado` (automática por cambio de estado), `ventana` (automática por mínimo) o `manual` |
| hecha, hecha_el, usuario | Si se cumplió, cuándo y quién |

### 3.7 ESTADOS (tabla de reglas)
Define la acción y el plazo de cada estado. Se edita desde Parámetros.

| Estado | Acción sugerida | Plazo (días) |
|---|---|---|
| prospecto | Primer contacto (llamado o WhatsApp) | 7 |
| contactado | Mandar lista de precios y catálogo | 3 |
| negociando | Hacer seguimiento de la propuesta | 5 |
| activo | Contacto para reposición o novedades | 30 |
| en_riesgo | Llamar para saber por qué no repuso y ofrecer una promo | 3 |
| inactivo | Campaña de reactivación o visita | 7 |
| perdido | Revisar de nuevo | 180 |

### 3.8 PARAMETROS
Todos los números del negocio viven acá y se cambian sin tocar el código.

| Clave | Valor inicial | Para qué |
|---|---|---|
| monto_minimo | 1.000.000 | Mínimo mayorista, **con IVA** |
| dias_ventana | 30 | Duración de cada ventana del mínimo |
| dias_aviso_ventana | 7 | Cuántos días antes del cierre se avisa si falta plata |
| dias_riesgo | 60 | Desde cuántos días sin compra pasa a En riesgo |
| dias_inactivo | 90 | Desde cuántos días sin compra pasa a Inactivo |
| corte_a | 20 | % de clientes en categoría A |
| corte_b | 50 | % acumulado hasta el final de la B (A + B) |

### 3.9 MOVIMIENTOS (cuenta corriente)
Se trae tal cual está en la v1: deudas, entregas y ajustes por cliente, con el saldo calculado. Se profundiza más adelante.

### 3.10 SINCRONIZACIONES
Registro de cada vez que se traen datos de Contabilium: rango de fechas, cuántos comprobantes se leyeron, cuántos pedidos nuevos entraron y si hubo errores. Sirve para controlar que la carga automática funcione.

---

## 4. Reglas de negocio

### 4.1 Estado del cliente

El estado se decide en este orden:

```
1. ¿Tiene estado_manual = perdido?
     → PERDIDO, salvo que haya comprado después de marcarlo (vuelve a la cartera)
2. ¿Tiene algún pedido?
     NO → usa su estado_manual: PROSPECTO, CONTACTADO o NEGOCIANDO
     SÍ → calcula días desde la última compra:
            ≤ dias_riesgo (60)                 → ACTIVO
            > dias_riesgo y ≤ dias_inactivo    → EN RIESGO
            > dias_inactivo (90)               → INACTIVO
```

```mermaid
flowchart LR
  P[Prospecto] --> C[Contactado] --> N[Negociando] --> A[Activo]
  A -->|más de 60 días| R[En riesgo]
  R -->|más de 90 días| I[Inactivo]
  R -->|vuelve a comprar| A
  I -->|vuelve a comprar| A
  I -.->|manual| X[Perdido]
  X -->|vuelve a comprar| A
```

- Los estados de **captación** (prospecto, contactado, negociando) se cambian a mano.
- Los de **cartera** (activo, en riesgo, inactivo) se calculan solos todos los días.
- **Perdido** se marca a mano con un motivo.

### 4.2 Mínimo mayorista y ventanas

**Alta:** para pasar de Negociando a Activo, el primer pedido tiene que ser de `monto_minimo` o más **por sí solo**.

**Mantenimiento con ventanas de 30 días:**

```
Para cada cliente, recorriendo sus pedidos por fecha:
  si no hay ventana abierta, o el pedido cae después del cierre de la anterior:
      abrir ventana nueva → inicio = fecha del pedido
                            cierre = inicio + dias_ventana
  sumar el total_con_iva del pedido a la ventana
```

| Estado de la ventana | Condición |
|---|---|
| **Cumplida** | La suma llegó a `monto_minimo` |
| **Abierta** | No llegó y hoy ≤ fecha de cierre. Muestra cuánto falta y cuántos días quedan |
| **No cumplida** | No llegó y ya pasó la fecha de cierre. Queda en el historial, sin acciones |

Si el cliente vuelve después de una ventana No cumplida, su próximo pedido abre una ventana nueva y se le vuelve a exigir el mínimo.

**Ejemplo:**

| Fecha | Pedido | Ventana | Acumulado | Estado |
|---|---|---|---|---|
| 01/03 | $600.000 | Nº 1 (01/03 → 31/03) | $600.000 | Abierta, faltan $400.000 |
| 20/03 | $500.000 | Nº 1 | $1.100.000 | Cumplida |
| 15/05 | $700.000 | Nº 2 (15/05 → 14/06) | $700.000 | Abierta |
| 14/06 | — | Nº 2 | $700.000 | No cumplida al cerrar |

### 4.3 Tareas automáticas

| Disparador | Tarea | Vence |
|---|---|---|
| El cliente cambia de estado | La acción sugerida del nuevo estado (tabla ESTADOS) | Hoy + plazo del estado |
| Una tarea de estado se marca hecha y el cliente sigue en el mismo estado | Se repite la acción | Hoy + plazo del estado |
| Ventana abierta a la que le quedan `dias_aviso_ventana` días o menos | "Completar el mínimo: faltan $X" | Fecha de cierre de la ventana |

- Una sola tarea pendiente por cliente y por origen. No se duplican.
- Si el cliente cambia de estado, la tarea pendiente del estado anterior se cierra sola.
- Las tareas manuales se crean y se cierran a mano.

### 4.4 Categoría A/B/C

```
1. Sumar el total_con_iva de los últimos 12 meses de cada cliente
2. Ordenar de mayor a menor (solo clientes con compras)
3. Primer 20% (corte_a)            → A
   Siguiente hasta el 50% (corte_b) → B
   Resto                            → C
```

- Se usan **12 meses móviles**, no el año calendario, para que en enero no queden todos en C.
- Se usan **porcentajes**, no montos fijos, para que la inflación no desarme la clasificación.
- Con ~80 clientes con compras: unos 16 A, 24 B y 40 C.

### 4.5 Indicadores por cliente (solo consulta)

| Indicador | Cálculo |
|---|---|
| Última compra | Fecha del último pedido |
| Total del año | Σ total_con_iva del año en curso |
| Cantidad de pedidos | Cantidad de facturas del año (las notas de crédito no cuentan como pedido) |
| Ticket promedio | Total del año ÷ cantidad de pedidos |
| Días promedio entre compras | Promedio de días entre pedidos consecutivos |
| Unidades del año | Σ unidades del año en curso |

### 4.6 Comparación entre años

Por cliente y en total, en **tres medidas**: monto, cantidad de pedidos y unidades.

```
Acumulado del año actual (01/01 → hoy)
          vs.
Mismo período del año anterior (01/01 → misma fecha del año anterior)
```

Se compara contra el mismo período y no contra el año completo, para no parecer siempre peor. Las unidades y los pedidos permiten ver el crecimiento real sin el efecto de la inflación.

---

## 5. Carga automática desde Contabilium

```mermaid
flowchart LR
  A[Contabilium API] -->|comprobantes del período| B[Sincronización diaria]
  B --> C{¿IdCliente está en CLIENTES?}
  C -->|No: minorista| D[Se descarta]
  C -->|Sí| E{¿Es factura o nota de crédito?}
  E -->|Cotización / presupuesto| D
  E -->|Sí| F{¿Ya existe el comprobante?}
  F -->|Sí| D
  F -->|No| G[Se guarda en PEDIDOS + ITEMS]
```

| Aspecto | Definición |
|---|---|
| Frecuencia | Una vez por día, del lado del servidor |
| Consulta | Comprobantes por rango de fechas, de a 92 días como máximo, paginados |
| Filtro de clientes | Solo los IdCliente cargados en CLIENTES |
| Filtro de tipos | Solo facturas y notas de crédito. El tipo se filtra después de traer los datos |
| Duplicados | Se evitan con `id_comprobante_contabilium` |
| Carga inicial | 2025 y 2026, en tramos de 3 meses |
| Credenciales | Correo y API Key de Contabilium, guardadas solo como secreto del servidor |
| Control | Cada ejecución queda registrada en SINCRONIZACIONES |

**Extra posible:** listar los clientes que no están en CLIENTES y facturaron más que el mínimo, como candidatos a prospecto mayorista.

---

## 6. Qué queda afuera de la v2

| Se saca | Queda para más adelante |
|---|---|
| Ingresos de mercadería | Umbral de "En riesgo" a medida de cada cliente |
| Viajes | Análisis por producto (los ítems ya se guardan) |
| Campañas de mensajes | Profundizar cuentas corrientes |
| Metas y resultados | |

---

## 7. Pendientes

- [ ] Crear el proyecto de Supabase para la v2
- [ ] Separar las variables de Preview en Vercel
- [ ] Confirmar las credenciales de la API de Contabilium
- [ ] Prueba real de un mes para confirmar los nombres de los campos de la API
- [ ] Exportar los clientes de la v1 para la migración
