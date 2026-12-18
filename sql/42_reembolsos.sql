-- =====================================================================
-- 42_reembolsos.sql — pedidos de REEMBOLSO do cliente
--
-- Em Pagamentos, numa cobrança paga, o cliente clica em "Pedir reembolso", escolhe o motivo
-- e explica. O pedido ganha um protocolo (REE-2026-0001) e um prazo de resposta da CMK
-- (dias úteis, lib/reembolsos.js). A equipe é avisada no sino (e por e-mail, pelo servidor).
--
--   solicitado  -> em_analise -> estornado (a CMK aprovou e o Mercado Pago devolveu o dinheiro)
--                             -> aprovado  (aprovado; o Mercado Pago ainda está processando o estorno)
--                             -> recusado  (com a resposta da CMK)
--   solicitado/em_analise -> cancelado (o próprio cliente desistiu do pedido)
--
-- O estorno é feito pela plataforma (api: /api/reembolso, POST /v1/payments/{id}/refunds no
-- Mercado Pago). Estorno feito direto no painel do Mercado Pago também fecha o pedido: quando a
-- cobrança vira "reembolsado" (aplicar_pagamento_mp), o pedido aberto vira "estornado".
-- O cliente é avisado no sino a cada mudança (gatilho abaixo).
--
-- Só o servidor (service_role) grava; o cliente lê os próprios pedidos e o admin lê todos.
-- Rode depois do 41. Pode rodar de novo.
-- =====================================================================

create sequence if not exists public.seq_reembolso;

