-- ============================================================================
--  Gestión de alquileres — esquema de Supabase
--  Pegar entero en Supabase → SQL Editor → New query → Run.
--  Es idempotente: se puede volver a correr sin romper nada.
-- ============================================================================
--
--  Dos decisiones que explican el resto:
--
--  1. Las columnas se llaman igual que los campos de TypeScript, en camelCase
--     y entre comillas. Es poco idiomático en SQL, pero evita una capa de
--     traducción entre la base y la app, y sobre todo evita romper nombres que
--     ninguna conversión automática maneja bien: "IPC_CBA", "m2", "cbu".
--     Al escribir SQL a mano hay que comillarlos: select "propiedadId" from ...
--
--  2. La clave primaria de cada tabla es (organizacion_id, id), y las claves
--     foráneas llevan las dos columnas. Así la base misma impide que una
--     inmobiliaria referencie una fila de otra: no depende de que la política
--     de seguridad esté bien escrita.
--
--  Las cascadas de borrado son las mismas que hoy hace a mano
--  src/domain/integridad.ts. Acá las hace Postgres.

/* ─────────────────────── Organizaciones y acceso ─────────────────────── */

create table if not exists organizacion (
  id     uuid primary key default gen_random_uuid(),
  nombre text not null,
  creada timestamptz not null default now()
);

create table if not exists miembro (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  usuario_id      uuid not null references auth.users (id) on delete cascade,
  rol             text not null default 'operador'
                  check (rol in ('dueño', 'operador', 'lectura')),
  primary key (organizacion_id, usuario_id)
);

-- A qué organizaciones pertenece quien está pidiendo.
--
-- Va como security definer y no como subconsulta suelta por dos razones: si
-- la política de `miembro` consultara `miembro`, Postgres entra en recursión
-- infinita; y así la consulta se planifica una sola vez por sentencia en vez
-- de una por fila.
create or replace function mis_organizaciones()
returns setof uuid
language sql
security definer
set search_path = public
stable
as $$
  select organizacion_id from miembro where usuario_id = auth.uid()
$$;

-- Las organizaciones donde quien pide puede escribir: dueño u operador. El
-- rol «lectura» ve todo y no toca nada.
create or replace function mis_organizaciones_editables()
returns setof uuid
language sql
security definer
set search_path = public
stable
as $$
  select organizacion_id from miembro
   where usuario_id = auth.uid() and rol in ('dueño', 'operador')
$$;

alter table organizacion enable row level security;
alter table miembro      enable row level security;

drop policy if exists "ver mi organizacion" on organizacion;
create policy "ver mi organizacion" on organizacion
  for select using (id in (select mis_organizaciones()));

drop policy if exists "ver mis membresias" on miembro;
create policy "ver mis membresias" on miembro
  for select using (organizacion_id in (select mis_organizaciones()));

/* ───────────────────────────── Datos del negocio ──────────────────────── */

create table if not exists configuracion (
  organizacion_id            uuid primary key references organizacion (id) on delete cascade,
  "nombre"                   text    not null default '',
  "cuit"                     text    not null default '',
  "telefono"                 text    not null default '',
  "email"                    text    not null default '',
  "comisionAdminPctDefault"  numeric not null default 8,
  "punitorioDiarioPctDefault" numeric not null default 0.15,
  "diasAvisoVencimiento"     integer not null default 5,
  "ultimoRespaldo"           date
);
-- Para las bases creadas antes de que existiera la columna.
alter table configuracion add column if not exists "ultimoRespaldo" date;
-- El último número de recibo dado. Lo mueve solo reservar_recibo(), más abajo.
alter table configuracion add column if not exists "ultimoRecibo" integer not null default 0;

create table if not exists persona (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  id              text not null,
  "nombre"        text not null,
  "roles"         text[] not null default '{}',
  "tipoDoc"       text not null default 'DNI',
  "documento"     text not null default '',
  "email"         text,
  "telefono"      text,
  "domicilio"     text,
  "condicionIVA"  text not null default 'consumidor_final',
  "cbu"           text,
  "notas"         text,
  "activo"        boolean not null default true,
  primary key (organizacion_id, id)
);

