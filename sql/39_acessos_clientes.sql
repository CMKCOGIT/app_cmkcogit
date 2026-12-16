-- =====================================================================
-- 39_acessos_clientes.sql — aviso por e-mail quando um CLIENTE acessa a plataforma
--
-- Cada acesso (visita) de cliente vira uma linha aqui e um e-mail para
-- contato@cmkcogit.com.br (api/notificacoes.js, acao "registrar_acesso"; lib/acessos.js).
-- "Acesso" = visita: enquanto o cliente continua usando (sinal a cada poucos minutos),
-- é o mesmo acesso; depois de 30 minutos sem sinal, a próxima abertura é um acesso novo.
-- Administradores não geram acesso nem e-mail.
--
-- Só o servidor (service_role) grava; o admin pode ler (RLS). Pode rodar de novo.
-- =====================================================================

create table if not exists public.acessos_clientes (
  id               bigint generated always as identity primary key,
  cliente_id       uuid not null references public.profiles(id) on delete cascade,
  created_at       timestamptz not null default now(),   -- início do acesso
  ultimo_sinal_em  timestamptz not null default now(),   -- último sinal do mesmo acesso
  pagina           text,                                  -- página por onde entrou
  dispositivo      text,                                  -- ex.: "Celular · Android · Chrome"
  email_status     text not null default 'pendente'       -- pendente | enviado | sem_configuracao | erro
);

create index if not exists idx_acessos_clientes_cliente on public.acessos_clientes(cliente_id, ultimo_sinal_em desc);

alter table public.acessos_clientes enable row level security;
drop policy if exists "acessos_clientes_admin_leitura" on public.acessos_clientes;
create policy "acessos_clientes_admin_leitura" on public.acessos_clientes
  for select using (public.is_admin());
revoke all on public.acessos_clientes from anon;
revoke insert, update, delete on public.acessos_clientes from authenticated;

-- Registra o sinal de acesso. Devolve o id do NOVO acesso (o servidor manda o e-mail)
-- ou null quando é o mesmo acesso de antes (sinal dentro da janela: nada de e-mail).
-- O lock por cliente evita dois e-mails quando duas abas abrem ao mesmo tempo.
create or replace function public.registrar_acesso_cliente(
  p_cliente uuid, p_pagina text, p_dispositivo text, p_janela_min int default 30
) returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_atual bigint;
  v_novo  bigint;
begin
  perform pg_advisory_xact_lock(hashtext('acesso_cliente:' || p_cliente::text));

  select id into v_atual
    from public.acessos_clientes
   where cliente_id = p_cliente
     and ultimo_sinal_em > now() - make_interval(mins => greatest(p_janela_min, 1))
   order by ultimo_sinal_em desc
   limit 1;

  if v_atual is not null then
    update public.acessos_clientes set ultimo_sinal_em = now() where id = v_atual;
    return null;
  end if;

  insert into public.acessos_clientes (cliente_id, pagina, dispositivo)
  values (p_cliente, left(p_pagina, 80), left(p_dispositivo, 80))
  returning id into v_novo;
  return v_novo;
end $$;

revoke all on function public.registrar_acesso_cliente(uuid, text, text, int) from public, anon, authenticated;
grant execute on function public.registrar_acesso_cliente(uuid, text, text, int) to service_role;

notify pgrst, 'reload schema';
