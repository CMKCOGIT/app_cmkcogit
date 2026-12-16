-- =====================================================================
-- 37 · Códigos definitivos dos cupons das parcerias
--   Aqui é Rio Preto: AQUIRP        (era AQRP10)
--   Pode Jovens:      EJNPODJOVENS  (era PODEJOVENS10)
--
-- Troca o código dos cupons já cadastrados pelo 36 (mesmo cupom, mesmo id e mesmo
-- desconto de 10%). Depois disso, AQRP10 e PODEJOVENS10 não são mais aceitos.
-- Cobranças já pagas com um código antigo (se houver) continuam com o código usado na época.
-- Se o código novo já existir, só garante que o antigo não vale mais.
-- Rode depois do 36. Pode rodar de novo sem problema.
-- =====================================================================

update public.cupons
   set codigo = 'AQUIRP', descricao = 'Parceria Aqui é Rio Preto'
 where codigo = 'AQRP10'
   and not exists (select 1 from public.cupons where codigo = 'AQUIRP');

update public.cupons
   set codigo = 'EJNPODJOVENS', descricao = 'Parceria Pode Jovens'
 where codigo = 'PODEJOVENS10'
   and not exists (select 1 from public.cupons where codigo = 'EJNPODJOVENS');

-- o código novo já existia (ex.: banco novo com o 36 atualizado): o antigo sai
delete from public.cupons where codigo in ('AQRP10', 'PODEJOVENS10');

insert into public.cupons (codigo, percentual, ativo, descricao) values
  ('AQUIRP',       10, true, 'Parceria Aqui é Rio Preto'),
  ('EJNPODJOVENS', 10, true, 'Parceria Pode Jovens')
on conflict (codigo) do nothing;
