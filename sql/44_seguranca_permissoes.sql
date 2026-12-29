-- =====================================================================
-- 44 · Segurança das permissões no banco (auditoria: grupo B)
--
--   1. Funções internas deixam de ser chamáveis pela API (somar_dias_uteis, prazo_estimado_dias,
--      preparar_quadro) e somar_dias_uteis ganha um teto.
--   2. Orçamento da Jornada MVP: só o admin lê a tabela (valor-hora, horas e valor por item).
--      O cliente continua vendo o orçamento dele pela plataforma, sem os dados internos.
--   3. Arquivos do cliente: o registro só aponta para a pasta dele; nome e descrição com limite;
--      no máximo 300 por projeto; um aviso no sino por projeto enquanto não for lido.
--   4. Envio de arquivos pelo cliente: até 200 arquivos e 2 GB por dia.
--   5. Site personalizado: o cliente só envia a versão que está em análise ou a próxima.
--   6. Perfil: nome até 120 letras e WhatsApp só com números (10 a 13). Cadastro novo com
--      telefone inválido entra sem o telefone. Telefones que não têm 10 a 13 números são apagados.
--   7. Mensagem apagada ou editada: o aviso no sino acompanha.
--   8. Aviso de tarefa só para quem é admin hoje.
--
-- Rode depois do 43. Pode rodar de novo sem problema. O app funciona antes e depois dele.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Funções internas
-- ---------------------------------------------------------------------
create or replace function public.somar_dias_uteis(p_inicio date, p_dias int)
returns date
language sql
immutable
as $$
  select d::date from generate_series(p_inicio + 1, p_inicio + least(p_dias, 1000) * 2 + 14, interval '1 day') d
   where extract(isodow from d) < 6
   order by d offset greatest(least(p_dias, 1000), 1) - 1 limit 1;
