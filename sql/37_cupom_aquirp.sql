-- =====================================================================
-- 37 · O cupom da parceria Aqui é Rio Preto passa a ser AQUIRP (era AQRP10)
--
-- Troca o código do cupom já cadastrado pelo 36 (mesmo cupom, mesmo id e mesmo
-- desconto de 10%). Depois disso, AQRP10 não é mais aceito.
-- Cobranças já pagas com AQRP10 (se houver) continuam com o código usado na época.
-- Se o AQUIRP já existir, só garante que o AQRP10 não vale mais.
-- Rode depois do 36. Pode rodar de novo sem problema.
-- =====================================================================

update public.cupons
   set codigo = 'AQUIRP', descricao = 'Parceria Aqui é Rio Preto'
 where codigo = 'AQRP10'
   and not exists (select 1 from public.cupons where codigo = 'AQUIRP');

-- AQUIRP já existia (ex.: banco novo com o 36 atualizado): o AQRP10 sai
delete from public.cupons where codigo = 'AQRP10';

insert into public.cupons (codigo, percentual, ativo, descricao)
values ('AQUIRP', 10, true, 'Parceria Aqui é Rio Preto')
on conflict (codigo) do nothing;
