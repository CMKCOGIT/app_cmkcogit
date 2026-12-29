-- =====================================================================
-- 43 · Segurança das cobranças (auditoria: grupo A)
--
--   1. aplicar_pagamento_mp:
--      · o valor da cobrança (antes do cupom) tem que ser o valor aprovado HOJE na solicitação.
--        Link antigo pago depois de a CMK mudar o preço vai para revisão (valor_divergente);
--      · compra principal estornada/contestada: pagar um extra não volta o projeto para "pago";
--      · a equipe é avisada de contestação (chargeback) e de estorno feito fora da plataforma;
--      · estorno de renovação cobrada no cartão é reconhecido pelo número do pagamento;
--      · o mesmo aviso repetido não enche pagamento_eventos.
--   2. Assinaturas: renovação estornada volta o período; compra estornada cancela o plano.
--   3. Renovação no cartão: a contagem de cobranças fica presa à assinatura do Mercado Pago
--      que a gerou (ligar/desligar o cartão durante a rotina diária não registra pagamento falso)
--      e cada cobrança guarda o número do pagamento.
--   4. Funcionalidade: cobrança em aberto acompanha o preço do catálogo; desativada, é cancelada.
--      ATENÇÃO: ao rodar, cobranças de funcionalidade em aberto com preço antigo passam ao atual.
--
-- Rode depois do 42. Pode rodar de novo sem problema. O app funciona antes e depois dele.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Aplicar o pagamento (substitui a versão do sql/33)
-- ---------------------------------------------------------------------
create or replace function public.aplicar_pagamento_mp(
  p_pagamento_id   uuid,
  p_mp_payment_id  text,
  p_status         text,
  p_status_detalhe text,
  p_metodo         text,
  p_valor          numeric,
  p_moeda          text,
  p_pago_em        timestamptz,
  p_origem         text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  pg       public.pagamentos%rowtype;
  s        public.solicitacoes%rowtype;
  v_res    text;
  v_proj   uuid;
  v_item   text;
  v_nome   text;
  v_tipo   text;
  v_metodo text := case when p_metodo in ('pix','cartao','boleto') then p_metodo else 'outro' end;
  v_logar  boolean := true;
  v_link   text;
  v_id     uuid;
  v_sol    uuid;
begin
  select id, solicitacao_id into v_id, v_sol from public.pagamentos where id = p_pagamento_id;
  -- estorno/contestação de renovação cobrada no cartão: o Mercado Pago manda a referência da
  -- assinatura, não a da cobrança. A cobrança é achada pelo número do pagamento.
  if v_id is null and p_status in ('refunded', 'charged_back') then
    select id, solicitacao_id into v_id, v_sol from public.pagamentos where mp_payment_id = p_mp_payment_id;
  end if;
  -- trava a solicitação ANTES da cobrança (mesma ordem de quem muda o preço): o valor aprovado
  -- não muda entre a conferência e a confirmação
  if v_sol is not null then
    select * into s from public.solicitacoes where id = v_sol for update;
  end if;
  select * into pg from public.pagamentos where id = v_id for update;
  if not found then
    insert into public.pagamento_eventos (pagamento_id, mp_payment_id, origem, status_mp, status_detalhe, valor_mp, resultado)
    values (null, p_mp_payment_id, p_origem, p_status, p_status_detalhe, p_valor, 'pagamento_inexistente');
    return 'pagamento_inexistente';
  end if;

  if p_status = 'approved' then
    if coalesce(p_moeda, '') <> 'BRL' or p_valor is null or round(p_valor, 2) <> round(pg.valor, 2) then
      v_res := 'valor_divergente';
    elsif pg.status = 'pago' then
      v_res := case when pg.mp_payment_id = p_mp_payment_id then 'ja_processado' else 'pago_em_duplicidade' end;
      v_logar := v_res <> 'ja_processado';
    elsif pg.status <> 'pendente' then
      v_res := 'cobranca_' || pg.status;          -- ex.: pagou depois de a cobrança ser cancelada
    elsif pg.solicitacao_id is not null and s.status is distinct from 'aguardando_pagamento' then
      -- REGRA: solicitação só vira projeto se a CMK aprovou (aguardando_pagamento). Pagamento fora disso
      -- (link antigo guardado, aba aberta) não libera nada e vai para a revisão da equipe.
      v_res := 'solicitacao_nao_liberada';
    elsif pg.solicitacao_id is not null and round(coalesce(pg.valor_original, pg.valor), 2) is distinct from round(s.valor_final, 2) then
      -- a cobrança (antes do cupom) não é a do valor aprovado hoje: link aberto antes de a CMK mudar o preço
      v_res := 'valor_divergente';
    else
      update public.pagamentos
         set status = 'pago', metodo = v_metodo, pago_em = coalesce(p_pago_em, now()),
             mp_payment_id = p_mp_payment_id, gateway_id = p_mp_payment_id,
             mp_ultimo_status = p_status, mp_ultimo_payment_id = p_mp_payment_id, link_pagamento = null
       where id = pg.id;

      -- funcionalidade avulsa de um projeto que já existe
      if pg.projeto_funcionalidade_id is not null then
        update public.projeto_funcionalidades set status = 'paga'
         where id = pg.projeto_funcionalidade_id and status = 'aguardando_pagamento';
      end if;

      -- solicitação vinda do site: vira projeto (as 8 etapas são criadas pelo trigger)
      if pg.solicitacao_id is not null then
        if s.id is not null then
          v_proj := s.projeto_id;
          if v_proj is null then
            v_item := coalesce(s.resumo->'itens'->0->>'id', s.selecao->'servicos'->0->>'id');
            v_nome := coalesce(s.resumo->'itens'->0->>'nome', 'Projeto');
            v_tipo := case
              when v_item = 'site-institucional' then 'institucional'
              when v_item = 'landing-page' then 'landing_page'
              when v_item = 'portfolio' then 'portfolio'
              when v_item = 'loja-virtual' then 'loja'
              when v_item in ('plataforma','mvp') then 'saas'
              when v_item = 'sistema' then 'sistema'
              when v_item in ('automacao','integracao') then 'automacao'
              when v_item in ('consultoria','diagnostico') then 'consultoria'
              when v_item like 'identidade-%' then 'identidade'
              else 'outro' end;

            insert into public.projetos
              (cliente_id, solicitacao_id, codigo, nome, tipo, status_projeto, status_pagamento, valor_total, previsao_entrega)
            values (
              s.cliente_id, s.id,
              'COG-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.seq_codigo_projeto')::text, 3, '0'),
              v_nome || ' (' || s.codigo || ')',
              v_tipo, 'em_andamento', 'pago', coalesce(s.valor_final, pg.valor),
              public.somar_dias_uteis(current_date, public.prazo_estimado_dias(s.resumo))
            )
            returning id into v_proj;
          end if;
          update public.solicitacoes set status = 'paga', projeto_id = v_proj where id = s.id;
          update public.pagamentos set projeto_id = coalesce(projeto_id, v_proj) where id = pg.id;
        end if;
      end if;

      v_proj := coalesce(v_proj, pg.projeto_id);
      if v_proj is not null then
        update public.projetos
           set status_pagamento = case
               -- a compra principal foi estornada ou contestada: pagar um extra não volta o projeto para "pago"
               when exists (select 1 from public.pagamentos where projeto_id = v_proj and solicitacao_id is not null and status = 'reembolsado')
                and not exists (select 1 from public.pagamentos where projeto_id = v_proj and solicitacao_id is not null and status = 'pago')
               then 'reembolsado'
               when exists (
                 select 1 from public.pagamentos where projeto_id = v_proj and status = 'pendente')
               then 'parcial' else 'pago' end
         where id = v_proj;
      end if;
      v_res := 'pago';
    end if;

  elsif p_status in ('refunded', 'charged_back') then
    if pg.status = 'pago' and pg.mp_payment_id = p_mp_payment_id then
      update public.pagamentos set status = 'reembolsado', mp_ultimo_status = p_status where id = pg.id;
      if pg.projeto_funcionalidade_id is not null then
        update public.projeto_funcionalidades set status = 'cancelada' where id = pg.projeto_funcionalidade_id;
      elsif pg.projeto_id is not null and pg.assinatura_id is null then
        -- (renovação estornada volta o período da assinatura, não o projeto: gatilho assinatura_ao_pagar)
        update public.projetos set status_pagamento = 'reembolsado' where id = pg.projeto_id;
      end if;
      v_res := 'reembolsado';

      -- a equipe fica sabendo da contestação e do estorno feito fora da plataforma
      -- (estorno de pedido REE-... já é acompanhado em Reembolsos: sql/42)
      if p_status = 'charged_back' or not exists (
           select 1 from public.reembolsos r where r.pagamento_id = pg.id and r.status = 'estornado') then
        insert into public.notificacoes (usuario_id, projeto_id, tipo, titulo, mensagem, link, metadados)
        select a.id, pg.projeto_id, 'pagamento_revisar',
               case when p_status = 'charged_back' then 'Pagamento contestado pelo cliente: ' else 'Pagamento estornado: ' end || public.brl_texto(pg.valor),
               pg.descricao || ' · o dinheiro voltou para o cliente. Confira se o serviço deve continuar.',
               case when pg.projeto_id is not null then 'projeto.html?id=' || pg.projeto_id else 'admin-pagamentos.html' end,
               jsonb_build_object('pagamento_id', pg.id, 'mp_payment_id', p_mp_payment_id, 'resultado', v_res)
          from public.profiles a where a.role = 'admin';
      end if;
    else
      v_res := 'ignorado';
    end if;

  else
    -- pending, in_process, authorized, rejected, cancelled...
    v_logar := not (pg.mp_ultimo_status is not distinct from p_status
                    and pg.mp_ultimo_payment_id is not distinct from p_mp_payment_id);
    if pg.status = 'pendente' then
      update public.pagamentos set mp_ultimo_status = p_status, mp_ultimo_payment_id = p_mp_payment_id
       where id = pg.id;
    end if;
    v_res := 'sem_alteracao';
  end if;

  -- avisa a equipe: pagamento confirmado e pagamento recebido que precisa de revisão (uma vez por pagamento)
  if v_res = 'pago' or (p_status = 'approved' and v_res <> 'ja_processado' and not exists (
       select 1 from public.pagamento_eventos e where e.mp_payment_id = p_mp_payment_id and e.resultado = v_res)) then
    v_link := case when pg.solicitacao_id is not null then 'admin-solicitacao.html?id=' || pg.solicitacao_id
                   when coalesce(v_proj, pg.projeto_id) is not null then 'projeto.html?id=' || coalesce(v_proj, pg.projeto_id)
                   else 'admin.html' end;
    insert into public.notificacoes (usuario_id, projeto_id, tipo, titulo, mensagem, link, metadados)
    select a.id, case when v_res = 'pago' then coalesce(v_proj, pg.projeto_id) end,
           case when v_res = 'pago' then 'pagamento_confirmado' else 'pagamento_revisar' end,
           case when v_res = 'pago' then 'Pagamento confirmado: ' || public.brl_texto(pg.valor)
                else 'Atenção: pagamento recebido precisa de revisão' end,
           pg.descricao || case v_res
             when 'pago' then ' · ' || coalesce(v_metodo, 'outro')
             when 'valor_divergente' then ' · o valor pago (' || coalesce(public.brl_texto(p_valor), '?') || ') não confere com a cobrança. Nada foi liberado.'
             when 'pago_em_duplicidade' then ' · esta cobrança já estava paga: pagamento em duplicidade, avalie o estorno.'
             when 'solicitacao_nao_liberada' then ' · a solicitação não estava aprovada para pagamento. Nada foi liberado: aprove ou estorne.'
             else ' · a cobrança estava ' || replace(v_res, 'cobranca_', '') || '. Nada foi liberado: avalie o estorno.' end,
           v_link,
           jsonb_build_object('pagamento_id', pg.id, 'mp_payment_id', p_mp_payment_id, 'resultado', v_res)
      from public.profiles a where a.role = 'admin';
  end if;

  -- o mesmo aviso consultado de novo não enche o histórico (nem esconde o problema dos outros clientes)
  if v_logar and v_res not in ('pago', 'reembolsado', 'sem_alteracao') and exists (
       select 1 from public.pagamento_eventos e
        where e.pagamento_id = pg.id and e.mp_payment_id = p_mp_payment_id and e.status_mp = p_status and e.resultado = v_res) then
    v_logar := false;
  end if;

  if v_logar then
    insert into public.pagamento_eventos (pagamento_id, mp_payment_id, origem, status_mp, status_detalhe, valor_mp, resultado)
    values (pg.id, p_mp_payment_id, p_origem, p_status, p_status_detalhe, p_valor, v_res);
  end if;
  return v_res;