$$;
-- service_role: o valor padrão de reembolsos.responder_ate (sql/42) usa a função
revoke all on function public.somar_dias_uteis(date, int) from public, anon, authenticated;
grant execute on function public.somar_dias_uteis(date, int) to service_role;
revoke all on function public.prazo_estimado_dias(jsonb) from public, anon, authenticated;
grant execute on function public.prazo_estimado_dias(jsonb) to service_role;
-- só o gatilho quadro_novo_padrao usa
revoke all on function public.preparar_quadro(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. Orçamento da Jornada MVP: leitura direta só do admin
-- ---------------------------------------------------------------------
drop policy if exists "jornada_orcamentos_select" on public.jornada_orcamentos;
create policy "jornada_orcamentos_select" on public.jornada_orcamentos
  for select using (public.is_admin());

-- ---------------------------------------------------------------------
-- 3. Registros de arquivos do cliente
-- ---------------------------------------------------------------------
drop policy if exists "arquivos_insert_cliente" on public.arquivos;
create policy "arquivos_insert_cliente" on public.arquivos
  for insert with check (
    origem = 'cliente' and enviado_por = auth.uid()
    and url is null and storage_path is not null
    and split_part(storage_path, '/', 1) = projeto_id::text and split_part(storage_path, '/', 2) = 'cliente'
    and exists (
      select 1 from public.projetos p where p.id = arquivos.projeto_id and p.cliente_id = auth.uid()
    )
  );

-- not valid: vale para o que entrar daqui em diante, sem mexer no que já existe
alter table public.arquivos drop constraint if exists arquivos_tamanho_texto_check;
alter table public.arquivos add constraint arquivos_tamanho_texto_check
  check (char_length(nome) <= 255 and (descricao is null or char_length(descricao) <= 2000)) not valid;

create or replace function public.arquivos_limite_cliente()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.origem = 'cliente' then
    perform pg_advisory_xact_lock(hashtext('arquivos:' || new.projeto_id::text));
    if (select count(*) from public.arquivos where projeto_id = new.projeto_id and origem = 'cliente') >= 300 then
      raise exception 'Limite de 300 arquivos por projeto. Exclua os que não usa mais ou fale com a equipe.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.arquivos_limite_cliente() from public, anon, authenticated;
drop trigger if exists trg_arquivos_limite_cliente on public.arquivos;
create trigger trg_arquivos_limite_cliente before insert on public.arquivos
  for each row execute function public.arquivos_limite_cliente();

-- (mesma função do sql/11; do cliente: um aviso por projeto enquanto o admin não ler)
create or replace function public.notificar_arquivo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proj   public.projetos%rowtype;
  v_admin  uuid;
  v_nome   text := left(new.nome, 120);
  v_titulo text := 'Cliente enviou: ' || left(new.nome, 120);
  v_link   text := 'projeto.html?id=' || new.projeto_id || '#repositorio';
begin
  select * into v_proj from public.projetos where id = new.projeto_id;
  if new.origem = 'equipe' then
    perform public.notificar(v_proj.cliente_id, new.projeto_id, 'arquivo',
      'Arquivo novo no repositório: ' || v_nome, 'Projeto ' || v_proj.nome || '.', v_link);
    return new;
  end if;
  for v_admin in select id from public.profiles where role = 'admin' loop
    update public.notificacoes set titulo = v_titulo || ' (e outros)', created_at = now()
     where usuario_id = v_admin and projeto_id = new.projeto_id and tipo = 'arquivo' and not lida and titulo like 'Cliente enviou:%';
    if not found then
      insert into public.notificacoes (usuario_id, projeto_id, tipo, titulo, mensagem, link)
      values (v_admin, new.projeto_id, 'arquivo', v_titulo,
              'Projeto ' || coalesce(v_proj.codigo || ' · ', '') || v_proj.nome || '.', v_link);
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.notificar_arquivo() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Limite diário de envio ao Storage (buckets "arquivos" e "mensagens")
-- ---------------------------------------------------------------------
create or replace function public.envio_dentro_do_limite()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_qtd   bigint;
  v_bytes numeric;
begin
  if public.is_admin() then return true; end if;
  select count(*), coalesce(sum(case when metadata->>'size' ~ '^\d+$' then (metadata->>'size')::numeric end), 0)
    into v_qtd, v_bytes
    from storage.objects
   where owner_id = auth.uid()::text and created_at > now() - interval '1 day';
  return v_qtd < 200 and v_bytes < 2147483648;  -- 200 arquivos e 2 GB por dia
exception when others then
  return true;  -- sem permissão para contar: não bloqueia quem está usando a plataforma
end;
$$;
revoke all on function public.envio_dentro_do_limite() from public, anon;
grant execute on function public.envio_dentro_do_limite() to authenticated;

drop policy if exists "arquivos_storage_insert" on storage.objects;
create policy "arquivos_storage_insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'arquivos' and (
      public.is_admin()
      or (public.dono_pasta_projeto(name) = auth.uid() and (storage.foldername(name))[2] = 'cliente'
          and public.envio_dentro_do_limite())
    )
  );

drop policy if exists "mensagens_storage_insert" on storage.objects;
create policy "mensagens_storage_insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'mensagens' and public.pode_usar_anexo_mensagem(name, true) and public.envio_dentro_do_limite());