create table if not exists public.reembolsos (
  id             uuid primary key default gen_random_uuid(),
  codigo         text not null unique
                 default 'REE-' || to_char(now() at time zone 'America/Sao_Paulo', 'YYYY') || '-' || lpad(nextval('public.seq_reembolso')::text, 4, '0'),
  pagamento_id   uuid not null references public.pagamentos(id) on delete cascade,
  cliente_id     uuid not null references public.profiles(id) on delete cascade,
  valor          numeric(12,2) not null check (valor > 0),
  metodo         text,                                   -- como foi pago (pix, cartao, boleto, outro)
  motivo         text not null,
  detalhes       text,
  status         text not null default 'solicitado',
  responder_ate  date not null default public.somar_dias_uteis((now() at time zone 'America/Sao_Paulo')::date, 5),
  resposta       text,                                   -- mensagem da CMK para o cliente
  analisado_por  uuid references public.profiles(id) on delete set null,
  analisado_em   timestamptz,
  mp_refund_id   text,
  estornado_em   timestamptz,
  cancelado_em   timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

alter table public.reembolsos drop constraint if exists reembolsos_motivo_check;
alter table public.reembolsos add constraint reembolsos_motivo_check
  check (motivo in ('desistencia', 'nao_atendeu', 'atraso', 'cobranca_duplicada', 'valor_errado', 'outro'));
alter table public.reembolsos drop constraint if exists reembolsos_status_check;
alter table public.reembolsos add constraint reembolsos_status_check
  check (status in ('solicitado', 'em_analise', 'aprovado', 'estornado', 'recusado', 'cancelado'));
alter table public.reembolsos drop constraint if exists reembolsos_detalhes_check;
alter table public.reembolsos add constraint reembolsos_detalhes_check
  check (detalhes is null or char_length(detalhes) <= 2000);

create index if not exists idx_reembolsos_cliente on public.reembolsos(cliente_id, created_at desc);
create index if not exists idx_reembolsos_status on public.reembolsos(status, created_at desc);
-- um pedido em aberto por cobrança (dois cliques não duplicam)
create unique index if not exists uq_reembolso_aberto
  on public.reembolsos(pagamento_id) where status in ('solicitado', 'em_analise', 'aprovado');

drop trigger if exists trg_touch_reembolsos on public.reembolsos;
create trigger trg_touch_reembolsos before update on public.reembolsos
  for each row execute function public.touch_updated_at();

alter table public.reembolsos enable row level security;
drop policy if exists "reembolsos_select" on public.reembolsos;
create policy "reembolsos_select" on public.reembolsos
  for select using (cliente_id = auth.uid() or public.is_admin());
revoke all on public.reembolsos from anon;
revoke insert, update, delete on public.reembolsos from authenticated;

-- ---------------------------------------------------------------------
-- Avisos no sino: equipe (pedido novo) e cliente (cada mudança)
-- ---------------------------------------------------------------------
create or replace function public.notificar_reembolso()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_desc   text;
  v_titulo text;
  v_msg    text;
begin
  select descricao into v_desc from public.pagamentos where id = new.pagamento_id;

  if tg_op = 'INSERT' then
    insert into public.notificacoes (usuario_id, tipo, titulo, mensagem, link, metadados)
    select a.id, 'reembolso_solicitado',
           'Pedido de reembolso ' || new.codigo || ': ' || public.brl_texto(new.valor),
           coalesce(v_desc, 'Cobrança') || ' · responder até ' || to_char(new.responder_ate, 'DD/MM/YYYY'),
           'admin-pagamentos.html?ver=reembolsos',
           jsonb_build_object('reembolso_id', new.id, 'pagamento_id', new.pagamento_id)
      from public.profiles a where a.role = 'admin';

    insert into public.notificacoes (usuario_id, tipo, titulo, mensagem, link, metadados)
    values (new.cliente_id, 'reembolso', 'Recebemos seu pedido de reembolso (' || new.codigo || ')',
            'A CMK responde até ' || to_char(new.responder_ate, 'DD/MM/YYYY') || '. Acompanhe em Pagamentos.',
            'pagamentos.html?reembolso=' || new.id,
            jsonb_build_object('reembolso_id', new.id, 'status', new.status));
    return new;
  end if;

  if new.status is not distinct from old.status then return new; end if;

  v_titulo := case new.status
    when 'em_analise' then 'Seu pedido de reembolso ' || new.codigo || ' está em análise'
    when 'aprovado'   then 'Reembolso aprovado: o estorno está a caminho'
    when 'estornado'  then 'Estorno feito: ' || public.brl_texto(new.valor) || ' devolvidos'
    when 'recusado'   then 'Pedido de reembolso ' || new.codigo || ' não aprovado'
    else null end;
  if v_titulo is null then return new; end if;  -- cancelado pelo próprio cliente: sem aviso

  v_msg := case new.status
    when 'em_analise' then 'A equipe está analisando. Resposta até ' || to_char(new.responder_ate, 'DD/MM/YYYY') || '.'
    when 'aprovado'   then 'O Mercado Pago está processando a devolução para a forma de pagamento usada.'
    when 'estornado'  then 'O Mercado Pago devolveu o valor para a forma de pagamento usada. Veja os prazos em Pagamentos.'
    else coalesce(nullif(trim(new.resposta), ''), 'Veja a resposta da equipe em Pagamentos.') end;

  insert into public.notificacoes (usuario_id, tipo, titulo, mensagem, link, metadados)
  values (new.cliente_id, 'reembolso', v_titulo, left(v_msg, 600), 'pagamentos.html?reembolso=' || new.id,
          jsonb_build_object('reembolso_id', new.id, 'status', new.status));
  return new;
end;
$$;

drop trigger if exists trg_notificar_reembolso on public.reembolsos;
create trigger trg_notificar_reembolso
  after insert or update of status on public.reembolsos
  for each row execute function public.notificar_reembolso();

-- ---------------------------------------------------------------------
-- Cobrança estornada (pela plataforma ou direto no painel do Mercado Pago):
-- o pedido em aberto dessa cobrança fica "estornado"
-- ---------------------------------------------------------------------
create or replace function public.fechar_reembolso_estornado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'reembolsado' and old.status is distinct from 'reembolsado' then
    update public.reembolsos
       set status = 'estornado', estornado_em = coalesce(estornado_em, now())
     where pagamento_id = new.id and status in ('solicitado', 'em_analise', 'aprovado');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_fechar_reembolso_estornado on public.pagamentos;
create trigger trg_fechar_reembolso_estornado
  after update of status on public.pagamentos
  for each row execute function public.fechar_reembolso_estornado();

-- tempo real para a tela do admin e do cliente (ignora se já estiver na publicação)
do $$
begin
  alter publication supabase_realtime add table public.reembolsos;
exception when others then null;
end $$;
