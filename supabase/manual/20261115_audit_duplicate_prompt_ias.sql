-- Diagnóstico de solo lectura. No modifica prompts ni etiquetas.
-- El intervalo identifica el lote observado en producción, no prueba por sí
-- solo que cada fila de NotebookLM sea incorrecta.
with grouped as (
  select categoria, subcategoria, nombre, prompt, notas, premium, contribuidor,
         count(*) as filas,
         array_agg(id order by id) as ids,
         array_agg(ia order by id) as ias,
         count(*) filter (where upper(trim(ia)) = 'NOTEBOOKLM') as notebook_rows,
         bool_or(upper(trim(ia)) = 'NOTEBOOKLM'
                 and created_at >= timestamptz '2026-11-15 19:13:00+00'
                 and created_at < timestamptz '2026-11-15 19:14:00+00') as notebook_en_lote,
         coalesce(notas, '') ~* '\mNOTEBOOKLM\M' as notebook_en_notas
  from public.prompts
  group by categoria, subcategoria, nombre, prompt, notas, premium, contribuidor
)
select categoria, subcategoria, nombre, filas, ids, ias,
       notebook_rows, notebook_en_lote, notebook_en_notas
from grouped
where filas > 1 or notebook_en_lote
order by nombre, categoria, subcategoria;