-- ---------------------------------------------------------------------
-- 5. Site personalizado: solicitacoes/<id>/[vN/]personalizacao.json
--    · versão atual, enquanto a CMK ainda não aprovou (arquivo que não chegou na criação)
--    · próxima versão, quando o cliente pode editar (o arquivo sobe antes do "reenviar")
--    Versão já aprovada ou paga nunca recebe arquivo novo.
-- ---------------------------------------------------------------------
create or replace function public.pode_enviar_personalizacao(p_nome text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  p text[] := regexp_match(p_nome, '^solicitacoes/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/(?:v([1-9][0-9]{0,3})/)?personalizacao\.json$');
  s public.solicitacoes%rowtype;
  v_versao int;
begin
  if p is null then return false; end if;
  select * into s from public.solicitacoes where id = p[1]::uuid and cliente_id = auth.uid();
  if not found then return false; end if;
  v_versao := coalesce(p[2]::int, 1);
  if p[2] is not null and v_versao < 2 then return false; end if;
  return (v_versao = s.versao_atual and s.status in ('em_validacao', 'em_analise', 'ajustes_solicitados'))
      or (v_versao = s.versao_atual + 1 and s.status in ('em_validacao', 'ajustes_solicitados', 'aguardando_cliente', 'aguardando_pagamento'));
end;
$$;
revoke all on function public.pode_enviar_personalizacao(text) from public, anon;
grant execute on function public.pode_enviar_personalizacao(text) to authenticated;

drop policy if exists "personalizacao_storage_insert" on storage.objects;
create policy "personalizacao_storage_insert" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'arquivos' and public.pode_enviar_personalizacao(name) and public.envio_dentro_do_limite()
  );

-- ---------------------------------------------------------------------
-- 6. Perfil: nome e WhatsApp com limite também na gravação direta
-- ---------------------------------------------------------------------
update public.profiles set nome = left(nome, 120) where char_length(nome) > 120;
update public.profiles
   set telefone = case when regexp_replace(telefone, '\D', '', 'g') ~ '^\d{10,13}$' then regexp_replace(telefone, '\D', '', 'g') end
 where telefone is not null and telefone !~ '^\d{10,13}$';

alter table public.profiles drop constraint if exists profiles_nome_tamanho_check;
alter table public.profiles add constraint profiles_nome_tamanho_check check (nome is null or char_length(nome) <= 120);
alter table public.profiles drop constraint if exists profiles_telefone_check;
alter table public.profiles add constraint profiles_telefone_check check (telefone is null or telefone ~ '^\d{10,13}$');

-- cadastro novo: dado fora do formato é ajustado, nunca impede a criação da conta
create or replace function public.perfil_antes_inserir()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.nome := left(new.nome, 120);
  if new.telefone !~ '^\d{10,13}$' then new.telefone := null; end if;
  return new;
end;
$$;
revoke all on function public.perfil_antes_inserir() from public, anon, authenticated;
drop trigger if exists trg_perfil_antes_inserir on public.profiles;
create trigger trg_perfil_antes_inserir before insert on public.profiles
  for each row execute function public.perfil_antes_inserir();

-- ---------------------------------------------------------------------
-- 7. Mensagens: o aviso no sino acompanha a mensagem apagada ou editada
-- ---------------------------------------------------------------------
-- "[Prazo · COG-2026-100] Quando fica pronto?" (o texto que vai para o sino)
create or replace function public.previa_mensagem(m public.mensagens)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_previa text;
  v_ctx    text;
begin
  v_previa := case m.tipo
    when 'audio'   then 'Mensagem de áudio'
    when 'arquivo' then 'Arquivo: ' || coalesce(m.anexo_nome, 'anexo')
    else left(regexp_replace(m.corpo, '\s+', ' ', 'g'), 140) end;
  v_ctx := nullif(concat_ws(' · ',
    case m.assunto when 'duvida' then 'Dúvida' when 'prazo' then 'Prazo' when 'alteracao' then 'Alteração'
                   when 'material' then 'Material' when 'pagamento' then 'Pagamento' when 'outro' then 'Outro' end,
    (select coalesce(p.codigo, p.nome) from public.projetos p where p.id = m.projeto_id)), '');
  return case when v_ctx is null then v_previa else '[' || v_ctx || '] ' || v_previa end;
end;
$$;
revoke all on function public.previa_mensagem(public.mensagens) from public, anon, authenticated;