create table if not exists propiedad (
  organizacion_id    uuid not null references organizacion (id) on delete cascade,
  id                 text not null,
  "codigo"           text not null,
  "tipo"             text not null,
  "propietarioId"    text not null,
  "calle"            text not null,
  "numero"           text not null,
  "piso"             text,
  "depto"            text,
  "barrio"           text not null default '',
  "ambientes"        integer,
  "dormitorios"      integer,
  "banos"            integer,
  "m2"               numeric,
  "cochera"          boolean not null default false,
  "estado"           text not null default 'disponible',
  "alquilerSugerido" numeric,
  "expensas"         numeric,
  "notas"            text,
  primary key (organizacion_id, id)
);

create table if not exists contrato (
  organizacion_id     uuid not null references organizacion (id) on delete cascade,
  id                  text not null,
  "numero"            text not null,
  "propiedadId"       text not null,
  "inquilinoId"       text not null,
  "garanteIds"        text[] not null default '{}',
  "fechaInicio"       date not null,
  "fechaFin"          date not null,
  "montoInicial"      numeric not null,
  "moneda"            text not null default 'ARS',
  "diaVencimiento"    integer not null default 10,
  "indiceAjuste"      text not null default 'IPC_CBA',
  "mesesAjuste"       integer not null default 3,
  "porcentajeFijo"    numeric,
  "comisionAdminPct"  numeric not null default 8,
  "punitorioDiarioPct" numeric not null default 0.15,
  "estado"            text not null default 'activo',
  "conceptosFijos"    jsonb not null default '[]',
  "deposito"          numeric,
  "notas"             text,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "propiedadId")
    references propiedad (organizacion_id, id) on delete cascade
);

create table if not exists liquidacion (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  id              text not null,
  "numero"        text not null,
  "propietarioId" text not null,
  "periodo"       text not null,
  "fecha"         date not null,
  "items"         jsonb not null default '[]',
  "neto"          numeric not null default 0,
  "moneda"        text not null default 'ARS',
  "estado"        text not null default 'borrador',
  "fechaPago"     date,
  "notas"         text,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "propietarioId")
    references persona (organizacion_id, id) on delete cascade
);

create table if not exists cuota (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  id              text not null,
  "contratoId"    text not null,
  "periodo"       text not null,
  "vencimiento"   date not null,
  "moneda"        text not null default 'ARS',
  "items"         jsonb not null default '[]',
  "total"         numeric not null default 0,
  "estado"        text not null default 'pendiente',
  "liquidacionId" text,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "contratoId")
    references contrato (organizacion_id, id) on delete cascade,
  -- Si se borra la liquidación, la cuota queda sin rendir, no se borra.
  foreign key (organizacion_id, "liquidacionId")
    references liquidacion (organizacion_id, id) on delete set null ("liquidacionId")
);

create table if not exists pago (
  organizacion_id     uuid not null references organizacion (id) on delete cascade,
  id                  text not null,
  "cuotaId"           text not null,
  "fecha"             date not null,
  "monto"             numeric not null,
  "moneda"            text not null default 'ARS',
  "medio"             text not null default 'transferencia',
  "recibo"            text,
  "comprobante"       text,
  "periodosAdeudados" text[],
  "punitorios"        numeric,
  "notas"             text,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "cuotaId")
    references cuota (organizacion_id, id) on delete cascade
);

create table if not exists gasto (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  id              text not null,
  "propiedadId"   text not null,
  "fecha"         date not null,
  "descripcion"   text not null,
  "monto"         numeric not null,
  "moneda"        text not null default 'ARS',
  "categoria"     text not null default 'otro',
  "aCargoDe"      text not null default 'propietario',
  "liquidacionId" text,
  "comprobante"   text,
  "notas"         text,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "propiedadId")
    references propiedad (organizacion_id, id) on delete cascade,
  foreign key (organizacion_id, "liquidacionId")
    references liquidacion (organizacion_id, id) on delete set null ("liquidacionId")
);

