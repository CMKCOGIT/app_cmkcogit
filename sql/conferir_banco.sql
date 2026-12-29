-- =====================================================================
-- conferir_banco.sql — o banco está atualizado?
--
-- SÓ LEITURA: não cria, não altera e não apaga nada. Pode rodar quando quiser.
-- Cole no SQL Editor do Supabase e rode. Uma linha por item conferido:
--   FALTA -> rode o arquivo indicado em "como_resolver" (na ordem dos números)
--   OK    -> já está no banco
-- As faltas aparecem primeiro. Se a primeira linha for "TUDO CERTO", nada a fazer.
-- =====================================================================

with item(arquivo, o_que, nome) as (values
  -- 01 base
  ('01_base', 'tabela', 'profiles'),
  ('01_base', 'coluna', 'profiles.role'),
  ('01_base', 'coluna', 'profiles.telefone'),
  ('01_base', 'função', 'is_admin'),
  ('01_base', 'função', 'handle_new_user'),
  ('01_base', 'gatilho', 'on_auth_user_created'),
  ('01_base', 'política', 'profiles_select'),
  -- 02 catálogo
  ('02_catalogo', 'tabela', 'catalogo_precos'),
  ('02_catalogo', 'coluna', 'catalogo_precos.preco_sob_medida'),
  ('02_catalogo', 'coluna', 'catalogo_precos.complementos_permitidos'),
  -- 03 projetos e etapas
  ('03_projetos_etapas', 'tabela', 'projetos'),
  ('03_projetos_etapas', 'tabela', 'projeto_etapas'),
  ('03_projetos_etapas', 'coluna', 'projetos.etapa_atual'),
  ('03_projetos_etapas', 'coluna', 'projetos.previsao_entrega'),
  ('03_projetos_etapas', 'sequência', 'seq_codigo_projeto'),
  ('03_projetos_etapas', 'gatilho', 'trg_criar_etapas'),
  -- 04 pendências e arquivos
  ('04_pendencias_arquivos', 'tabela', 'pendencias'),
  ('04_pendencias_arquivos', 'tabela', 'arquivos'),
  -- 05 funcionalidades
  ('05_funcionalidades', 'tabela', 'funcionalidades'),
  ('05_funcionalidades', 'tabela', 'projeto_funcionalidades'),
  -- 06 solicitações
  ('06_solicitacoes', 'tabela', 'solicitacoes'),
  ('06_solicitacoes', 'sequência', 'seq_solicitacao'),
  ('06_solicitacoes', 'restrição', 'solicitacoes_cliente_id_fkey'),
  ('06_solicitacoes', 'índice', 'idx_solicitacoes_status'),
  -- 07 pagamentos
  ('07_pagamentos', 'tabela', 'pagamentos'),
  ('07_pagamentos', 'tabela', 'pagamento_eventos'),
  ('07_pagamentos', 'coluna', 'pagamentos.solicitacao_id'),
  ('07_pagamentos', 'coluna', 'pagamentos.mp_ultimo_status'),
  ('07_pagamentos', 'índice', 'uq_pagamento_pendente_solicitacao'),
  ('07_pagamentos', 'função', 'solicitar_funcionalidade'),
  -- 08 funções cliente/admin
  ('08_funcoes_cliente_admin', 'função', 'cliente_cancelar_solicitacao'),
  -- 09 Mercado Pago
  ('09_aplicar_pagamento_mp', 'função', 'aplicar_pagamento_mp'),
  ('09_aplicar_pagamento_mp', 'função', 'somar_dias_uteis'),
  -- 11 repositório, notificações e perfil
  ('11_repositorio_notificacoes_perfil', 'tabela', 'notificacoes'),
  ('11_repositorio_notificacoes_perfil', 'coluna', 'arquivos.origem'),
  ('11_repositorio_notificacoes_perfil', 'função', 'notificar'),
  ('11_repositorio_notificacoes_perfil', 'gatilho', 'trg_notificar_projeto'),
  ('11_repositorio_notificacoes_perfil', 'gatilho', 'on_auth_user_email_alterado'),
  ('11_repositorio_notificacoes_perfil', 'política', 'arquivos_storage_insert'),
  ('11_repositorio_notificacoes_perfil', 'bucket', 'arquivos'),
  -- 12 cadastro com Google
  ('12_cadastro_google', 'coluna', 'profiles.cadastro_concluido_em'),
  ('12_cadastro_google', 'coluna', 'profiles.aceite_termos_em'),
  ('12_cadastro_google', 'função', 'concluir_cadastro'),
  ('12_cadastro_google', 'função', 'garantir_perfil'),
  -- 13 painel do admin
  ('13_painel_admin', 'coluna', 'projetos.progresso'),
  ('13_painel_admin', 'coluna', 'projetos.concluido_em'),
  ('13_painel_admin', 'coluna', 'notificacoes.lida_em'),
  ('13_painel_admin', 'função', 'admin_dashboard'),
  ('13_painel_admin', 'função', 'admin_vendas_periodo'),
  ('13_painel_admin', 'função', 'admin_atualizar_andamento'),
  ('13_painel_admin', 'tempo real', 'notificacoes'),
  -- 15 validação e comprovante
  ('15_validacao_comprovante', 'coluna', 'solicitacoes.comprovante'),
  ('15_validacao_comprovante', 'coluna', 'solicitacoes.comprovante_token'),
  ('15_validacao_comprovante', 'coluna', 'solicitacoes.aprovado_por'),
  ('15_validacao_comprovante', 'coluna', 'solicitacoes.motivo_cancelamento'),
  ('15_validacao_comprovante', 'índice', 'uq_solicitacoes_comprovante_token'),
  ('18_cpf_cnpj', 'coluna', 'profiles.documento'),
  ('18_cpf_cnpj', 'função', 'documento_valido'),
  ('18_cpf_cnpj', 'função', 'salvar_documento'),
  ('19_assinaturas', 'tabela', 'assinaturas'),
  ('19_assinaturas', 'coluna', 'pagamentos.assinatura_id'),
  ('19_assinaturas', 'função', 'gerar_renovacoes'),
  ('19_assinaturas', 'função', 'cancelar_assinatura'),
  ('19_assinaturas', 'gatilho', 'trg_assinatura_ao_pagar'),
  ('20_renovacao_cartao', 'coluna', 'assinaturas.mp_preapproval_id'),
  ('20_renovacao_cartao', 'função', 'registrar_cobrancas_cartao'),
  ('20_renovacao_cartao', 'função', 'atualizar_renovacao_cartao'),
  ('25_mensagens', 'tabela', 'conversas'),
  ('25_mensagens', 'tabela', 'mensagens'),
  ('25_mensagens', 'tabela', 'modelos_mensagem'),
  ('25_mensagens', 'função', 'listar_conversas'),
  ('25_mensagens', 'função', 'abrir_conversa_cliente'),
  ('25_mensagens', 'gatilho', 'trg_notificar_mensagem'),
  ('25_mensagens', 'política', 'mensagens_storage_insert'),
  ('25_mensagens', 'bucket', 'mensagens'),
  ('25_mensagens', 'tempo real', 'mensagens'),
  ('26_mensagens_assunto_projeto', 'coluna', 'mensagens.assunto'),
  ('27_quadros', 'tabela', 'empresas'),
  ('27_quadros', 'tabela', 'quadros'),
  ('27_quadros', 'tabela', 'cartoes'),
  ('27_quadros', 'coluna', 'projetos.empresa_id'),
  ('27_quadros', 'gatilho', 'trg_quadro_do_projeto'),
  ('27_quadros', 'função', 'lembrar_prazos_cartoes'),
  ('27_quadros', 'bucket', 'quadros'),
  ('27_quadros', 'tempo real', 'cartoes'),
  ('29_assistente_uso', 'tabela', 'ia_uso'),
  ('29_assistente_uso', 'função', 'ia_reservar'),
  ('32_analise_aprovacao', 'tabela', 'solicitacao_eventos'),
  ('32_analise_aprovacao', 'tabela', 'solicitacao_versoes'),
  ('32_analise_aprovacao', 'coluna', 'solicitacoes.versao_atual'),
  ('33_pagamento_so_aprovado', 'coluna', 'pagamentos.link_criado_em'),
  ('33_pagamento_so_aprovado', 'gatilho', 'trg_cancelar_cobranca_fora_da_liberacao'),
  ('34_admin_revisao_pagamentos', 'coluna', 'pagamento_eventos.revisado_em'),
  ('34_admin_revisao_pagamentos', 'função', 'admin_resolver_problema_pagamento'),
  -- 36 cupons de desconto
  ('36_cupons', 'tabela', 'cupons'),
  ('36_cupons', 'política', 'cupons_admin'),
  ('36_cupons', 'coluna', 'pagamentos.cupom_codigo'),
  ('36_cupons', 'coluna', 'pagamentos.desconto_valor'),
  ('36_cupons', 'restrição', 'pagamentos_cupom_check'),
  -- 38 desconto por faixa de valor
  ('38_cupons_faixa_valor', 'coluna', 'cupons.valor_faixa'),
  ('38_cupons_faixa_valor', 'coluna', 'cupons.percentual_faixa'),
  ('38_cupons_faixa_valor', 'restrição', 'cupons_faixa_check'),
  -- 39 aviso de acesso de cliente
  ('39_acessos_clientes', 'tabela', 'acessos_clientes'),
  ('39_acessos_clientes', 'política', 'acessos_clientes_admin_leitura'),
  ('39_acessos_clientes', 'função', 'registrar_acesso_cliente'),
  -- 40 cupom digitado no "Monte sua solução" do site
  ('40_cupom_do_site', 'coluna', 'solicitacoes.cupom_id'),
  ('40_cupom_do_site', 'coluna', 'solicitacoes.cupom_codigo'),
  ('40_cupom_do_site', 'restrição', 'solicitacoes_cupom_codigo_check'),
  ('40_cupom_do_site', 'gatilho', 'trg_cupom_renomeado_solicitacoes'),
  ('41_cupom_do_site_removido', 'coluna', 'solicitacoes.cupom_removido_em'),
  -- 42 reembolsos
  ('42_reembolsos', 'tabela', 'reembolsos'),
  ('42_reembolsos', 'índice', 'uq_reembolso_aberto'),
  ('42_reembolsos', 'política', 'reembolsos_select'),
  ('42_reembolsos', 'gatilho', 'trg_notificar_reembolso'),
  ('42_reembolsos', 'gatilho', 'trg_fechar_reembolso_estornado'),
  -- 43 a 45 segurança (auditoria)
  ('43_seguranca_cobrancas', 'gatilho', 'trg_funcionalidade_mudou'),
  ('44_seguranca_permissoes', 'restrição', 'profiles_telefone_check'),
  ('44_seguranca_permissoes', 'função', 'envio_dentro_do_limite'),
  ('44_seguranca_permissoes', 'gatilho', 'trg_arquivos_limite_cliente'),
  ('44_seguranca_permissoes', 'gatilho', 'trg_mensagem_mudou_no_sino'),
  ('44_seguranca_permissoes', 'gatilho', 'trg_tarefa_so_para_admin'),
  ('45_seguranca_limites', 'gatilho', 'trg_solicitacoes_limite_hora'),
  ('45_seguranca_limites', 'função', 'cupom_reservar_tentativa'),
  ('45_seguranca_limites', 'coluna', 'jornadas.gerando_em')
),
estrutura as (
  select i.arquivo, i.o_que, i.nome,
         case i.o_que
           when 'tabela'     then to_regclass('public.' || i.nome) is not null
           when 'sequência'  then to_regclass('public.' || i.nome) is not null
           when 'índice'     then to_regclass('public.' || i.nome) is not null
           when 'coluna'     then exists (select 1 from information_schema.columns c
                                           where c.table_schema = 'public'
                                             and c.table_name = split_part(i.nome, '.', 1)
                                             and c.column_name = split_part(i.nome, '.', 2))
           when 'função'     then exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                           where n.nspname = 'public' and p.proname = i.nome)
           when 'gatilho'    then exists (select 1 from pg_trigger t where t.tgname = i.nome and not t.tgisinternal)
           when 'política'   then exists (select 1 from pg_policies p where p.policyname = i.nome)
           when 'restrição'  then exists (select 1 from pg_constraint k where k.conname = i.nome)
           when 'tempo real' then exists (select 1 from pg_publication_tables t
                                           where t.pubname = 'supabase_realtime' and t.schemaname = 'public' and t.tablename = i.nome)
           when 'bucket'     then to_regclass('storage.buckets') is not null
                                  and (xpath('/row/ok/text()', query_to_xml(
                                        format('select exists (select 1 from storage.buckets where id = %L) as ok', i.nome),
                                        false, true, '')))[1]::text = 'true'
         end as ok
    from item i
),
dados as (
  -- conteúdo mínimo e as mudanças que não são só estrutura. Cada consulta só roda
  -- se a tabela existir (query_to_xml executa o texto na hora): banco atrasado não dá erro.
  select arquivo, o_que, nome,
         case when to_regclass(tabela) is null then false
              else (xpath('/row/ok/text()', query_to_xml(consulta, false, true, '')))[1]::text = 'true' end as ok
    from (values
      ('02_catalogo', 'dados', 'catálogo de preços preenchido', 'public.catalogo_precos',
       'select exists (select 1 from public.catalogo_precos) as ok'),
      ('05_funcionalidades', 'dados', 'funcionalidades cadastradas', 'public.funcionalidades',
       'select exists (select 1 from public.funcionalidades) as ok'),
      ('10_tornar_admin', 'dados', 'pelo menos um admin', 'public.profiles',
       'select exists (select 1 from public.profiles where role = ''admin'') as ok'),
      ('17_codigo_plano', 'formato', 'novas solicitações nascem como PLN-AAAA-0001', 'public.solicitacoes',
       'select exists (select 1 from information_schema.columns where table_schema = ''public'' and table_name = ''solicitacoes'' and column_name = ''codigo'' and column_default like ''%PLN-%'') as ok'),
      ('17_codigo_plano', 'dados', 'nenhuma solicitação com código SOL antigo', 'public.solicitacoes',
       'select not exists (select 1 from public.solicitacoes where codigo like ''SOL-%'') as ok'),
      ('37_codigos_cupons', 'dados', 'cupons antigos AQRP10 e PODEJOVENS10 não existem mais', 'public.cupons',
       'select not exists (select 1 from public.cupons where codigo in (''AQRP10'', ''PODEJOVENS10'')) as ok'),
      -- 43 a 45: funções e políticas que substituem versões antigas (rodar de novo um arquivo antigo desfaz a correção)
      ('43_seguranca_cobrancas', 'função', 'aplicar_pagamento_mp confere o valor aprovado', 'public.pagamentos',
       'select exists (select 1 from pg_proc where proname = ''aplicar_pagamento_mp'' and prosrc like ''%s.valor_final, 2)%'') as ok'),
      ('43_seguranca_cobrancas', 'função', 'assinatura_ao_pagar volta o período estornado', 'public.assinaturas',
       'select exists (select 1 from pg_proc where proname = ''assinatura_ao_pagar'' and prosrc like ''%reembolsado%'') as ok'),
      ('43_seguranca_cobrancas', 'função', 'registrar_cobrancas_cartao confere a assinatura do Mercado Pago', 'public.assinaturas',
       'select count(*) = 1 and bool_and(prosrc like ''%p_preapproval_id%'') as ok from pg_proc where proname = ''registrar_cobrancas_cartao'''),
      ('44_seguranca_permissoes', 'permissão', 'somar_dias_uteis e preparar_quadro fora da API', 'public.quadros',
       'select not has_function_privilege(''anon'', ''public.somar_dias_uteis(date,int)'', ''execute'') and not has_function_privilege(''authenticated'', ''public.preparar_quadro(uuid)'', ''execute'') as ok'),
      ('44_seguranca_permissoes', 'política', 'orçamento da jornada lido direto só pelo admin', 'public.jornada_orcamentos',
       'select exists (select 1 from pg_policies where policyname = ''jornada_orcamentos_select'' and qual not like ''%cliente_id%'') as ok'),
      ('44_seguranca_permissoes', 'política', 'arquivo do cliente só na pasta dele', 'public.arquivos',
       'select exists (select 1 from pg_policies where policyname = ''arquivos_insert_cliente'' and with_check like ''%storage_path%'') as ok'),
      ('44_seguranca_permissoes', 'política', 'site personalizado só da versão em análise ou da próxima', 'public.solicitacoes',
       'select exists (select 1 from pg_policies where policyname = ''personalizacao_storage_insert'' and with_check like ''%pode_enviar_personalizacao%'') as ok')
    ) as d(arquivo, o_que, nome, tabela, consulta)
),
tudo as (
  select * from estrutura union all select * from dados
)
select situacao, arquivo, o_que, item, como_resolver from (
  select 0 as ordem, 'TUDO CERTO' as situacao, '-' as arquivo, '-' as o_que,
         count(*) || ' itens conferidos' as item, 'nada a fazer' as como_resolver
    from tudo having bool_and(ok)
  union all
  select case when ok then 2 else 1 end, case when ok then 'OK' else 'FALTA' end, arquivo, o_que, nome,
         case when ok then '' when arquivo = '10_tornar_admin' then 'rode sql/10_tornar_admin.sql com o seu e-mail'
              else 'rode sql/' || arquivo || '.sql' end
    from tudo
) r
order by ordem, arquivo, o_que, item;