-- (mesma função do sql/26, guardando de qual mensagem é o aviso)
create or replace function public.notificar_mensagem()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conv    public.conversas%rowtype;
  v_previa  text;
  v_titulo  text;
  v_dest    uuid;
  v_link    text := 'mensagens.html?c=' || new.conversa_id;
begin
  if new.interna then return new; end if;
  select * into v_conv from public.conversas where id = new.conversa_id;
  v_previa := public.previa_mensagem(new);

  for v_dest in
    select d from (
      select v_conv.cliente_id as d where v_conv.tipo = 'cliente' and new.autor_papel = 'admin'
      union
      select p.id from public.profiles p
       where p.role = 'admin'
         and ((v_conv.tipo = 'cliente' and new.autor_papel <> 'admin')
              or (v_conv.tipo = 'equipe' and (v_conv.membros is null or p.id = any (v_conv.membros))))
    ) x
    where d is not null and d is distinct from new.autor_id
  loop
    v_titulo := case
      when v_conv.tipo = 'cliente' and new.autor_papel = 'admin' then 'Nova mensagem da equipe CMKCOGIT'
      when v_conv.tipo = 'equipe' and v_conv.membros is null then new.autor_nome || ' no grupo da equipe'
      else 'Nova mensagem de ' || new.autor_nome end;
    update public.notificacoes
       set titulo = v_titulo, mensagem = v_previa, created_at = now(), projeto_id = coalesce(new.projeto_id, projeto_id),
           metadados = metadados || jsonb_build_object('mensagem_id', new.id)
     where usuario_id = v_dest and tipo = 'mensagem' and not lida
       and metadados->>'conversa_id' = new.conversa_id::text;
    if not found then
      insert into public.notificacoes (usuario_id, projeto_id, tipo, titulo, mensagem, link, metadados)
      values (v_dest, new.projeto_id, 'mensagem', v_titulo, v_previa, v_link, jsonb_build_object('conversa_id', new.conversa_id, 'mensagem_id', new.id));
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.notificar_mensagem() from public, anon, authenticated;

create index if not exists idx_notificacoes_mensagem on public.notificacoes((metadados->>'mensagem_id')) where tipo = 'mensagem';

create or replace function public.mensagem_mudou_no_sino()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes text;
begin
  if new.interna or (new.apagada_em is not distinct from old.apagada_em and new.corpo is not distinct from old.corpo) then return new; end if;
  v_antes := public.previa_mensagem(old);
  update public.notificacoes n
     set mensagem = case when new.apagada_em is not null then 'Mensagem apagada' else public.previa_mensagem(new) end
   where n.tipo = 'mensagem'
     and (n.metadados->>'mensagem_id' = new.id::text
          -- avisos anteriores a este script não guardavam a mensagem: compara o texto
          or (n.metadados->>'mensagem_id' is null and n.metadados->>'conversa_id' = new.conversa_id::text and n.mensagem = v_antes));
  return new;
end;
$$;
revoke all on function public.mensagem_mudou_no_sino() from public, anon, authenticated;
drop trigger if exists trg_mensagem_mudou_no_sino on public.mensagens;
create trigger trg_mensagem_mudou_no_sino after update on public.mensagens
  for each row execute function public.mensagem_mudou_no_sino();

-- ---------------------------------------------------------------------
-- 8. Avisos de tarefa: quem deixou de ser admin não recebe mais (mesmo ainda marcado no cartão)
-- ---------------------------------------------------------------------
create or replace function public.tarefa_so_para_admin()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.profiles where id = new.usuario_id and role = 'admin') then return new; end if;
  return null;
end;
$$;
revoke all on function public.tarefa_so_para_admin() from public, anon, authenticated;
drop trigger if exists trg_tarefa_so_para_admin on public.notificacoes;
create trigger trg_tarefa_so_para_admin before insert on public.notificacoes
  for each row when (new.tipo = 'tarefa') execute function public.tarefa_so_para_admin();

notify pgrst, 'reload schema';