end;
$$;

revoke all on function public.aplicar_pagamento_mp(uuid, text, text, text, text, numeric, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.aplicar_pagamento_mp(uuid, text, text, text, text, numeric, text, timestamptz, text)
  to service_role;

-- ---------------------------------------------------------------------
-- 2. Assinaturas: paga -> cria/renova; estornada -> volta o período
-- ---------------------------------------------------------------------
-- uma cobrança por período (a estornada não conta: o período pode ser cobrado de novo)
drop index if exists public.uq_pagamentos_renovacao;
create unique index uq_pagamentos_renovacao
  on public.pagamentos(assinatura_id, referente_a) where assinatura_id is not null and status not in ('cancelado', 'reembolsado');

create or replace function public.assinatura_ao_pagar()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hoje date := (coalesce(new.pago_em, now()) at time zone 'America/Sao_Paulo')::date;
  v_res  jsonb;
  v_item jsonb;
begin
  -- estorno ou contestação
  if new.status = 'reembolsado' and old.status = 'pago' then
    if new.assinatura_id is not null then
      -- volta ao período estornado, se ele é o último pago (período mais novo já pago: a equipe decide)
      update public.assinaturas a
         set proximo_vencimento = new.referente_a,
             status = case when a.status = 'cancelada' then a.status else 'atrasada' end
       where a.id = new.assinatura_id and new.referente_a is not null and a.proximo_vencimento > new.referente_a
         and not exists (select 1 from public.pagamentos p
                          where p.assinatura_id = a.id and p.status = 'pago' and p.referente_a > new.referente_a);
      if found then
        -- a próxima cobrança em aberto era do período seguinte: sai (a rotina diária cria a do período certo)
        update public.pagamentos p set status = 'cancelado', link_pagamento = null
         where p.assinatura_id = new.assinatura_id and p.status = 'pendente' and p.referente_a > new.referente_a;
      end if;
    elsif new.solicitacao_id is not null then
      -- a compra foi devolvida: o plano que nasceu dela termina (o cartão é desligado pela rotina diária)
      update public.pagamentos p set status = 'cancelado', link_pagamento = null
        from public.assinaturas a
       where a.solicitacao_id = new.solicitacao_id and p.assinatura_id = a.id and p.status = 'pendente';
      update public.assinaturas set status = 'cancelada', cancelada_em = now(), renovacao_automatica = false
       where solicitacao_id = new.solicitacao_id and status <> 'cancelada';
    end if;
    return new;
  end if;

  if new.status <> 'pago' or old.status = 'pago' then return new; end if;

  if new.assinatura_id is not null then
    update public.assinaturas
       set proximo_vencimento = public.proximo_periodo(greatest(proximo_vencimento, coalesce(new.referente_a, proximo_vencimento)), plano),
           status = case when status = 'cancelada' then status else 'ativa' end
     where id = new.assinatura_id;
    return new;
  end if;

  if new.solicitacao_id is not null then
    select resumo into v_res from public.solicitacoes where id = new.solicitacao_id;
    for v_item in select * from jsonb_array_elements(coalesce(v_res->'itens', '[]'::jsonb)) loop
      if v_item->>'plano' in ('mensal', 'anual') and (v_item->>'preco') ~ '^\d+(\.\d+)?$' then
        insert into public.assinaturas (cliente_id, solicitacao_id, item_id, nome, plano, valor, proximo_vencimento)
        values (new.cliente_id, new.solicitacao_id, v_item->>'id', split_part(coalesce(v_item->>'nome', 'Modelo pronto'), ' — ', 1),
                v_item->>'plano', (v_item->>'preco')::numeric, public.proximo_periodo(v_hoje, v_item->>'plano'))
        on conflict (solicitacao_id, item_id) do nothing;
      end if;
    end loop;
  end if;
  return new;
end;
$$;
revoke all on function public.assinatura_ao_pagar() from public, anon, authenticated;

-- mesma função do sql/19: período estornado pode ser cobrado de novo
create or replace function public.gerar_renovacoes(p_dias_antes int default 7)
returns table (pagamento_id uuid, cliente_id uuid, descricao text, valor numeric, vencimento date)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  -- renovação pendente há mais de 10 dias do vencimento: assinatura atrasada
  update public.assinaturas a set status = 'atrasada'
   where a.status = 'ativa'
     and exists (select 1 from public.pagamentos p
                  where p.assinatura_id = a.id and p.status = 'pendente' and p.vencimento < v_hoje - 10);

  return query
  insert into public.pagamentos (cliente_id, projeto_id, descricao, valor, vencimento, assinatura_id, referente_a)
  select a.cliente_id, s.projeto_id,
         left('Renovação ' || a.plano || ' — ' || a.nome, 160),
         a.valor, a.proximo_vencimento, a.id, a.proximo_vencimento
    from public.assinaturas a
    join public.solicitacoes s on s.id = a.solicitacao_id
   where a.status in ('ativa', 'atrasada')
     and not a.renovacao_automatica
     and a.proximo_vencimento <= v_hoje + greatest(p_dias_antes, 0)
     and not exists (select 1 from public.pagamentos p
                      where p.assinatura_id = a.id and p.referente_a = a.proximo_vencimento and p.status not in ('cancelado', 'reembolsado'))
  on conflict do nothing
  returning pagamentos.id, pagamentos.cliente_id, pagamentos.descricao, pagamentos.valor, pagamentos.vencimento;
end;
$$;
revoke all on function public.gerar_renovacoes(int) from public, anon, authenticated;
grant execute on function public.gerar_renovacoes(int) to service_role;

-- ---------------------------------------------------------------------
-- 3. Renovação no cartão (substitui as funções do sql/20)
-- ---------------------------------------------------------------------
-- p_inicio só vem quando o cliente ATIVA o cartão (assinatura nova no Mercado Pago). Sem ele é só
-- atualização de status: se a assinatura guardada já é outra, a consulta era antiga e é ignorada.
create or replace function public.atualizar_renovacao_cartao(
  p_assinatura_id uuid,
  p_preapproval_id text,
  p_status text,
  p_inicio date default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.assinaturas%rowtype;
begin
  select * into a from public.assinaturas where id = p_assinatura_id for update;
  if not found then raise exception 'Assinatura não encontrada.'; end if;

  if a.mp_preapproval_id is distinct from p_preapproval_id then
    if p_inicio is null then return; end if;
    -- assinatura nova no Mercado Pago: a contagem de cobranças recomeça
    update public.assinaturas set mp_preapproval_id = p_preapproval_id, mp_cobrancas = 0, mp_inicio = p_inicio
     where id = a.id;
  end if;

  update public.assinaturas
     set mp_status = p_status,
         renovacao_automatica = (p_status = 'authorized' and status <> 'cancelada'),
         mp_inicio = coalesce(p_inicio, mp_inicio)
   where id = a.id;

  -- autorizada: o cartão cobra o período em aberto, então a cobrança manual pendente sai
  if p_status = 'authorized' and a.status <> 'cancelada' then
    update public.pagamentos set status = 'cancelado', link_pagamento = null
     where assinatura_id = a.id and status = 'pendente';
  end if;
end;
$$;
revoke all on function public.atualizar_renovacao_cartao(uuid, text, text, date) from public, anon, authenticated;
grant execute on function public.atualizar_renovacao_cartao(uuid, text, text, date) to service_role;

-- p_preapproval_id: assinatura do Mercado Pago a que o total pertence (outra guardada: não registra nada).
-- p_mp_payment_ids: número de cada cobrança, da mais antiga para a mais nova (só usado se vier completo).
drop function if exists public.registrar_cobrancas_cartao(uuid, int, timestamptz);
create or replace function public.registrar_cobrancas_cartao(
  p_assinatura_id uuid,
  p_total_cobrado int,
  p_ultima_cobranca timestamptz default null,
  p_preapproval_id text default null,
  p_mp_payment_ids text[] default null
)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  a      public.assinaturas%rowtype;
  v_pag  uuid;
  v_mp   text;
  v_novas int := 0;
begin
  select * into a from public.assinaturas where id = p_assinatura_id for update;
  if not found or p_total_cobrado is null then return 0; end if;
  if p_preapproval_id is not null and a.mp_preapproval_id is distinct from p_preapproval_id then return 0; end if;

  while a.mp_cobrancas < p_total_cobrado loop
    v_pag := null;
    v_mp := case when cardinality(p_mp_payment_ids) = p_total_cobrado then p_mp_payment_ids[a.mp_cobrancas + 1] end;
    if v_mp is not null and exists (select 1 from public.pagamentos where mp_payment_id = v_mp) then v_mp := null; end if;

    insert into public.pagamentos (cliente_id, projeto_id, descricao, valor, vencimento, assinatura_id, referente_a, metodo)
    select a.cliente_id, s.projeto_id, left('Renovação automática ' || a.plano || ' — ' || a.nome, 160),
           a.valor, a.proximo_vencimento, a.id, a.proximo_vencimento, 'cartao'
      from public.solicitacoes s where s.id = a.solicitacao_id
    on conflict do nothing
    returning id into v_pag;

    -- já existia cobrança deste período (ex.: renovação manual pendente): ela é a que foi paga
    if v_pag is null then
      select id into v_pag from public.pagamentos
       where assinatura_id = a.id and referente_a = a.proximo_vencimento and status not in ('cancelado', 'reembolsado') limit 1;
    end if;

    update public.pagamentos
       set status = 'pago', metodo = 'cartao', pago_em = coalesce(p_ultima_cobranca, now()), link_pagamento = null,
           mp_payment_id = coalesce(v_mp, mp_payment_id), gateway_id = coalesce(v_mp, gateway_id)
     where id = v_pag and status <> 'pago';

    update public.assinaturas set mp_cobrancas = mp_cobrancas + 1 where id = a.id;
    select * into a from public.assinaturas where id = a.id;  -- vencimento já avançou (trigger)
    v_novas := v_novas + 1;
    exit when v_novas >= 24;  -- trava de segurança
  end loop;
  return v_novas;
end;
$$;
revoke all on function public.registrar_cobrancas_cartao(uuid, int, timestamptz, text, text[]) from public, anon, authenticated;
grant execute on function public.registrar_cobrancas_cartao(uuid, int, timestamptz, text, text[]) to service_role;

-- ---------------------------------------------------------------------
-- 4. Funcionalidades: a cobrança em aberto acompanha o catálogo
-- ---------------------------------------------------------------------
-- Preço novo na cobrança em aberto: tira o cupom (o cliente aplica de novo sobre o valor novo)
-- e descarta o link antigo. Preço zerado ou funcionalidade desativada: cancela o pedido.
create or replace function public.sincronizar_cobrancas_funcionalidade(p_funcionalidade_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  f public.funcionalidades%rowtype;
begin
  select * into f from public.funcionalidades where id = p_funcionalidade_id;
  if not found then return; end if;

  if not f.ativo or f.preco <= 0 then
    update public.pagamentos p set status = 'cancelado', link_pagamento = null, mp_preference_id = null
      from public.projeto_funcionalidades pf
     where pf.id = p.projeto_funcionalidade_id and pf.funcionalidade_id = f.id and p.status = 'pendente';
    update public.projeto_funcionalidades set status = 'cancelada'
     where funcionalidade_id = f.id and status = 'aguardando_pagamento';
    return;
  end if;

  update public.pagamentos p
     set valor = f.preco, cupom_id = null, cupom_codigo = null, cupom_percentual = null, valor_original = null, desconto_valor = null,
         link_pagamento = null, mp_preference_id = null, link_criado_em = null
    from public.projeto_funcionalidades pf
   where pf.id = p.projeto_funcionalidade_id and pf.funcionalidade_id = f.id and p.status = 'pendente'
     and coalesce(p.valor_original, p.valor) <> f.preco;
  update public.projeto_funcionalidades set valor = f.preco
   where funcionalidade_id = f.id and status = 'aguardando_pagamento' and valor <> f.preco;
end;
$$;
revoke all on function public.sincronizar_cobrancas_funcionalidade(uuid) from public, anon, authenticated;

create or replace function public.funcionalidade_mudou()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.sincronizar_cobrancas_funcionalidade(new.id);
  return new;
end;
$$;
revoke all on function public.funcionalidade_mudou() from public, anon, authenticated;

drop trigger if exists trg_funcionalidade_mudou on public.funcionalidades;
create trigger trg_funcionalidade_mudou
  after update of preco, ativo on public.funcionalidades
  for each row when (old.preco is distinct from new.preco or old.ativo is distinct from new.ativo)
  execute function public.funcionalidade_mudou();

-- cobranças em aberto criadas antes deste script
do $$
declare v_id uuid;
begin
  for v_id in select id from public.funcionalidades loop
    perform public.sincronizar_cobrancas_funcionalidade(v_id);
  end loop;
end $$;

notify pgrst, 'reload schema';
