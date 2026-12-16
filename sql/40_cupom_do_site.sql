-- =====================================================================
-- 40_cupom_do_site.sql — cupom digitado no "Monte sua solução" (site)
--
-- O cliente digita o cupom no fim do "Monte sua solução" (site); o site confere na
-- plataforma (GET /api/solicitacoes?cupom=CODIGO) e manda o código junto no link #cfg=.
-- Ao criar a solicitação, o servidor confere de novo e guarda aqui QUAL cupom veio do site.
-- O desconto é aplicado sozinho quando a cobrança da solicitação é criada (api/checkout.js),
-- com as mesmas regras do cupom digitado na etapa de pagamento (lib/cupons.js): só vale se
-- o cupom ainda estiver ativo, a faixa (10% / 20%) é a do valor aprovado pela CMK e o
-- cliente pode remover o cupom na etapa de pagamento.
--
-- cupom_id segue o cupom mesmo se o admin renomear (vale o nome novo). Excluir o cupom
-- limpa o cupom_id (o código fica só como registro do que o cliente digitou).
-- Só o servidor grava (o cliente só lê as próprias solicitações pelo RLS). Pode rodar de novo.
-- =====================================================================

alter table public.solicitacoes
  add column if not exists cupom_id uuid references public.cupons(id) on delete set null,
  add column if not exists cupom_codigo text;

alter table public.solicitacoes drop constraint if exists solicitacoes_cupom_codigo_check;
alter table public.solicitacoes add constraint solicitacoes_cupom_codigo_check
  check (cupom_codigo is null or cupom_codigo ~ '^[A-Z0-9_-]{3,40}$');

create index if not exists idx_solicitacoes_cupom on public.solicitacoes(cupom_id) where cupom_id is not null;

-- Cupom renomeado pelo admin: só o nome novo vale, então a solicitação passa a mostrar o novo nome
create or replace function public.cupom_renomeado_nas_solicitacoes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.solicitacoes set cupom_codigo = new.codigo
   where cupom_id = new.id and cupom_codigo is distinct from new.codigo;
  return new;
end;
$$;
revoke all on function public.cupom_renomeado_nas_solicitacoes() from public, anon, authenticated;

drop trigger if exists trg_cupom_renomeado_solicitacoes on public.cupons;
create trigger trg_cupom_renomeado_solicitacoes
  after update of codigo on public.cupons
  for each row when (old.codigo is distinct from new.codigo)
  execute function public.cupom_renomeado_nas_solicitacoes();
