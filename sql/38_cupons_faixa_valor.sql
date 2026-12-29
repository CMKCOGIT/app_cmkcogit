-- =====================================================================
-- 38 · Desconto do cupom por faixa de valor do serviço
--
-- Cada cupom pode ter duas porcentagens:
--   percentual        desconto para serviços ABAIXO de valor_faixa
--   percentual_faixa  desconto para serviços A PARTIR de valor_faixa
--   valor_faixa       valor do serviço (R$) que muda a porcentagem
-- Sem faixa (valor_faixa e percentual_faixa vazios), o cupom dá sempre "percentual".
-- Quem escolhe a porcentagem é o servidor (lib/cupons.js), pelo valor original da cobrança.
--
-- Parcerias (AQUIRP e EJNPODJOVENS): 10% abaixo de R$ 1.000,00 e 20% a partir de R$ 1.000,00.
-- Rode depois do 37. Pode rodar de novo sem problema.
-- =====================================================================

-- A regra das parcerias só é gravada quando as colunas nascem: rodar de novo não desfaz o que a equipe mudou.
select set_config('cmk.faixa_nova', (not exists (
  select 1 from information_schema.columns where table_schema = 'public' and table_name = 'cupons' and column_name = 'valor_faixa'))::text, false);

alter table public.cupons add column if not exists valor_faixa      numeric(12,2);
alter table public.cupons add column if not exists percentual_faixa numeric(5,2);

alter table public.cupons drop constraint if exists cupons_faixa_check;
alter table public.cupons add constraint cupons_faixa_check check (
  (valor_faixa is null and percentual_faixa is null)
  or (valor_faixa > 0 and percentual_faixa > 0 and percentual_faixa < 100)
);

update public.cupons
   set percentual = 10, valor_faixa = 1000, percentual_faixa = 20
 where codigo in ('AQUIRP', 'EJNPODJOVENS')
   and current_setting('cmk.faixa_nova', true) = 'true';

-- o PostgREST (Supabase) passa a enxergar as colunas novas na hora
notify pgrst, 'reload schema';
