-- Asistente de IA (Graduate Pro): consentimiento del usuario + limite diario por usuario.
--
-- Por que en la base de datos y no en memoria de la Edge Function: igual que
-- el throttle de gramatica (0003/0005), las instancias de una Edge Function
-- no comparten memoria ni siempre estan "calientes", asi que un contador en
-- memoria no seria un limite real. Aqui el contador y la decision son UNA sola
-- sentencia atomica de Postgres.

-- 1) Consentimiento explicito: el texto de la tesis sale hacia un proveedor
--    externo de IA, asi que la funcion exige que el usuario lo haya aceptado.
--    El propio usuario puede activarlo/desactivarlo (policy profiles_update_own).
alter table public.profiles add column if not exists ai_consent_at timestamptz;

-- 2) Uso diario por usuario (dia en UTC). Sin policies: nadie accede a la
--    tabla directamente; solo las funciones security definer de abajo.
create table if not exists public.ai_usage (
  "user"          uuid    not null references auth.users(id) on delete cascade,
  day             date    not null,
  count           integer not null default 0 check (count >= 0),
  last_request_at timestamptz,
  primary key ("user", day)
);
alter table public.ai_usage enable row level security;

-- 3) Reservas: cada uso consumido genera un id secreto que solo ve quien llama
--    a consume_ai_quota (la Edge Function). Sirve para DEVOLVER el cupo si el
--    proveedor falla, sin exponer una funcion "refund" que cualquiera pudiera
--    llamar en bucle para saltarse el limite.
create table if not exists public.ai_usage_reservations (
  id       uuid primary key default gen_random_uuid(),
  "user"   uuid not null references auth.users(id) on delete cascade,
  day      date not null,
  created  timestamptz not null default now(),
  refunded boolean not null default false
);
alter table public.ai_usage_reservations enable row level security;

-- Consume un uso si (a) no se alcanzo el limite diario y (b) pasaron al menos
-- p_min_interval_ms desde la ultima peticion (protege tambien el limite por
-- minuto del proveedor gratuito). Todo en un solo UPDATE condicional: no hay
-- hueco entre "comprobar" y "consumir" para dos peticiones simultaneas.
create or replace function public.consume_ai_quota(p_limit integer, p_min_interval_ms integer default 3000)
returns table (allowed boolean, reason text, used integer, remaining integer, reservation uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_day  date := (now() at time zone 'utc')::date;
  v_row  public.ai_usage%rowtype;
  v_res  uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if p_limit is null or p_limit < 1 then
    raise exception 'invalid limit';
  end if;

  insert into public.ai_usage ("user", day, count) values (v_uid, v_day, 0)
  on conflict ("user", day) do nothing;

  update public.ai_usage u
     set count = u.count + 1, last_request_at = now()
   where u."user" = v_uid and u.day = v_day
     and u.count < p_limit
     and (u.last_request_at is null
          or u.last_request_at <= now() - (p_min_interval_ms || ' milliseconds')::interval)
  returning * into v_row;

  if found then
    insert into public.ai_usage_reservations ("user", day) values (v_uid, v_day) returning id into v_res;
    -- limpieza oportunista de reservas viejas
    delete from public.ai_usage_reservations where created < now() - interval '3 days';
    return query select true, 'ok'::text, v_row.count, greatest(p_limit - v_row.count, 0), v_res;
    return;
  end if;

  select * into v_row from public.ai_usage u where u."user" = v_uid and u.day = v_day;
  if v_row.count >= p_limit then
    return query select false, 'quota_exceeded'::text, v_row.count, 0, null::uuid;
  else
    return query select false, 'too_fast'::text, v_row.count, greatest(p_limit - v_row.count, 0), null::uuid;
  end if;
end;
$$;

-- Devuelve el uso asociado a una reserva (una sola vez por reserva, y solo si
-- pertenece al usuario que llama). Se usa cuando el proveedor de IA falla.
create or replace function public.refund_ai_quota(p_reservation uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  update public.ai_usage_reservations r
     set refunded = true
   where r.id = p_reservation and r."user" = auth.uid() and not r.refunded
  returning r.day into v_day;

  if not found then
    return false;
  end if;

  update public.ai_usage u
     set count = greatest(u.count - 1, 0)
   where u."user" = auth.uid() and u.day = v_day;
  return true;
end;
$$;

-- Estado sin consumir nada (para mostrar "te quedan N usos hoy").
create or replace function public.ai_quota_status(p_limit integer)
returns table (used integer, remaining integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_used integer;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  select coalesce(u.count, 0) into v_used
    from (select 1) s
    left join public.ai_usage u on u."user" = auth.uid() and u.day = (now() at time zone 'utc')::date;
  return query select v_used, greatest(p_limit - v_used, 0);
end;
$$;

revoke all on function public.consume_ai_quota(integer, integer) from public, anon;
revoke all on function public.refund_ai_quota(uuid) from public, anon;
revoke all on function public.ai_quota_status(integer) from public, anon;
grant execute on function public.consume_ai_quota(integer, integer) to authenticated;
grant execute on function public.refund_ai_quota(uuid) to authenticated;
grant execute on function public.ai_quota_status(integer) to authenticated;
