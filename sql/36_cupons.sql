-- =====================================================================
-- 36 · Cupons de desconto na etapa de pagamento
--
--   cupons      código (sempre em MAIÚSCULAS), % de desconto e ativo/inativo.
--               Só o admin lê e altera (RLS). O cliente nunca lê a tabela: quem
--               valida o código é o servidor (/api/checkout, service_role).
--   pagamentos  o cupom usado fica registrado na própria cobrança:
--               cupom_id          cupom cadastrado (vira null se o cupom for excluído)
--               cupom_codigo      cópia do código usado (fica no histórico mesmo após excluir)
--               cupom_percentual  % aplicado
--               valor_original    valor da cobrança sem o desconto
--               desconto_valor    valor do desconto em R$
--               valor             continua sendo o valor COBRADO (já com o desconto)
--
-- Regras:
--   · um cupom por cobrança (uma coluna só: não cabe um segundo cupom);
--   · sem limite de uso por cliente, CPF, e-mail ou conta;
--   · vale enquanto estiver cadastrado e ativo. Desativar ou excluir impede novas aplicações
--     e não muda cobranças já pagas (o código e o desconto ficam copiados nelas).
--
-- Rode depois do 35. Pode rodar de novo sem problema.
-- =====================================================================

-- Os cupons iniciais só entram quando a tabela nasce: rodar este arquivo de novo não traz de volta
-- um cupom que a equipe excluiu ou renomeou.
select set_config('cmk.cupons_novos', (to_regclass('public.cupons') is null)::text, false);

create table if not exists public.cupons (
  id          uuid primary key default gen_random_uuid(),
  codigo      text not null,
  percentual  numeric(5,2) not null,
  ativo       boolean not null default true,
  descricao   text,
  criado_por  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.cupons drop constraint if exists cupons_codigo_check;
alter table public.cupons add constraint cupons_codigo_check
  check (codigo = upper(codigo) and codigo ~ '^[A-Z0-9_-]{3,40}$');
alter table public.cupons drop constraint if exists cupons_percentual_check;
alter table public.cupons add constraint cupons_percentual_check
  check (percentual > 0 and percentual < 100);
alter table public.cupons drop constraint if exists cupons_descricao_check;
alter table public.cupons add constraint cupons_descricao_check
  check (descricao is null or char_length(descricao) <= 200);

create unique index if not exists uq_cupons_codigo on public.cupons(codigo);

drop trigger if exists trg_touch_cupons on public.cupons;
create trigger trg_touch_cupons before update on public.cupons
  for each row execute function public.touch_updated_at();

alter table public.cupons enable row level security;
drop policy if exists "cupons_admin" on public.cupons;
create policy "cupons_admin" on public.cupons
  for all using (public.is_admin()) with check (public.is_admin());
revoke all on public.cupons from anon;

-- cupons iniciais (parcerias): 10% cada
insert into public.cupons (codigo, percentual, ativo, descricao)
select * from (values
  ('EJNPODJOVENS', 10, true, 'Parceria Pode Jovens'),
  ('AQUIRP',       10, true, 'Parceria Aqui é Rio Preto')
) as v(codigo, percentual, ativo, descricao)
where current_setting('cmk.cupons_novos', true) = 'true'
on conflict (codigo) do nothing;

-- ---------------------------------------------------------------------
-- Cupom registrado na cobrança
-- ---------------------------------------------------------------------
alter table public.pagamentos add column if not exists cupom_id         uuid;
alter table public.pagamentos add column if not exists cupom_codigo     text;
alter table public.pagamentos add column if not exists cupom_percentual numeric(5,2);
alter table public.pagamentos add column if not exists valor_original   numeric(12,2);
alter table public.pagamentos add column if not exists desconto_valor   numeric(12,2);

-- excluir o cupom não apaga nem muda a cobrança: só desfaz a ligação (o código copiado fica)
alter table public.pagamentos drop constraint if exists pagamentos_cupom_id_fkey;
alter table public.pagamentos add constraint pagamentos_cupom_id_fkey
  foreign key (cupom_id) references public.cupons(id) on delete set null;

-- sem cupom: nada preenchido · com cupom: valor cobrado = valor original − desconto
alter table public.pagamentos drop constraint if exists pagamentos_cupom_check;
alter table public.pagamentos add constraint pagamentos_cupom_check check (
  (cupom_codigo is null and cupom_id is null and cupom_percentual is null and valor_original is null and desconto_valor is null)
  or (cupom_codigo is not null and cupom_percentual > 0 and cupom_percentual < 100
      and valor_original > 0 and desconto_valor > 0 and valor = valor_original - desconto_valor)
);

create index if not exists idx_pagamentos_cupom on public.pagamentos(cupom_codigo) where cupom_codigo is not null;

-- o PostgREST (Supabase) passa a enxergar a tabela e as colunas novas na hora
notify pgrst, 'reload schema';
