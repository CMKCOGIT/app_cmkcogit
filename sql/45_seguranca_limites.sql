-- =====================================================================
-- 45 · Limites contra abuso (auditoria: grupo C)
--
--   1. Solicitações novas: no máximo 15 por hora por cliente, conferido no banco
--      (pedidos ao mesmo tempo não passam do limite).
--   2. Cupom: tentativas de código ERRADO contadas por endereço (site) ou por conta (pagamento).
--      Guarda só um código embaralhado do endereço, nunca o IP.
--   3. Orçamento da Jornada MVP: uma geração por vez (jornadas.gerando_em).
--
-- Rode depois do 44. Pode rodar de novo sem problema. O app funciona antes e depois dele.
-- =====================================================================

-- 1. ------------------------------------------------------------------
create or replace function public.solicitacoes_limite_hora()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('solicitacoes:' || new.cliente_id::text));
  if (select count(*) from public.solicitacoes where cliente_id = new.cliente_id and created_at > now() - interval '1 hour') >= 15 then
    raise exception 'limite_solicitacoes_hora' using errcode = 'PT429';  -- o PostgREST responde 429
  end if;
  return new;
end;
$$;
revoke all on function public.solicitacoes_limite_hora() from public, anon, authenticated;
drop trigger if exists trg_solicitacoes_limite_hora on public.solicitacoes;
create trigger trg_solicitacoes_limite_hora before insert on public.solicitacoes
  for each row execute function public.solicitacoes_limite_hora();

-- 2. ------------------------------------------------------------------
create table if not exists public.cupom_tentativas (
  id         bigint generated always as identity primary key,
  chave      text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_cupom_tentativas on public.cupom_tentativas(chave, created_at desc);
alter table public.cupom_tentativas enable row level security;
revoke all on public.cupom_tentativas from anon, authenticated;  -- só o servidor

-- Reserva uma tentativa ANTES de consultar o código (null = passou do limite).
-- Código certo: o servidor apaga a reserva (cupom_tentativa_certa), então só os erros contam.
create or replace function public.cupom_reservar_tentativa(p_chave text, p_max int, p_janela_min int)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('cupom:' || p_chave));
  if (select count(*) from public.cupom_tentativas
       where chave = p_chave and created_at > now() - make_interval(mins => p_janela_min)) >= p_max then
    return null;
  end if;
  if random() < 0.02 then delete from public.cupom_tentativas where created_at < now() - interval '1 day'; end if;
  insert into public.cupom_tentativas (chave) values (left(p_chave, 100)) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.cupom_reservar_tentativa(text, int, int) from public, anon, authenticated;
grant execute on function public.cupom_reservar_tentativa(text, int, int) to service_role;

create or replace function public.cupom_tentativa_certa(p_id bigint)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.cupom_tentativas where id = p_id;
$$;
revoke all on function public.cupom_tentativa_certa(bigint) from public, anon, authenticated;
grant execute on function public.cupom_tentativa_certa(bigint) to service_role;

-- 3. ------------------------------------------------------------------
alter table public.jornadas add column if not exists gerando_em timestamptz;
comment on column public.jornadas.gerando_em is 'Orçamento sendo gerado agora (evita duas gerações ao mesmo tempo). Vazio quando termina.';

notify pgrst, 'reload schema';
