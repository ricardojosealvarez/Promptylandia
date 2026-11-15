-- Migration plan for rows currently tagged as Multiples.
-- Run in Supabase SQL Editor. The transaction aborts unless exactly 319 legacy
-- rows are found, so review/update that guard if the production count changed.
begin;

create temporary table multiples_migration_source on commit drop as
select *
from public.prompts
where upper(trim(ia)) = 'MULTIPLES'
for update;

do $$
declare
  source_count integer;
begin
  select count(*) into source_count from multiples_migration_source;
  if source_count <> 319 then
    raise exception 'Expected 319 Multiples rows, found %; transaction aborted', source_count;
  end if;
end;
$$;

create temporary table multiples_migration_targets on commit drop as
with named_ias as (
  select s.id,
         array(
           select distinct upper(m[1])
           from regexp_matches(
             coalesce(s.notas, ''),
             '\m(CHATGPT|CLAUDE|GEMINI|GROK|NOTEBOOKLM|PERPLEXITY)\M',
             'gi'
           ) as m
           order by upper(m[1])
         ) as ias
  from multiples_migration_source s
), resolved as (
  select s.*,
         case
           when cardinality(n.ias) > 0 then n.ias
           when lower(trim(s.categoria)) = lower('Imágenes / Vídeo') then array['CHATGPT','GEMINI']::text[]
           else array['CHATGPT','CLAUDE','GEMINI','GROK','NOTEBOOKLM','PERPLEXITY']::text[]
         end as target_ias
  from multiples_migration_source s
  join named_ias n using (id)
)
select r.id as source_id, target_ia
from resolved r
cross join lateral unnest(r.target_ias) as target_ia;

-- Preserve the existing row id for the first target, then insert the rest.
create temporary table multiples_migration_ranked on commit drop as
select source_id,
       target_ia,
       row_number() over (partition by source_id order by target_ia) as target_rank
from multiples_migration_targets;

update public.prompts p
set ia = o.target_ia
from multiples_migration_ranked o
where p.id = o.source_id
  and o.target_rank = 1;

insert into public.prompts (categoria, subcategoria, ia, nombre, prompt, notas, premium, contribuidor)
select p.categoria, p.subcategoria, t.target_ia, p.nombre, p.prompt, p.notas, p.premium, p.contribuidor
from multiples_migration_source s
join multiples_migration_targets t on t.source_id = s.id
join public.prompts p on p.id = s.id
join multiples_migration_ranked r on r.source_id=t.source_id and r.target_ia=t.target_ia
where r.target_rank > 1;

-- Review counts in the SQL editor result before committing. The final count
-- must equal the number of expanded IA labels, with no remaining Multiples.
select count(*) as remaining_multiples
from public.prompts
where upper(trim(ia)) = 'MULTIPLES';

commit;
