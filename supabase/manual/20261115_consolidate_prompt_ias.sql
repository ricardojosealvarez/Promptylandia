-- Preparación: requiere coordinar el despliegue de frontend y proxy.
-- NO EJECUTAR con la versión 1.21.0: todavía escribe una fila por IA.
begin;
lock table public.prompts in access exclusive mode;
create temporary table audited_prompt_groups on commit drop as
select min(id) as canonical_id, array_agg(id order by id) as ids,
       bool_or(upper(trim(ia))='NOTEBOOKLM'
         and created_at >= timestamptz '2026-11-15 19:13:00+00'
         and created_at < timestamptz '2026-11-15 19:14:00+00'
         and coalesce(notas,'') !~* '\mNOTEBOOKLM\M') as remove_batch_notebook
from public.prompts
group by categoria,subcategoria,nombre,prompt,coalesce(notas,''),premium,coalesce(contribuidor,'')
having count(*) > 1;

do $$
begin
  if (select count(*) from audited_prompt_groups) <> 317 then raise exception 'Número inesperado de grupos duplicados'; end if;
  if exists (select 1 from audited_prompt_groups g cross join lateral unnest(g.ids) as item(id) left join public.prompts p on p.id=item.id where p.id is null) then
    raise exception 'La auditoría ha cambiado: faltan filas';
  end if;
  if exists (
    select 1 from audited_prompt_groups g
    join public.prompts anchor on anchor.id=g.canonical_id
    cross join lateral unnest(g.ids) as item(id)
    join public.prompts p on p.id=item.id
    where p.categoria is distinct from anchor.categoria
       or p.subcategoria is distinct from anchor.subcategoria
       or p.nombre is distinct from anchor.nombre
       or p.prompt is distinct from anchor.prompt
       or coalesce(p.notas,'') is distinct from coalesce(anchor.notas,'')
       or p.premium is distinct from anchor.premium
       or coalesce(p.contribuidor,'') is distinct from coalesce(anchor.contribuidor,'')
  ) then raise exception 'La auditoría ha cambiado: hay diferencias en el grupo'; end if;
  if (select count(*) from audited_prompt_groups where remove_batch_notebook) <> 297 then
    raise exception 'Número inesperado de grupos de NotebookLM';
  end if;
end $$;

-- La copia queda fuera del esquema expuesto y permite restaurar todas las filas.
create table private.prompts_before_ia_consolidation as select * from public.prompts;
revoke all on private.prompts_before_ia_consolidation from public, anon, authenticated;

create table public.prompt_ias (
  prompt_id bigint not null references public.prompts(id) on delete cascade,
  ia text not null check (length(trim(ia)) > 0),
  primary key (prompt_id, ia)
);
alter table public.prompt_ias enable row level security;
revoke all on public.prompt_ias from public, anon, authenticated;
grant select on public.prompt_ias to authenticated;
grant all on public.prompt_ias to service_role;
create policy "Approved users can read prompt IAs" on public.prompt_ias
  for select to authenticated using (private.is_approved_or_admin());

insert into public.prompt_ias(prompt_id,ia)
select coalesce(g.canonical_id,p.id), upper(trim(p.ia))
from public.prompts p
left join audited_prompt_groups g on p.id=any(g.ids)
where not (
  coalesce(g.remove_batch_notebook,false)
  and upper(trim(p.ia))='NOTEBOOKLM'
  and p.created_at >= timestamptz '2026-11-15 19:13:00+00'
  and p.created_at < timestamptz '2026-11-15 19:14:00+00'
  and coalesce(p.notas,'') !~* '\mNOTEBOOKLM\M'
)
on conflict do nothing;

do $$ begin
  if (select count(*) from public.prompts p join audited_prompt_groups g on p.id=any(g.ids)
      where g.remove_batch_notebook and upper(trim(p.ia))='NOTEBOOKLM'
      and p.created_at >= timestamptz '2026-11-15 19:13:00+00'
      and p.created_at < timestamptz '2026-11-15 19:14:00+00'
      and coalesce(p.notas,'') !~* '\mNOTEBOOKLM\M') <> 297 then
    raise exception 'Las asignaciones de NotebookLM ya no coinciden con la auditoría';
  end if;
end $$;

delete from public.prompts p using audited_prompt_groups g
where p.id=any(g.ids) and p.id<>g.canonical_id;

-- The API view respects both underlying tables' row-level policies.
create view public.prompt_catalog with (security_invoker=true) as
select p.*, coalesce(array_agg(i.ia order by i.ia) filter (where i.ia is not null), array[]::text[]) as ias
from public.prompts p left join public.prompt_ias i on i.prompt_id=p.id
group by p.id;
revoke all on public.prompt_catalog from public, anon, authenticated;
grant select on public.prompt_catalog to authenticated;

create function public.save_prompt_with_ias(p_id bigint, p_prompt jsonb, p_ias text[])
returns bigint language plpgsql security invoker set search_path = '' as $$
declare result_id bigint;
begin
  if cardinality(p_ias) < 1 or exists (select 1 from unnest(p_ias) x where x is null or btrim(x) = '') then
    raise exception 'At least one IA is required';
  end if;
  if p_id is null then
    insert into public.prompts(categoria,subcategoria,ia,nombre,prompt,notas,premium,contribuidor)
    values(p_prompt->>'categoria',p_prompt->>'subcategoria',upper(trim(p_ias[1])),p_prompt->>'nombre',p_prompt->>'prompt',p_prompt->>'notas',(p_prompt->>'premium')::boolean,p_prompt->>'contribuidor') returning id into result_id;
  else
    update public.prompts set categoria=p_prompt->>'categoria',subcategoria=p_prompt->>'subcategoria',
      ia=upper(trim(p_ias[1])),nombre=p_prompt->>'nombre',prompt=p_prompt->>'prompt',
      notas=p_prompt->>'notas',premium=(p_prompt->>'premium')::boolean,
      contribuidor=case when p_prompt ? 'contribuidor' then p_prompt->>'contribuidor' else contribuidor end
    where id=p_id returning id into result_id;
    if result_id is null then raise exception 'Prompt not found'; end if;
  end if;
  delete from public.prompt_ias where prompt_id=result_id;
  insert into public.prompt_ias(prompt_id,ia)
    select distinct result_id,upper(trim(x)) from unnest(p_ias) x;
  return result_id;
end $$;
revoke all on function public.save_prompt_with_ias(bigint,jsonb,text[]) from public, anon, authenticated;
grant execute on function public.save_prompt_with_ias(bigint,jsonb,text[]) to service_role;

commit;
