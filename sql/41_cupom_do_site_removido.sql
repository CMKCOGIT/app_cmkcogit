-- =====================================================================
-- 41_cupom_do_site_removido.sql — o cupom do site volta sozinho até o cliente tirar
--
-- O cupom digitado no "Monte sua solução" (sql/40) é aplicado sozinho na cobrança da
-- solicitação. Antes, só uma vez: na criação da cobrança. Se naquele momento não cabia
-- (ex.: a CMK aprovou R$ 1,00 e o desconto deixaria abaixo do mínimo) e depois o valor
-- mudou, o cliente tinha de digitar o cupom de novo.
-- Agora o servidor tenta de novo sempre que a cobrança está sem cupom (api/checkout.js),
-- a não ser que o CLIENTE tenha removido o cupom do site na etapa de pagamento: isso fica
-- registrado aqui e o cupom não volta mais sozinho (ele ainda pode digitar).
-- Só o servidor grava. Pode rodar de novo.
-- =====================================================================

alter table public.solicitacoes
  add column if not exists cupom_removido_em timestamptz;

comment on column public.solicitacoes.cupom_removido_em is
  'Quando o cliente removeu, na etapa de pagamento, o cupom que veio do site (o cupom não é mais aplicado sozinho).';