create table if not exists novedad (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  id              text not null,
  "contratoId"    text not null,
  "fecha"         date not null,
  "tipo"          text not null default 'otro',
  "titulo"        text not null,
  "detalle"       text,
  "registradoPor" text,
  "resuelta"      boolean not null default false,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "contratoId")
    references contrato (organizacion_id, id) on delete cascade
);

create table if not exists adjunto (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  id              text not null,
  "contratoId"    text not null,
  "novedadId"     text,
  "nombre"        text not null,
  "tipo"          text not null default '',
  "tamano"        bigint not null default 0,
  "fecha"         date not null,
  "descripcion"   text,
  primary key (organizacion_id, id),
  foreign key (organizacion_id, "contratoId")
    references contrato (organizacion_id, id) on delete cascade,
  -- Un adjunto de una novedad se va con ella; el del legajo cuelga del contrato.
  foreign key (organizacion_id, "novedadId")
    references novedad (organizacion_id, id) on delete cascade
);

create table if not exists indice (
  organizacion_id uuid not null references organizacion (id) on delete cascade,
  "periodo"       text not null,
  "ICL"           numeric,
  "IPC"           numeric,
  "IPC_CBA"       numeric,
  "CASA_PROPIA"   numeric,
  "provisorio"    boolean,
  primary key (organizacion_id, "periodo")
);

/* ─────────── Índices de apoyo para las consultas más frecuentes ───────── */

create index if not exists cuota_por_contrato on cuota (organizacion_id, "contratoId");
create index if not exists cuota_por_periodo  on cuota (organizacion_id, "periodo");
create index if not exists pago_por_cuota     on pago (organizacion_id, "cuotaId");
create index if not exists contrato_por_prop  on contrato (organizacion_id, "propiedadId");
create index if not exists gasto_por_prop     on gasto (organizacion_id, "propiedadId");
create index if not exists novedad_por_contrato on novedad (organizacion_id, "contratoId");
create index if not exists adjunto_por_contrato on adjunto (organizacion_id, "contratoId");

/* ──────────────── Lo que no se puede repetir, aunque haya dos usuarios ─── */

-- Una cuota por contrato y mes, y un número de recibo por pago. La app ya lo
-- cuida, pero con varias personas trabajando a la vez la que lo garantiza es
-- la base.
--
-- Si la base ya tiene repetidos (de antes de este control), el índice no se
-- puede crear: se avisa con un NOTICE y se sigue, para no trabar el resto del
-- esquema. Hay que limpiar los repetidos y volver a correr el archivo; la
-- consulta para encontrarlos está en el mismo aviso.
do $$
begin
  if exists (select 1 from cuota group by organizacion_id, "contratoId", "periodo" having count(*) > 1) then
    raise notice 'Hay cuotas repetidas para un mismo contrato y mes: no se crea cuota_unica. Buscalas con: select "contratoId", "periodo", count(*) from cuota group by 1, 2 having count(*) > 1;';
  else
    create unique index if not exists cuota_unica on cuota (organizacion_id, "contratoId", "periodo");
  end if;

  if exists (select 1 from pago where "recibo" is not null group by organizacion_id, "recibo" having count(*) > 1) then
    raise notice 'Hay números de recibo repetidos: no se crea recibo_unico. Buscalos con: select "recibo", count(*) from pago group by 1 having count(*) > 1;';
  else
    create unique index if not exists recibo_unico on pago (organizacion_id, "recibo") where "recibo" is not null;
  end if;
end $$;

/* ──────────────────────────── Seguridad por fila ──────────────────────── */

