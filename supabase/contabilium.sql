-- Conexión con Contabilium · Cartera Mayorista (v1)
-- Se corre una vez en Supabase → SQL Editor. Solo agrega tablas nuevas: no cambia ni borra nada de lo que ya existe.
-- Las facturas de los clientes de la cartera se guardan directo en su ficha (clientes.data → compras);
-- estas tablas guardan lo que no cruzó con ningún cliente y el registro de cada carga.

-- Comprobantes de clientes de Contabilium que no se pudieron cruzar con la cartera (para vincular a mano)
create table if not exists public.contabilium_pendientes (
  id_comprobante text primary key,
  id_cliente text not null,
  razon_social text not null default '',
  cuit text,
  numero text not null default '',
  tipo text not null default '',
  fecha date,
  total numeric(16, 2) not null default 0,
  creado timestamptz not null default now()
);
create index if not exists contabilium_pendientes_cliente_idx on public.contabilium_pendientes (id_cliente);

-- Clientes de Contabilium marcados como "No es de la cartera": sus comprobantes no se vuelven a mostrar
create table if not exists public.contabilium_ignorados (
  id_cliente text primary key,
  razon_social text not null default '',
  creado timestamptz not null default now()
);

-- Registro de cada carga (la diaria y las del historial)
create table if not exists public.contabilium_cargas (
  id bigint generated always as identity primary key,
  inicio timestamptz not null default now(),
  fin timestamptz,
  desde date not null,
  hasta date not null,
  leidos int not null default 0,
  nuevas int not null default 0,
  completadas int not null default 0,
  vinculados int not null default 0,
  error text
);

-- Un renglón por cliente de Contabilium sin vincular, con lo que compró
create or replace view public.contabilium_sin_vincular with (security_invoker = true) as
  select id_cliente,
         max(razon_social) as razon_social,
         max(cuit) as cuit,
         count(*) as comprobantes,
         sum(case when tipo ilike 'NC%' then -total else total end) as total,
         max(fecha) as ultima
  from public.contabilium_pendientes
  group by id_cliente;

-- ---------- seguridad: el equipo solo lee; escribe únicamente la función del servidor ----------
alter table public.contabilium_pendientes enable row level security;
alter table public.contabilium_ignorados enable row level security;
alter table public.contabilium_cargas enable row level security;
drop policy if exists leer on public.contabilium_pendientes;
create policy leer on public.contabilium_pendientes for select to authenticated using (public.es_permitido());
drop policy if exists leer on public.contabilium_ignorados;
create policy leer on public.contabilium_ignorados for select to authenticated using (public.es_permitido());
drop policy if exists leer on public.contabilium_cargas;
create policy leer on public.contabilium_cargas for select to authenticated using (public.es_permitido());
grant select on public.contabilium_pendientes, public.contabilium_ignorados, public.contabilium_cargas, public.contabilium_sin_vincular to authenticated;
revoke all on public.contabilium_pendientes, public.contabilium_ignorados, public.contabilium_cargas, public.contabilium_sin_vincular from anon;

-- La función del servidor usa el rol service_role. En los proyectos nuevos de Supabase no recibe permisos solo:
-- se los damos explícitamente (desde la app nadie gana permisos con esto).
grant usage on schema public to service_role;
grant select, insert, update, delete on public.clientes to service_role;
grant select, insert, update, delete on public.contabilium_pendientes, public.contabilium_ignorados, public.contabilium_cargas to service_role;
grant select on public.contabilium_sin_vincular to service_role;
grant usage, select on all sequences in schema public to service_role;
