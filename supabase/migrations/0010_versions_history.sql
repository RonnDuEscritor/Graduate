-- Auditoria integral (Fase 3 / "Historial recuperable de versiones").
-- La tabla `versions` y su RLS existen desde 0001; faltaba lo que hace
-- utilizable un historial: listado rapido, limite de etiqueta y una poda
-- para que las copias automaticas no crezcan sin limite (cada snapshot
-- guarda el contenido completo de la tesis).

-- Listado "mas recientes primero" por proyecto.
create index if not exists versions_project_created_idx
  on public.versions (project, created desc);

-- Etiqueta acotada. NOT VALID: no revisa filas antiguas (pudieron crearse
-- sin limite), solo aplica a inserciones y actualizaciones nuevas.
alter table public.versions drop constraint if exists versions_label_len;
alter table public.versions
  add constraint versions_label_len check (label is null or char_length(label) <= 120) not valid;

-- Conserva solo las `p_keep` copias AUTOMATICAS mas recientes del proyecto y
-- borra el resto; las versiones manuales (auto = false) no se tocan nunca.
-- security invoker (por defecto): corre con los permisos de quien llama, asi
-- que la RLS de `versions` impide tocar proyectos ajenos.
create or replace function public.prune_auto_versions(p_project uuid, p_keep integer default 10)
returns integer
language plpgsql
security invoker
as $$
declare
  n integer;
begin
  if p_keep is null or p_keep < 0 then
    raise exception 'p_keep must be >= 0';
  end if;

  with doomed as (
    select id from public.versions
    where project = p_project and auto = true
    order by created desc, id desc
    offset p_keep
  )
  delete from public.versions v using doomed d where v.id = d.id;

  get diagnostics n = row_count;
  return n;
end;
$$;

grant execute on function public.prune_auto_versions(uuid, integer) to authenticated;