-- La misma regla para todas: se ve lo de las organizaciones a las que
-- pertenece quien pide, y se escribe solo donde es dueño u operador. Sin
-- sesión, auth.uid() es null y no se ve nada.
do $$
declare t text;
begin
  foreach t in array array[
    'configuracion', 'persona', 'propiedad', 'contrato', 'liquidacion',
    'cuota', 'pago', 'gasto', 'novedad', 'adjunto', 'indice'
  ] loop
    execute format('alter table %I enable row level security', t);
    -- La política única de antes, que dejaba escribir a cualquier miembro.
    execute format('drop policy if exists "solo mi organizacion" on %I', t);
    execute format('drop policy if exists "ver lo de mi organizacion" on %I', t);
    execute format('drop policy if exists "cargar en mi organizacion" on %I', t);
    execute format('drop policy if exists "editar en mi organizacion" on %I', t);
    execute format('drop policy if exists "borrar en mi organizacion" on %I', t);
    execute format(
      'create policy "ver lo de mi organizacion" on %I for select
         using (organizacion_id in (select mis_organizaciones()))', t);
    execute format(
      'create policy "cargar en mi organizacion" on %I for insert
         with check (organizacion_id in (select mis_organizaciones_editables()))', t);
    execute format(
      'create policy "editar en mi organizacion" on %I for update
         using (organizacion_id in (select mis_organizaciones_editables()))
         with check (organizacion_id in (select mis_organizaciones_editables()))', t);
    execute format(
      'create policy "borrar en mi organizacion" on %I for delete
         using (organizacion_id in (select mis_organizaciones_editables()))', t);
  end loop;
end $$;

/* ─────────────────────── Fecha de la última modificación ─────────────── */

-- Cada fila sabe cuándo se tocó por última vez. La pone la base, no la app:
-- así no depende del reloj de cada computadora. Sirve para darse cuenta de
-- que otra persona cambió una fila mientras alguien la tenía abierta.
create or replace function marcar_actualizado()
returns trigger
language plpgsql
as $$
begin
  new."actualizado" := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'configuracion', 'persona', 'propiedad', 'contrato', 'liquidacion',
    'cuota', 'pago', 'gasto', 'novedad', 'adjunto', 'indice'
  ] loop
    execute format('alter table %I add column if not exists "actualizado" timestamptz not null default now()', t);
    execute format('drop trigger if exists marcar_actualizado on %I', t);
    -- También al insertar: si la app manda la columna vacía, igual queda la hora.
    execute format(
      'create trigger marcar_actualizado before insert or update on %I
         for each row execute function marcar_actualizado()', t);
  end loop;
end $$;

/* ───────────────────────── Archivos adjuntos (Storage) ────────────────── */

-- Los PDF y las fotos del legajo no van en una tabla: van al bucket
-- "adjuntos", privado. La fila de `adjunto` es la ficha; el binario vive en
-- Storage bajo la ruta  <organizacion_id>/<id del adjunto>.
--
-- La primera carpeta de la ruta es la organización, y eso es lo que miran
-- las políticas: se lee, sube y borra solo debajo de la carpeta de una
-- inmobiliaria a la que se pertenece. Es la misma regla que las tablas.
--
-- Va dentro de un bloque que primero pregunta si existe Storage: en Supabase
-- siempre está, pero así el esquema también corre en un Postgres pelado.
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'Sin Storage: se saltea el bucket de adjuntos';
    return;
  end if;

  -- 20 MB por archivo, el mismo tope que pone la app (MAXIMO_POR_ARCHIVO).
  insert into storage.buckets (id, name, public, file_size_limit)
  values ('adjuntos', 'adjuntos', false, 20 * 1024 * 1024)
  on conflict (id) do update
    set public = false, file_size_limit = excluded.file_size_limit;

  drop policy if exists "adjuntos: ver los de mi organizacion"    on storage.objects;
  drop policy if exists "adjuntos: subir a mi organizacion"       on storage.objects;
  drop policy if exists "adjuntos: reemplazar en mi organizacion" on storage.objects;
  drop policy if exists "adjuntos: borrar los de mi organizacion" on storage.objects;

  -- Se compara como texto: castear la carpeta a uuid revienta con una ruta
  -- cualquiera, y una política que tira error es peor que una que dice no.
  create policy "adjuntos: ver los de mi organizacion" on storage.objects
    for select to authenticated
    using (bucket_id = 'adjuntos'
           and (storage.foldername(name))[1] in (select o::text from public.mis_organizaciones() o));

  create policy "adjuntos: subir a mi organizacion" on storage.objects
    for insert to authenticated
    with check (bucket_id = 'adjuntos'
                and (storage.foldername(name))[1] in (select o::text from public.mis_organizaciones_editables() o));

  create policy "adjuntos: reemplazar en mi organizacion" on storage.objects
    for update to authenticated
    using (bucket_id = 'adjuntos'
           and (storage.foldername(name))[1] in (select o::text from public.mis_organizaciones_editables() o))
    with check (bucket_id = 'adjuntos'
                and (storage.foldername(name))[1] in (select o::text from public.mis_organizaciones_editables() o));

  create policy "adjuntos: borrar los de mi organizacion" on storage.objects
    for delete to authenticated
    using (bucket_id = 'adjuntos'
           and (storage.foldername(name))[1] in (select o::text from public.mis_organizaciones_editables() o));
end $$;

/* ───────────────────────────── Números de recibo ──────────────────────── */

-- Da el próximo número de recibo de una inmobiliaria y lo deja anotado.
--
-- El insert ... on conflict do update bloquea la fila de configuración: si
-- dos personas cobran en el mismo segundo, la segunda espera a la primera y
-- recibe el número siguiente. El contador nunca baja, así que el número de un
-- pago borrado no se vuelve a dar. Arranca del recibo más alto que ya exista,
-- para empalmar con lo cargado antes de que existiera el contador.
--
-- Es security invoker: corre con los permisos de quien la llama, así que las
-- políticas por fila siguen mandando. La comprobación de membresía es para
-- dar un error claro en vez de un «no hay fila».
create or replace function reservar_recibo(org uuid)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  mayor   integer;
  numero  integer;
begin
  if org is null or org not in (select mis_organizaciones_editables()) then
    raise exception 'Tu usuario no puede cobrar en esa inmobiliaria' using errcode = '42501';
  end if;

  select coalesce(max(nullif(regexp_replace("recibo", '\D', '', 'g'), '')::integer), 0)
    into mayor
    from pago
   where organizacion_id = org;

  insert into configuracion (organizacion_id, "ultimoRecibo")
  values (org, mayor + 1)
  on conflict (organizacion_id) do update
    set "ultimoRecibo" = greatest(configuracion."ultimoRecibo", mayor) + 1
  returning "ultimoRecibo" into numero;

  return numero;
end $$;

/* ─────────────────────────────── Permisos ──────────────────────────────── */

-- Se dan acá, a mano, y no se depende de que el proyecto tenga tildado
-- "Automatically expose new tables" (Supabase recomienda destildarlo).
-- Solo el usuario con sesión (authenticated) toca tablas; las políticas de
-- arriba deciden qué filas. El visitante sin sesión (anon) no toca ninguna.
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  configuracion, persona, propiedad, contrato, liquidacion,
  cuota, pago, gasto, novedad, adjunto, indice
  to authenticated;
-- organizacion y miembro se leen, pero se escriben solo desde el SQL Editor.
grant select on organizacion, miembro to authenticated;
grant execute on function mis_organizaciones() to authenticated;
grant execute on function reservar_recibo(uuid) to authenticated;
grant execute on function mis_organizaciones_editables() to authenticated;

revoke all on all tables in schema public from anon;
revoke execute on function mis_organizaciones() from anon, public;
revoke execute on function reservar_recibo(uuid) from anon, public;
revoke execute on function mis_organizaciones_editables() from anon, public;
