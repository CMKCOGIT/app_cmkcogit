# CMK COGIT — Plataforma do cliente (app.cmkcogit.com.br)

Recebe a solução que o visitante montou no site (diagnóstico da página inicial ou "Monte sua solução"),
pede login/cadastro, guarda a solicitação na conta e cobra pelo Mercado Pago (Pix, cartão ou boleto).

```
cmkcogit.com.br  ──"Continuar na plataforma"──►  app.cmkcogit.com.br/continuar.html#cfg=...
                                                     │ (solução guardada no navegador até o login)
                                                     ▼
                                               login / criar conta
                                                     ▼
                         POST /api/solicitacoes  (servidor recalcula o preço pelo catálogo)
                                                     ▼
                     TODA solicitação: "Aguardando análise da CMK" (preço fechado ou sob medida)
                     admin analisa → aprova (ou pede ajustes / manda proposta para o cliente aprovar)
                                                     ▼
                     "Aprovado — aguardando pagamento": só aqui o pagamento é liberado
                                                     ▼
                         POST /api/checkout → Mercado Pago (Checkout Pro)
                                                     ▼
          confirmação: volta do checkout + botão "Já paguei — verificar" + webhook + conciliação diária
          (o servidor SEMPRE consulta o pagamento na API do Mercado Pago e confere o valor)
                                                     ▼
                          cobrança "Paga" + projeto criado em "Meus projetos"
```

## O que tem aqui

| Pasta / arquivo | O que é |
|---|---|
| `public/` | Páginas (HTML + JS) — veja a lista abaixo |
| `public/css/plataforma.css` + `identidade.css` | Visual da plataforma. `tokens.css` tem a paleta e as fontes da identidade 2026 (igual ao site); `identidade.css`, carregado por último, tira degradês e sombras e aplica cantos retos, Clash Display nos títulos e Satoshi na interface |
| `public/assets/` | Logo, símbolo/favicon e fontes (Clash Display e Satoshi, identidade 2026) copiados do site, servidos localmente |
| `api/` | Funções do servidor (Vercel): `solicitacoes`, `checkout`, `verificar-pagamento`, `mp-webhook`, `config`, `mensagens-ia` (Gemini) |
| `lib/` | Cálculo de preço, cliente REST do Supabase e Mercado Pago (sem dependências) |
| `sql/` | Banco: rode no Supabase na ordem `00` → `09`, depois o `10`, `11`, `12`, `13`, `15`, `17`, `18`, `19`, `20`, `21` e, para receber sites personalizados nos modelos prontos, o `31` o `32` (análise e aprovação da CMK antes do pagamento) e o `33` (pagamento só depois da aprovação, blindado no banco) e o `34` (tela Pagamentos do admin: marcar problema de pagamento como resolvido) (o `14` é só dado de teste) |
| `dev-server.mjs` | Roda tudo no seu computador, igual à Vercel |
| `tests/` | Testes automáticos (`npm test`) |

### Telas

| Página | Quem | O que faz |
|---|---|---|
| `login.html` | todos | Entrar, criar conta (e-mail/senha ou **Continuar com Google**), recuperar senha (mostra a solução trazida do site) |
| `completar-cadastro.html` | logado com cadastro pendente | Dados obrigatórios antes de liberar a plataforma (nome, CPF/CNPJ + aceite dos termos; WhatsApp opcional). Salva rascunho enquanto digita |
| `admin-inicio.html` | admin | **Início do admin**: no topo, **Precisa de ação agora** (pagamentos para revisar, aguardando análise, em análise, projetos atrasados, cobranças vencidas, esperando o cliente, pagamento liberado; cada um leva à lista filtrada). Abaixo, o painel de gestão: faturamento (vs. período anterior), vendas, ticket médio, conversão, pendentes, mais vendido, o que vendemos, gráficos, top 5 clientes, atividades, prazos e exportar CSV. Filtro: hoje, 7 dias, 30 dias, mês atual ou personalizado |
| `inicio.html` | cliente | Botão "Montar nova solução", resumo, atualizações dos projetos (notificações), próximo passo, dicas de funcionalidades com preço (e faixa de oferta no topo) e suporte |
| `continuar.html` | cliente | Minhas solicitações: recebe a solução do site, pagar ou aguardar validação |
| `pagamentos.html` | cliente | Cobranças, pagar, "Já paguei — verificar" |
| `pagar.html?pagamento=...` | cliente | **Página de pagamento da CMK**: checkout próprio em etapas (forma de pagamento → dados → confirmação), resumo do pedido e cupom. Pix e cartão (crédito até 12x ou débito) com a cara da CMK, processados pela API do Mercado Pago; sem pedir endereço (o serviço é online). Mostra o QR Code/copia e cola do Pix e confirma sozinha. Sem `MP_PUBLIC_KEY`, o pagamento segue pelo site do Mercado Pago (Checkout Pro), como antes |
| `projetos.html` | cliente | Sites/soluções adquiridos com % de progresso, previsão de entrega e atalho para o repositório |
| `projeto.html?id=...` | cliente/admin | Tudo sobre o produto: etapas, prazo, domínio, pendências, repositório, funcionalidades, pagamentos. Admin avança etapa, muda status/previsão/domínio e cria pendências |
| `projeto.html?id=...#repositorio` | cliente/admin | Repositório do projeto: a equipe envia código e entregas, o cliente envia documentação (até 50 MB por arquivo); cada lado é avisado |
| `perfil.html` | cliente | Nome, WhatsApp, CPF/CNPJ (mascarado), troca de e-mail (com confirmação), troca de senha e "sair de todos os dispositivos" |
| `funcionalidades.html` | cliente | Adquirir nova funcionalidade para um projeto e pagar no Mercado Pago |
| `admin-solicitacao.html?id=...` | admin | **Projeto da solicitação**: cliente (contato e CPF/CNPJ), formato, modelo, data, status, personalização completa (cores, imagens, todos os textos e links, seções ocultas), **Visualizar projeto** (abre o modelo no site com os dados do cliente, sem salvar nada), versões enviadas (baixar cada uma) e histórico com quem fez cada ação. Situação do pagamento em uma linha (bloqueado, liberado, pago) com link para Pagamentos e **Itens e valor** embutido na página (o mesmo editor do modal de Solicitações, `js/editor-solicitacao.js`: remover/adicionar itens, valor final, mensagem, prévia do comprovante, **Aprovar e liberar** e cancelar). Ações no painel lateral: **Iniciar análise**, **Solicitar ajustes** e **Enviar observação** |
| `admin-pagamentos.html` | admin | **Pagamentos**: todas as cobranças (solicitações, funcionalidades e renovações) com cliente, origem (PLN/COG), status, vencida, "aguardando aprovação", busca, filtros de status e período e "consultar no Mercado Pago". Em destaque, **Precisam de revisão** (entrou dinheiro e nada foi liberado: valor divergente, duplicidade, cobrança cancelada, solicitação não aprovada) com o que fazer e **Marcar como resolvido** (`sql/34`). **Cupons de desconto** (`sql/36`): cadastrar, mudar o %, ativar/desativar e excluir. No fim, os últimos avisos do Mercado Pago. O menu mostra quantos esperam revisão |
| `admin-projetos.html` | admin | **Projetos**: todos os projetos com etapa (x de 8), progresso, previsão, pagamento e pendências abertas; atrasados primeiro; filtros Ativos, Atrasados, Entrega em 7 dias, Aguardando cliente, Concluídos. "Abrir" leva ao `projeto.html` |
| `admin.html` | admin | Solicitações (filtro de período feito no banco; `?editar=<id>` abre direto o modal de itens e valor): cada card abre o **modal de validação** — itens com checkbox ("Remover selecionados"), "+ Adicionar funcionalidade" (catálogo ou item personalizado, marcados como "adicionado pela equipe"), valor sugerido recalculado + valor final editável, mensagem ao cliente, resumo com prévia do comprovante, aprovação (quem/quando) e envio pelo WhatsApp; cancelar com motivo. Os avisos do Mercado Pago ficam em Pagamentos |
| `comprovante.html?t=...` | público | Comprovante do pedido aprovado (link único e aleatório, sem login): itens, valor final, status do pagamento e a mensagem da equipe em destaque. "Baixar PDF" usa a impressão do navegador (Salvar como PDF) |
| `mensagens.html` | cliente/admin | **Mensagens**: o cliente conversa com a equipe; o admin vê todas as conversas (clientes + equipe: grupo e diretas entre admins). Texto com *negrito*/_itálico_, áudio gravado no navegador, arquivos até 25 MB (arrastar/colar), editar e apagar a própria mensagem, "visto", tempo real e aviso no sino. Admin: **nota interna** (tag amarela, o cliente nunca vê nem é avisado), **sugestões com IA** (Gemini: sugerir resposta, melhorar o rascunho), detalhes do cliente e **Modelos e WhatsApp** (construir mensagem com IA, variáveis `{primeiro_nome}` `{projeto}` `{link}`, prévia, salvar, copiar e abrir no WhatsApp manualmente, registrando o envio como nota interna) |
| `admin-quadros.html` | admin | **Quadros** (estilo Trello, só a equipe): seletor de quadro por **projeto** (criado sozinho para cada projeto), **empresa** ou **tema interno**; colunas com arrastar e soltar, limite e "conclui"; cartão com descrição, responsáveis, etiquetas, datas, prioridade, capa, checklists, anexos, comentários, histórico, ligação com cliente/projeto, mover entre quadros, duplicar e arquivar; visões Quadro, Lista e **Minhas tarefas**; filtros e busca; cadastro de **Empresas** (clientes e projetos por empresa); avisos no sino (marcado como responsável, comentário, prazo) |
| `jornada.html` | cliente/admin | **Jornada MVP (em teste)**: o cliente responde 9 módulos (bases do projeto; proposta de valor com árvore do problema, segmentos de clientes com objetivos e mapa de oportunidades; concorrência, stakeholders, modelo de negócio, jornada do usuário, funcionalidades, dados e integrações, operação e prazo), com salvamento automático, e envia cada um para revisão; a equipe aprova ou pede ajustes (aviso no sino). Com tudo aprovado, a IA (`lib/ia.js`) lê as respostas e lista as funcionalidades do MVP; horas, valor e prazo são calculados no servidor pelos parâmetros de `lib/jornada.js` (valor da hora em `JORNADA_VALOR_HORA`). O cliente vê escopo, faixa de valor e prazo; horas e valor por item só a equipe. Trilha e perguntas ficam em `lib/jornada.js`; banco no `sql/30_jornada_mvp.sql`; rota `/api/notificacoes?rota=jornada` (código em `lib/jornada-rota.js`; não é um arquivo em `api/` por causa do limite de 12 funções do plano Hobby da Vercel) |
| `admin-clientes.html` | admin | Clientes: cards ou tabela, busca em tempo real por projeto/código/cliente, filtros rápidos (pago/pendente, em andamento/concluído, atrasado, entrega em 7 dias) e o detalhe de cada projeto, onde o admin atualiza % e status até concluir |

**Cliente × admin.** O admin não compra: o menu dele é Início, Solicitações, Pagamentos, Projetos, Clientes e Mensagens (gestão) e Quadros e Jornada MVP (equipe), além de Meu perfil e Sair.
As telas de compra/acompanhamento do cliente (`inicio`, `continuar`, `pagamentos`, `projetos`, `funcionalidades`)
mandam o admin para `admin-inicio.html` mesmo digitando a URL, e as telas de admin mandam o cliente para o `inicio.html`
(`protegerPagina()` em `js/app.js`). No servidor, `/api/solicitacoes` e `/api/checkout` recusam admin
(403 `somente_cliente`), e os dados continuam protegidos pelo RLS.

**Notificações (sino no topo, cliente e admin).** Contador de não lidas, lista e "marcar como lida", pela rota
`/api/notificacoes` (GET lista; POST `marcar_lida`/`marcar_todas`). Atualiza em tempo real (Supabase Realtime) e a
cada 45 s como garantia. A notificação é genérica (`notificacoes`: tipo, título, mensagem, destinatário, lida/lida_em,
data, `metadados`); o servidor cria com `createNotification()` (`lib/notificacoes.js`). O tipo **`compra_oferta`**
(funcionalidade extra paga) já dispara pelo ponto certo (pagamento confirmado → `notificarCompraOferta`), mas **as
regras de quando avisar ainda não estão definidas**: ficam em `lib/notificacoes.config.js`,
`shouldNotifyOnOfferPurchase(event)`, hoje um placeholder desligado (`habilitado: false`, ver os `TODO(regras)`).

**Prazo:** quando um projeto é criado pelo pagamento, a previsão de entrega é calculada pelo tamanho
(tipo da solução, sob medida, quantidade de soluções e complementos) — função `prazo_estimado_dias` no
`sql/09`. Ajuste os dias lá; o admin também pode mudar a previsão de cada projeto.

Não precisa de `npm install`: o projeto não tem dependências. Requer Node.js 20 ou mais novo.

---

## 1. Banco (Supabase)

1. Crie um projeto em supabase.com (ou use o que já tem).
2. **SQL Editor → New query**, cole e rode, nesta ordem:
   - `00_opcional_remover_rascunhos_antigos.sql` — se você já rodou os rascunhos de solicitação
     (consultas salvas "solicitacao_site", "vincular_solicitacao", "definir_valor"...). Apaga só a tabela
     `solicitacoes` antiga e aquelas funções; não mexe em perfis, projetos, etapas, pendências, arquivos,
     funcionalidades nem pagamentos.
   - `01_base.sql` … `09_aplicar_pagamento_mp.sql` (ou o arquivo único `tudo_01_a_09.sql`).
     Eles seguem a estrutura que você já tinha (perfis, projetos com 8 etapas, pendências, arquivos,
     funcionalidades, pagamentos) e só acrescentam o que falta, sem apagar dados.
   Todos podem rodar mais de uma vez.
3. **Authentication → URL Configuration**:
   - Site URL: `https://app.cmkcogit.com.br`
   - Redirect URLs: `https://app.cmkcogit.com.br/**` e `http://localhost:3000/**`
4. **Authentication → Providers → Email**: deixe "Confirm email" ligado (recomendado). O cliente
   precisa abrir o link de confirmação **no mesmo navegador** para a solução montada continuar com ele.
   **Proteção anti-robô (CAPTCHA)**: em Authentication → Attack Protection, "Enable CAPTCHA protection" com o
   provedor **Cloudflare Turnstile** e a *Secret key* do widget. Na Vercel, `TURNSTILE_SITE_KEY` = *Site key* do
   **mesmo** widget (é pública; vai para o navegador pelo `/config.js`). No widget da Cloudflare, os domínios
   permitidos precisam ter `app.cmkcogit.com.br` (e `localhost` para testar local). Com o CAPTCHA ligado e sem a
   site key, entrar com senha, criar conta e "esqueci minha senha" falham com
   *"captcha protection: request disallowed"*. O login com Google não usa CAPTCHA. Código: `public/js/captcha.js`.
5. Cadastre-se no app (passo 3), depois troque o e-mail em `10_tornar_admin.sql` e rode para virar admin.
6. Rode `11_repositorio_notificacoes_perfil.sql`. Ele cria o bucket privado `arquivos` no Storage (repositório
   de cada projeto, pastas `<projeto>/equipe` e `<projeto>/cliente`), a tabela `notificacoes` com os avisos
   automáticos (etapa avançou, nova previsão, arquivo novo, pendência, funcionalidade paga/entregue) e mantém
   o e-mail do perfil igual ao do login quando o cliente troca de e-mail.
   Sem o `11`, o app continua funcionando, só sem notificações e sem envio de arquivos.
7. Rode `12_cadastro_google.sql` (login com Google e "cadastro concluído") — **antes** de publicar a versão
   do app que tem o botão do Google. Veja a seção 5.
8. Rode `13_painel_admin.sql` **antes** de publicar a versão com o painel de gestão. Ele acrescenta em `projetos`
   o `progresso` (% definida pelo admin; vazio = calculado pelas etapas, como antes) e o `concluido_em`
   (preenchido para os já concluídos com a data da última etapa fechada), a função `admin_atualizar_andamento`
   (100% = concluído, com data registrada), as consultas agregadas do painel (`admin_dashboard` e
   `admin_vendas_periodo`, que contam só pagamentos **pagos**, no fuso de Brasília) e, nas notificações, `metadados`,
   `lida_em` e o tempo real.
9. Rode `15_validacao_comprovante.sql` **antes** de publicar o modal de validação: guarda quem aprovou e quando,
   o link único e a cópia do comprovante, e o motivo/quem/quando do cancelamento. A aprovação continua sendo o status
   "aguardando pagamento" (o checkout não muda).
10. Opcional, só para ver o sino com dados: `14_seed_notificacoes_teste.sql` (troque o e-mail do cliente de teste
   dentro dele). Apague depois com a consulta do fim do arquivo.
11. Rode `17_codigo_plano.sql`: as solicitações passam a se chamar **PLN-2026-0001** (Plano; quando pago vira o
   projeto COG-2026-100). As que já existem são renumeradas e o código é trocado no nome do projeto, nas cobranças,
   nas notificações e no comprovante.
12. Opcional, para limpar testes: `16_opcional_zerar_solicitacoes.sql` mantém só as solicitações **pagas de verdade**
   (status paga + cobrança confirmada) e apaga o resto. Rode a prévia antes; rode o 16 **antes** do 17 para a
   numeração recomeçar do 0001.
13. Rode `18_cpf_cnpj.sql` **antes** de publicar a versão que pede CPF/CNPJ. O perfil ganha `documento` (só números,
   dígitos verificadores conferidos pelo banco), visível só para o próprio cliente e o admin. O cliente grava pela
   função `salvar_documento` (Meu perfil) ou ao concluir o cadastro, que passa a exigir o documento. Contas antigas
   continuam entrando, mas o `/api/checkout` só abre o pagamento depois do documento informado (manda para
   "Meu perfil") e envia CPF/CNPJ ao Mercado Pago. Na tela ele aparece mascarado (`***.456.789-**`).
14. Rode `19_assinaturas.sql` para os **planos mensal e anual** do modelo pronto. Quando a cobrança de um pedido com
   plano mensal/anual é paga, nasce uma assinatura com o próximo vencimento. Todo dia a rotina `/api/renovacoes`
   (cron da Vercel em `vercel.json`) cria a cobrança da renovação 7 dias antes do vencimento, em **Pagamentos**,
   avisa no sino e manda e-mail. Pagou, o vencimento avança um período; o cliente pode **cancelar a renovação**
   em Pagamentos (o site fica no ar até o fim do período pago). Renovação automática no cartão só se o cliente
   pedir (veja o item 15).
   Na Vercel, configure `CRON_SECRET` (qualquer texto longo e aleatório) e, para os e-mails, `RESEND_API_KEY` e
   `EMAIL_FROM` (ex.: `CMKCOGIT <cobranca@cmkcogit.com.br>`, com o domínio verificado no [Resend](https://resend.com)).
   Sem o Resend, a cobrança e o aviso no sino continuam funcionando, só sem e-mail.
15. Rode `20_renovacao_cartao.sql` para a **renovação automática no cartão** (opcional para o cliente). Em
   Pagamentos → Seus planos, "Renovar automaticamente no cartão" cria uma assinatura no Mercado Pago
   (`POST /preapproval`, rota `/api/assinatura`) e leva o cliente para cadastrar o cartão; na volta a plataforma
   confere e liga a renovação automática (a cobrança manual pendente é cancelada). A rotina diária consulta cada
   assinatura no Mercado Pago e registra como paga cada cobrança nova do cartão (o vencimento avança). Se a
   assinatura for cancelada lá, ou o cartão não for cobrado em até 5 dias do vencimento, volta para a cobrança por
   e-mail + Pagamentos e o cliente é avisado. Cancelar o plano também cancela no Mercado Pago. Teste com a conta de
   teste do Mercado Pago antes de divulgar.

16. Rode `25_mensagens.sql` para a tela de **Mensagens**: tabelas `conversas`, `mensagens`, `conversa_leituras` e
   `modelos_mensagem` (com 5 modelos iniciais), bucket privado `mensagens` no Storage (`<conversa>/publico|interno/...`),
   regras de acesso (a nota interna e o anexo dela são invisíveis para o cliente no próprio banco), aviso no sino e tempo real.
   **IA (gratuita, Groq):** crie uma chave em [console.groq.com/keys](https://console.groq.com/keys) e, na Vercel, configure
   `GROQ_API_KEY` (opcional: `GROQ_MODEL`, padrão `openai/gpt-oss-120b`). Também aceita o Gemini (`GEMINI_API_KEY`,
   `GEMINI_MODEL`); com os dois, a Groq vem primeiro e o Gemini é a reserva quando ela está no limite. Sem chave, as mensagens
   funcionam normalmente e o painel de IA avisa que não está configurado. Só administradores usam a IA (rota `/api/mensagens-ia`).

17. Rode `26_mensagens_assunto_projeto.sql`, `27_quadros.sql` e `28_quadros_integridade.sql` para o assunto/projeto nas
   mensagens e para os **Quadros** de tarefas e o cadastro de **Empresas**. O lembrete de prazo dos cartões roda na
   mesma rotina diária `/api/renovacoes`.

18. Rode `29_assistente_uso.sql` para o **Assistente IA** (só admin): botão fixo em todas as telas do admin e no
   cabeçalho de Mensagens, chat com resposta em streaming (rota `/api/mensagens-ia?modo=assistente`, código em `lib/assistente.js`, Groq
   `openai/gpt-oss-120b`). **Atenção:** o plano Hobby da Vercel aceita no máximo 12 arquivos em `api/` (o `npm test` confere).
   A tabela `ia_uso` só conta pedidos e tokens para respeitar o limite da Groq (não guarda conversas; o histórico
   fica só na aba do navegador). Ajustes em `config/assistente.config.js` (modelo, temperatura, orçamentos e limites).
   **Base de conhecimento:** pasta `knowledge/`, um `.md` por assunto. O `00-identidade-e-regras.md` vai sempre; dos
   outros entram só as **seções** (`## ...`) que combinam com a pergunta (palavras do cabeçalho `palavras:`), dentro do
   orçamento de tokens. Seção só com o comentário-guia não vai para a IA, que então diz que não tem a informação.
   Escreva só fatos reais e, depois de mudar um `.md`, rode `npm run base` (gera `lib/base-conhecimento.gerada.js`,
   que vai junto no deploy; o `npm test` avisa se esquecer). Chave: usa `GROQ_API_KEY`; opcional `GROQ_API_KEY_ASSISTENTE` para uma chave só dele.

19. Rode `36_cupons.sql` **antes** de publicar a versão com **cupons de desconto** (veja "Cupons de desconto" mais abaixo).
   Cria a tabela `cupons` (já com `EJNPODJOVENS` e `AQUIRP` a 10%) e as colunas do cupom em `pagamentos`. Sem ele, a
   etapa de pagamento não abre.
   Já rodou o 36 com os códigos antigos (`AQRP10`, `PODEJOVENS10`)? Rode também `37_codigos_cupons.sql`: os cupons
   passam a ser **AQUIRP** (Aqui é Rio Preto) e **EJNPODJOVENS** (Pode Jovens), e os códigos antigos deixam de valer.
   Depois rode `38_cupons_faixa_valor.sql`: os dois cupons passam a dar **10% em serviços abaixo de R$ 1.000,00** e
   **20% em serviços a partir de R$ 1.000,00** (colunas `valor_faixa` e `percentual_faixa` em `cupons`).

20. Rode `39_acessos_clientes.sql` para o **aviso de acesso** (veja "Aviso de acesso de cliente" mais abaixo): cria a
   tabela `acessos_clientes` e a função `registrar_acesso_cliente`. Sem ele a plataforma funciona normalmente, só não
   avisa. O e-mail usa o mesmo Resend das renovações (`RESEND_API_KEY` e `EMAIL_FROM` na Vercel).

21. Rode `40_cupom_do_site.sql` **antes** de publicar a versão com **cupom no "Monte sua solução"** (veja "Cupom digitado
   no site" em "Cupons de desconto"): cria `cupom_id` e `cupom_codigo` em `solicitacoes`.

22. Rode `41_cupom_do_site_removido.sql` **antes** de publicar a versão em que o cupom do site **volta sozinho** à
   cobrança: cria `cupom_removido_em` em `solicitacoes` (quando o cliente tira o cupom do site no pagamento).

23. Rode `42_reembolsos.sql` **antes** de publicar a versão com o botão **Pedir reembolso** (veja "Página de pagamento
   da CMK e reembolso" mais abaixo): cria a tabela `reembolsos` (protocolo REE-2026-0001), os avisos no sino e o gatilho
   que fecha o pedido quando a cobrança é estornada.

24. **Segurança (auditoria):** rode, nesta ordem, `43_seguranca_cobrancas.sql`, `44_seguranca_permissoes.sql` e
   `45_seguranca_limites.sql`. O app funciona antes e depois deles, mas as correções do banco só valem depois de rodar.
   - **43:** o pagamento só é aceito pelo valor aprovado hoje (link antigo vai para revisão); contestação avisa a equipe;
     renovação estornada volta o período; compra estornada cancela o plano; cobrança de funcionalidade acompanha o catálogo.
     **Ao rodar, cobranças de funcionalidade em aberto com preço antigo passam ao preço atual.**
   - **44:** funções internas fora da API, limites de envio de arquivos, dados internos do orçamento da Jornada só para o
     admin. **Telefones que não têm de 10 a 13 números são apagados do perfil.**
   - **45:** limite de solicitações por hora e de tentativas de cupom; uma geração de orçamento da Jornada por vez.
   Não rode de novo o `09`, `11`, `19`, `20`, `25`, `26`, `27`, `30`, `31` ou `33` depois deles: esses arquivos trazem as
   versões antigas das mesmas funções e políticas. Se rodar, rode o 43, o 44 e o 45 em seguida (`conferir_banco.sql` acusa).

**O banco está atualizado?** Rode `sql/conferir_banco.sql` no SQL Editor (só leitura, não altera nada).
A primeira linha diz **TUDO CERTO** ou lista o que **FALTA** e qual arquivo rodar.

**Tem dado falso ou de teste?** Rode `sql/auditar_dados.sql` (também só leitura): aponta notificações de exemplo do
`sql/14`, pagamentos "pagos" sem confirmação do Mercado Pago, solicitações/projetos "pagos" sem cobrança paga, contas
de teste, cobranças esquecidas e o que mais estiver inconsistente, cada um com o que fazer.

Se mudar um preço no site (`js/data.js`), mude também em `sql/02_catalogo.sql` e rode de novo:
**quem decide o valor cobrado é o banco**, não o navegador.

## 2. Mercado Pago — credenciais de teste

1. developers.mercadopago.com.br → **Suas integrações** → crie uma aplicação (Checkout Pro).
2. **Contas de teste** → crie duas: um **vendedor** e um **comprador**.
3. Entre no painel com a conta de teste **vendedora** e copie o **Access Token de produção** dela
   (começa com `APP_USR-`). É esse que vai em `MP_ACCESS_TOKEN` durante os testes.
4. Para pagar no teste: janela anônima, entre no Mercado Pago com a conta de teste **compradora**.
   Cartão Mastercard `5480 8328 0103 3311`, CVV `123`, validade `11/30`, CPF `12345678909`.
   O **nome no cartão** decide o resultado: `APRO` aprova, `OTHE` recusa, `CONT` deixa pendente.

> Pix e boleto no teste ficam "pendentes" (não há como pagá-los de verdade). Para ver o fluxo
> completo até "Pago", use o cartão com `APRO`.

As chaves que foram coladas em conversas anteriores devem ser **trocadas** antes de ir para produção.

**Pagamento dentro da plataforma (pagar.html):** na mesma aplicação, em **Credenciais**, copie também a
**Public Key** (começa com `APP_USR-`, ou `TEST-` nas credenciais antigas de teste) para `MP_PUBLIC_KEY`. Ela é pública
(vai para o navegador pelo `/config.js`) e liga o formulário do Mercado Pago na página da CMK. Use a Public Key **da
mesma conta** do `MP_ACCESS_TOKEN`. Sem ela, tudo continua pelo Checkout Pro.

## 3. Rodar no seu computador

```bash
cp .env.example .env.local     # preencha Supabase + MP_ACCESS_TOKEN (teste)
npm run dev                    # http://localhost:3000
npm test                       # testes automáticos (e confere as versões de CSS/JS)
npm run versionar              # depois de mudar qualquer CSS/JS em public/
```

**Mudou CSS ou JS? Rode `npm run versionar` antes do commit.** Os HTMLs apontam para
`app.js?v=<hash>`: o navegador guarda CSS/JS por 1 ano (troca de tela sem baixar nada) e,
como o endereço muda junto com o conteúdo, ninguém fica com versão velha depois do deploy.
O `npm test` falha se alguma versão estiver desatualizada.

Para testar o caminho completo site → app no computador, rode o site também
(`npm run dev` na pasta do site, porta 4173). Quando o site roda em `localhost`, o botão
"Continuar na plataforma" já aponta para `http://localhost:3000`.

Roteiro de teste:
1. No site, diagnóstico → **Landing Page → Modelos Prontos** → "Continuar na plataforma".
2. Crie a conta → confirme o e-mail (mesmo navegador) → a solicitação aparece com R$ 500.
3. **Pagar com Mercado Pago** → pague com a conta compradora e o cartão `APRO`.
4. No computador o Mercado Pago **não volta sozinho** (só volta automaticamente para endereços https):
   clique em "Voltar ao site" no comprovante, ou abra **Pagamentos → Já paguei — verificar**.
   O servidor consulta o Mercado Pago e o status vira **Pago**; o projeto aparece em "Meus projetos".
5. Abra **Meus projetos** → o projeto: progresso, 8 etapas e previsão de entrega. Como admin, avance a etapa.
6. **Adquirir nova funcionalidade** → escolha o projeto → pague → o pedido aparece como "Paga" no projeto.
7. Repita com **Site Institucional → Sob medida**: fica "Em validação". Entre como admin em
   **Solicitações**, defina o valor, e o cliente consegue pagar.
8. Em **Clientes** veja quem comprou o quê; abra um projeto e mude a % e o status (100% conclui). Em **Solicitações**,
   a tabela "Últimos avisos do Mercado Pago" mostra tudo que o Mercado Pago informou.
9. No **Início** do admin confira o painel (troque o período, passe o mouse no gráfico, exporte o CSV). Digite
   `/pagamentos.html` logado como admin: volta para o painel. Logado como cliente, `/admin-clientes.html` volta ao início.
10. Em **Solicitações**, clique num card "Em validação": marque dois itens → "Remover selecionados" (o valor sugerido
   cai), "+ Adicionar funcionalidade" (busque no catálogo ou crie um personalizado), mude o valor final e escreva a
   mensagem → "Aprovar e liberar" → confira a prévia → confirme: o WhatsApp do cliente abre com o link do comprovante e
   a solicitação sai do filtro "Em validação". Feche com alteração não salva: o modal pede confirmação.
   **WhatsApp:** o link `wa.me` só leva texto, por isso o comprovante vai como link. Envio automático do PDF exige a API
   oficial do WhatsApp Business (fase 2).

**Webhook no computador (opcional):** o Mercado Pago só chama endereços públicos. Rode um túnel
(ex.: `cloudflared tunnel --url http://localhost:3000`), coloque o endereço https em `PUBLIC_URL`
no `.env.local` e reinicie. Sem isso, a confirmação funciona pela volta/botão de verificação.

## 4. GitHub + Vercel

1. Crie um repositório (ex.: `cmkcogit-app`) e envie esta pasta (o `.env.local` fica de fora pelo `.gitignore`).
2. vercel.com → **Add New → Project** → importe o repositório. Framework: **Other**. Não precisa de
   comando de build (o `vercel.json` já define a pasta `public`).
3. **Settings → Environment Variables**, só em **Production**: as mesmas do `.env.example`, com
   `APP_URL=https://app.cmkcogit.com.br` e o Access Token da sua conta **real**. Marque como *Sensitive* a
   `SUPABASE_SERVICE_ROLE_KEY`, o `MP_ACCESS_TOKEN`, o `MP_WEBHOOK_SECRET` e o `CRON_SECRET`.
   **Preview** precisa de valores próprios: outro projeto do Supabase (de teste) e o token de **teste** do Mercado Pago.
   Cada branch vira um endereço de preview: com as chaves de produção, código não revisado teria acesso total aos dados dos
   clientes e à conta do Mercado Pago. Sem um projeto de teste, deixe o Preview sem essas chaves e mantenha
   **Settings → Deployment Protection** ligado.
   O `vercel.json` (Content-Security-Policy) libera só o Supabase de produção (`elhcolbjwpbrvbuesrrq.supabase.co`): se
   trocar de projeto, ou para o Preview falar com o de teste, ajuste o endereço lá.
4. **Settings → Domains** → adicione `app.cmkcogit.com.br` e crie no seu DNS o registro que a Vercel
   indicar (normalmente `CNAME app → cname.vercel-dns.com`).
5. Mercado Pago → sua aplicação → **Webhooks** (modo produção): URL
   `https://app.cmkcogit.com.br/api/mp-webhook`, evento **Pagamentos**. Copie a **assinatura secreta**
   para `MP_WEBHOOK_SECRET` na Vercel e faça um novo deploy. Com ela preenchida, aviso **sem assinatura** ou com a
   assinatura errada é recusado (401). Confira em Webhooks → **Simular notificação**: tem que responder 200. Se responder
   401, o segredo da Vercel não é o da aplicação que está em `MP_ACCESS_TOKEN`. Enquanto isso os pagamentos ainda são
   confirmados pela volta do checkout, pela página de pagamento e pela rotina diária.

Cada `git push` na branch principal publica sozinho; cada branch/PR ganha uma URL de preview.

## 5. Login com Google

O botão **Continuar com Google** (em "Entrar" e em "Criar conta") usa o OAuth do próprio Supabase
(`signInWithOAuth`): a sessão é a mesma do login por e-mail, e nenhum segredo fica no navegador.

**Regra:** ter sessão do Google não é ter cadastro. Toda página interna (`protegerPagina()` em `js/app.js`)
e as rotas `/api/solicitacoes` e `/api/checkout` exigem `profiles.cadastro_concluido_em` preenchido.
Quem não concluiu vai para `completar-cadastro.html`. Só o banco grava esse campo, pela função
`concluir_cadastro()`, depois de validar nome e aceite dos termos (os mesmos obrigatórios do cadastro por e-mail).

### 5.1 Banco
Rode `sql/12_cadastro_google.sql` no SQL Editor. Ele marca como concluídas **uma única vez** as contas que já
existiam (cadastro por e-mail e admins), então ninguém antigo é bloqueado. Pode rodar de novo sem efeito.

### 5.2 Google Cloud (credenciais OAuth)
1. console.cloud.google.com → crie ou escolha um projeto.
2. **Google Auth Platform → Branding** (tela de consentimento): nome do app "CMK COGIT", e-mail de suporte,
   links da Política de Privacidade e dos Termos do site. Em **Authorized domains** adicione `cmkcogit.com.br`
   e `SEU-PROJETO.supabase.co`.
3. **Audience**: tipo **External** → **Publish app** (em "Testing" só os e-mails de teste conseguem entrar).
4. **Data access**: só os escopos básicos `openid`, `.../auth/userinfo.email` e `.../auth/userinfo.profile`
   (não exigem verificação do Google).
5. **Clients → Create client → Web application**:
   - Authorized JavaScript origins: `https://app.cmkcogit.com.br` e `http://localhost:3000`
   - Authorized redirect URIs: `https://SEU-PROJETO.supabase.co/auth/v1/callback`
     (é a "Callback URL" que aparece no Supabase, passo 5.3)
6. Copie o **Client ID** e o **Client secret**. O secret vai **só** no painel do Supabase — nunca no
   código, no `.env.local` nem na Vercel.

### 5.3 Supabase
1. **Authentication → Sign In / Providers → Google**: ligue, cole Client ID e Client secret, salve.
2. **Authentication → URL Configuration**: Site URL `https://app.cmkcogit.com.br`; Redirect URLs
   `https://app.cmkcogit.com.br/**` e `http://localhost:3000/**` (os mesmos do passo 1.3; o app volta
   para `/login.html`). Para testar em previews da Vercel, acrescente a URL do preview com `/**`.
3. Deixe a vinculação automática de identidades como está (padrão) e "Allow manual linking" desligado:
   o Supabase só junta o Google a uma conta de e-mail existente quando o e-mail está **confirmado**; o app
   não junta contas por conta própria.

Não é preciso mudar variáveis de ambiente nem o `vercel.json`.

### 5.4 Como testar
1. **Criar conta → Continuar com Google** com uma conta nova → cai em "Concluir cadastro" com nome e e-mail
   do Google → tente concluir sem aceitar os termos (bloqueia) → digite o WhatsApp, espere "Rascunho salvo",
   feche a aba → abra `/projetos.html` direto: volta para "Concluir cadastro" com o WhatsApp salvo →
   aceite e conclua → abre a plataforma.
2. **Entrar → Continuar com Google** com essa mesma conta → vai direto para o início (sem perfil duplicado:
   `select email, count(*) from profiles group by 1 having count(*) > 1;` deve voltar vazio).
3. Clique em Continuar com Google e **cancele** na tela do Google → volta ao login com aviso.
4. Entre com **e-mail e senha** numa conta antiga → entra normalmente.
5. Entre como **admin** → abre o painel de gestão (menu de admin, sem as telas de compra).

## Segurança — o que já está garantido

- O valor cobrado vem sempre do banco (`catalogo_precos` / valor definido pelo admin); preço enviado pelo navegador é ignorado.
- Confirmação só depois de consultar o pagamento na API do Mercado Pago, conferindo cobrança (`external_reference`), valor e moeda. Valor diferente não libera nada e fica registrado.
- Webhook com assinatura `x-signature` obrigatória (com `MP_WEBHOOK_SECRET`), resposta sempre `ok`; avisos repetidos não duplicam nada.
- Site personalizado pelo cliente é limpo ao salvar e ao ler (`limparPersonalizacao` em `app.js`): links só http, https, mailto, tel e internos do site (`#contato`, `privacidade.html`); logotipo SVG vira PNG.
- Sair apaga deste navegador a sessão (mesmo com o servidor de login fora do ar), a solução pendente, o site personalizado, os rascunhos de mensagem e a conversa com o Assistente IA.
- Link com `#cfg=` ou com sessão na URL que não começou neste navegador só vale depois que a pessoa confirma.
- RLS: cada cliente só vê o que é dele; cliente não cria/altera cobranças nem projetos; ninguém vira admin pelo cadastro (nem pelo Google).
- Cadastro concluído só pelo banco (`concluir_cadastro`); o cliente só consegue alterar nome e telefone do próprio perfil.
- A `service_role` e o token do Mercado Pago ficam só no servidor; `/config.js` entrega apenas a chave pública (anon).
- Uma cobrança pendente por solicitação; dois cliques em "Pagar" reaproveitam o mesmo link.

## Observações

- O `Content-Security-Policy` do `vercel.json` libera só o projeto do Supabase de produção. Se trocar de projeto ou usar domínio próprio, ajuste em `connect-src`, `img-src` e `media-src` (nas duas regras: geral e `/pagar.html`).
- O supabase-js é carregado do jsDelivr com versão fixa (`2.45.4`).

## Análise e aprovação da CMK antes do pagamento

Toda solicitação começa em **Aguardando análise da CMK** e o pagamento só é liberado quando um administrador aprova. O checkout (`api/checkout.js`) recusa qualquer status diferente de `aguardando_pagamento`, inclusive acessado direto pela URL.

| Status (`solicitacoes.status`) | Rótulo | Quem muda |
|---|---|---|
| `em_validacao` | Aguardando análise da CMK | criação, reenvio do cliente, pedido de revisão da proposta |
| `em_analise` | Em análise | admin: Iniciar análise |
| `ajustes_solicitados` | Ajustes solicitados | admin: Solicitar ajustes (com mensagem) |
| `aguardando_cliente` | Aguardando aprovação do cliente | admin aprova **mudando itens** do cliente; o cliente aprova ou pede revisão |
| `aguardando_pagamento` | Aprovado pela CMK — aguardando pagamento | admin: Aprovar projeto (sem mudar itens) ou cliente aprova a proposta |
| `paga` | Pagamento confirmado | Mercado Pago (`sql/09`). Depois disso o **projeto** mostra "Em desenvolvimento" e, concluído, "Site entregue" |

- Rotas (sem criar funções novas na Vercel): ações do admin em `api/admin-solicitacao.js` (`analisar`, `ajustes`, `observacao`, `aprovar`), ações do cliente em `api/solicitacoes.js` (`reenviar`, `aprovar_proposta`, `recusar_proposta`). Regras em `lib/fluxo-solicitacao.js`.
- Histórico em `solicitacao_eventos` (autor, papel e data de cada ação) e versões da personalização em `solicitacao_versoes`; arquivo em `arquivos/solicitacoes/<id>/[vN/]personalizacao.json`. A versão aprovada fica em `versao_aprovada`.
- O cliente edita em **Minhas solicitações**: "Editar e reenviar" (ou "Personalizar agora") abre o editor do modelo no site, que devolve os dados; a nova versão vai para o Storage e a solicitação volta para a análise. Mudança depois da aprovação cancela a cobrança aberta e exige nova análise.
- Notificações: a CMK recebe "Nova solicitação" e "Cliente reenviou com alterações"; o cliente recebe recebida, em análise, ajustes, proposta, aprovado/pagamento liberado e mensagens da equipe (o "pagamento confirmado" já vem do projeto criado).

### Pagamento só depois da aprovação (sql/33)

Regra: **só existe cobrança pagável quando a solicitação está em `aguardando_pagamento`**. Garantido em quatro camadas:

1. **Banco** (`sql/33_pagamento_so_aprovado.sql`): a solicitação saiu de `aguardando_pagamento` (análise reaberta, ajustes, proposta
   com alterações, cliente pediu revisão, reenvio, cancelamento) → as cobranças pendentes dela são canceladas na hora (gatilho).
   `aplicar_pagamento_mp` não cria projeto se a solicitação não estiver aprovada (resultado `solicitacao_nao_liberada`).
2. **Mercado Pago**: o link do checkout vence em 72 h (`expires`) e só é reaproveitado por 48 h (`pagamentos.link_criado_em`).
   Link antigo guardado pelo cliente não serve depois que a solicitação muda.
3. **Servidor**: `/api/checkout` recusa (409) a solicitação ou a cobrança de solicitação fora de `aguardando_pagamento`. Aprovar com
   alterações da equipe (`aguardando_cliente`) não deixa cobrança aberta: ela nasce quando o cliente aprova e clica em pagar.
4. **Tela**: o botão "Pagar" só aparece em `aguardando_pagamento` (Minhas solicitações e Pagamentos). Se a situação mudar com a
   página aberta, o clique mostra o aviso e recarrega a lista.

**Avisos à equipe (sino):** cada pagamento confirmado e todo pagamento recebido que precisa de revisão: valor divergente,
duplicidade, cobrança cancelada ou solicitação não aprovada (nesses casos nada é liberado: aprove ou estorne no Mercado Pago).

**Conciliação diária:** a rotina `/api/renovacoes` consulta no Mercado Pago as cobranças pendentes com checkout aberto nos
últimos 30 dias e aplica as aprovadas (Pix ou boleto pagos sem webhook nem "Já paguei").

A função antiga `admin_decidir_solicitacao` (sql/08), que aprovava sem histórico, comprovante nem aviso, é removida pelo 33.

### Avisos por e-mail para a equipe: acesso de cliente (sql/39) e pagamento confirmado

- Quando um **cliente** abre a plataforma, a CMK recebe um e-mail em **contato@cmkcogit.com.br** com a identidade
  visual (topo grafite com a logo, azul da marca). Ele traz:
  - nome, e-mail e telefone (com link para o WhatsApp), data e hora (horário de Brasília);
  - por qual página entrou, o dispositivo e o acesso anterior;
  - a situação do cliente: solicitações em análise, aprovadas aguardando pagamento, pagas, projetos ativos e valor em aberto;
  - os botões "Ver no painel" e "Chamar no WhatsApp". **Responder** o e-mail escreve direto para o cliente (`reply_to`).
- **Um e-mail por acesso:** a aba manda um sinal ao abrir uma página protegida (no máximo a cada 10 minutos). O banco
  junta os sinais de uma mesma visita, e só depois de **30 minutos sem sinal** a próxima abertura conta como acesso novo.
  Duas abas ao mesmo tempo não geram dois e-mails. Administradores não geram aviso.
- Cada acesso fica em `acessos_clientes` com `email_status`: `enviado`, `sem_configuracao` (falta o Resend na Vercel)
  ou `erro`. Só admin lê (RLS); só o servidor grava. O destinatário é fixo em `lib/acessos.js` (`EMAIL_AVISO_ACESSO`).
- Falha no e-mail nunca aparece para o cliente.
- **Pagamento confirmado:** quando o pagamento de um cliente é confirmado, sai outro e-mail para o mesmo endereço, com a
  mesma identidade visual (`lib/aviso-pagamento.js`, layout em `lib/email-equipe.js`). Ele traz:
  - o valor pago em destaque e a forma de pagamento;
  - a cobrança e o tipo (solicitação, funcionalidade ou renovação);
  - o valor original e o cupom com o desconto, quando houver;
  - o nº no Mercado Pago, o projeto criado, os dados do cliente e por onde a confirmação chegou.
  - Sai **uma vez por cobrança**: só quando `aplicar_pagamento_mp` devolve `pago`, venha a confirmação do webhook, da volta
    do checkout, do "Já paguei" ou da conferência diária. As repetições (`ja_processado`) não mandam de novo.
  - Falha no envio não atrapalha a confirmação. Não precisa de SQL novo.

### Cupons de desconto (sql/36)

- **Cliente:** o botão "Pagar" (Minhas solicitações, Pagamentos e Funcionalidades) abre a **etapa de pagamento** antes do
  Mercado Pago: valor original, campo **Cupom de desconto** com **Aplicar cupom**, confirmação "Cupom aplicado com sucesso",
  desconto, total a pagar e **Remover cupom**. "Ir para o pagamento" abre o Mercado Pago já com o valor com desconto.
- **Regras (no servidor, `lib/cupons.js`, pela rota `/api/checkout` com `acao` = `resumo`, `aplicar_cupom` ou `remover_cupom`):**
  só vale código cadastrado e **ativo** na tabela `cupons`; **um cupom por compra** (para trocar, remove o atual); **sem limite**
  de uso por cliente, CPF, e-mail ou conta; o desconto é calculado no servidor sobre o valor da cobrança (o navegador só manda
  o código). Renovação de plano mensal/anual não aceita cupom (não é compra nova).
- **Desconto pela faixa de valor (`sql/38`):** o servidor olha o valor original da cobrança e escolhe o %:
  abaixo de `valor_faixa` usa `percentual`; a partir dele (inclusive) usa `percentual_faixa`. AQUIRP e EJNPODJOVENS:
  **10% abaixo de R$ 1.000,00 e 20% a partir de R$ 1.000,00** (R$ 999,99 → R$ 899,99; R$ 1.000,00 → R$ 800,00).
  A etapa de pagamento explica a regra e diz qual % aquele serviço recebe. Cupom sem faixa dá sempre o mesmo %.
- **Registro:** a cobrança guarda `cupom_codigo`, `cupom_percentual`, `valor_original`, `desconto_valor` e `valor` (= valor
  cobrado). O banco recusa cobrança com cupom cujo valor não feche (`pagamentos_cupom_check`).
- **Desativar ou excluir** (admin → Pagamentos → Cupons de desconto) impede novas aplicações. Em cobrança **em aberto**
  com o cupom, ele sai antes de abrir o Mercado Pago e o cliente vê o novo valor. Cobranças **já pagas** não mudam
  (o código e o desconto ficam copiados nelas, mesmo se o cupom for excluído). Mudar o % ou a faixa vale para as cobranças em aberto.
- **Renomear:** em **Editar cupom**, o campo do código fica travado; clicar nele (ou no nome do cupom na lista) abre um
  modal de confirmação. Confirmado e salvo, **só o novo nome vale**: o antigo passa a dar "cupom inválido". O desconto e a
  faixa não mudam. Cobranças em aberto com o cupom passam a mostrar o novo nome (pelo `cupom_id`); cobranças pagas
  guardam o nome usado na época, e a contagem de usos continua (é feita pelo `cupom_id`).
- **Cupom digitado no site (`sql/40`):** no fim do "Monte sua solução" (site, repositório CMK-Cogit) o visitante digita o
  cupom e clica em **Aplicar**. O site confere em `GET /api/solicitacoes?cupom=CODIGO` (público, liberado por CORS só para
  `www.cmkcogit.com.br`, `cmkcogit.com.br` e o teste local `localhost:4173`; responde só se vale e a regra 10% / 20%), mostra
  o desconto e guarda o cupom no navegador (7 dias). Ao clicar em "Continuar na plataforma", o código vai no link `#cfg=`
  (campo `cupom`). Ao criar a solicitação, o servidor confere de novo e grava `cupom_id`/`cupom_codigo` nela (a equipe vê
  "Cupom do site" na solicitação e no aviso de nova solicitação). O desconto entra **sozinho na cobrança** (depois da
  aprovação da CMK), pela mesma regra de sempre e sobre o valor aprovado; a etapa de pagamento avisa "O cupom X que você
  usou no site foi aplicado". Se não coube (ex.: aprovado por R$ 1,00, o desconto deixaria abaixo do mínimo de R$ 1,00) ou
  o valor mudou, ele é tentado de novo **toda vez que o cliente abre o pagamento** com a cobrança sem cupom — o cliente
  não precisa digitar de novo. Se o cupom foi desativado/excluído, não aplica e avisa. O cliente pode remover o cupom na
  etapa de pagamento: fica registrado (`cupom_removido_em`, sql/41) e ele não volta sozinho (digitado, ainda vale).
  Renomear o cupom atualiza o nome na solicitação (gatilho).
- **Admin:** cadastrar (código, %, faixa "a partir de R$" com o % dela, e descrição), editar o cupom (nome, desconto e faixa), ativar/desativar e excluir; a lista mostra quantas cobranças
  pagas usaram cada cupom e o total de desconto. As cobranças com cupom mostram o código e o desconto na tabela.

## Página de pagamento da CMK e reembolso

### Pagamento na página da CMK (pagar.html)

Antes o cliente era levado para o site do Mercado Pago. Agora, com `MP_PUBLIC_KEY` configurada, "Pagar" abre
`pagar.html`: um checkout **próprio da CMK** (sem formulário com cara de Mercado Pago), em três etapas — forma de
pagamento, dados, confirmação — com o resumo do pedido e o cupom à direita. O Mercado Pago fica por baixo, só pela API:

- **Pix:** um clique em "Gerar Pix"; o servidor cria o pagamento e a página mostra o QR Code.
- **Cartão (crédito até 12x ou débito):** número, validade e código ficam em **Secure Fields** do MercadoPago.js
  (campos em iframe, estilizados como os campos da CMK). A bandeira e as parcelas (`getPaymentMethods`,
  `getInstallments`) aparecem sozinhas; o cliente digita só o nome impresso e o CPF/CNPJ do titular (exigência do
  Mercado Pago). O navegador troca o cartão por um token de uso único; o SDK anexa ao token a identificação do aparelho
  (antifraude do Mercado Pago, que ajuda a aprovar cartões).
- **Sem endereço:** o serviço da CMK é todo online, então a página não pede CEP nem endereço. Por isso o **boleto** não
  está nesta página (o boleto registrado do Mercado Pago exige endereço): quem quiser boleto usa o link "Prefere pagar
  pelo site do Mercado Pago?".

- **Segurança:** os dados do cartão são digitados em campos do próprio Mercado Pago e viram um *token*: nem a página da
  CMK nem o servidor veem o número do cartão. O servidor (`/api/checkout`, ação `pagar_plataforma`) cria o pagamento em
  `POST /v1/payments` com o **valor do banco** (o do navegador só é conferido; diferente = recusado) e chave de
  idempotência (clique duplo não cobra duas vezes). A confirmação passa pelo mesmo `aplicar_pagamento_mp` de sempre
  (aprovação da CMK, valor, duplicidade).
- **Pix:** a página mostra o QR Code e o copia e cola, vale 1 hora e confirma sozinha (consulta o Mercado Pago a cada
  poucos segundos). Reabriu a página? O mesmo Pix aparece de novo. Mudou o valor (cupom) ou escolheu outra forma? O Pix
  anterior é **cancelado** no Mercado Pago, para não ficar um QR Code antigo pagável.
- **Cartão recusado:** a página explica o motivo (limite, dados errados, banco pediu autorização...) e deixa tentar de novo.
- **Plano B:** o link "Prefere pagar pelo site do Mercado Pago?" continua na página (Checkout Pro), e vira o botão
  principal quando a Public Key não está configurada. Se o MercadoPago.js não carregar (ex.: bloqueador de anúncios),
  só o cartão fica indisponível: o Pix não depende dele.
- O `vercel.json` libera no CSP os domínios do Mercado Pago (`sdk.mercadopago.com`, `*.mercadopago.com`,
  `*.mercadolibre.com`, `*.mlstatic.com`). Só `/pagar.html` tem uma CSP própria com `'unsafe-inline'` em
  `script-src` e `*.mercadolivre.com` em `img-src`: o script antifraude do Mercado Pago é injetado inline e muda a
  cada visita (não dá para usar hash). O resto da plataforma segue com a CSP estrita. Se o formulário não aparecer em produção, abra o console do navegador e veja
  se algum domínio foi bloqueado pelo CSP.

**Teste:** com as credenciais de teste (Access Token + Public Key da conta vendedora de teste), pague uma cobrança com o
cartão de teste (nome `APRO` aprova, `OTHE` recusa) e gere um Pix (fica pendente no teste, mas o QR Code aparece).

### Reembolso (sql/42)

**Cliente (Pagamentos):** em toda cobrança paga aparece **Pedir reembolso**. O cliente escolhe o motivo (desisti, o
serviço não atendeu, atraso, cobrança duplicada, valor errado ou outro, que exige explicação) e vê, antes de enviar,
o que acontece depois:

1. envia o pedido e recebe um **protocolo** (REE-2026-0001);
2. a CMK responde em até **5 dias úteis** (a data aparece na tela, no sino e no e-mail);
3. se estiver tudo certo, o **Mercado Pago estorna** na mesma forma de pagamento: Pix normalmente no mesmo dia; cartão
   de crédito em até 2 faturas; débito em até 10 dias úteis; boleto/saldo na conta do Mercado Pago em até 2 dias úteis.

A situação aparece na linha da cobrança ("Reembolso solicitado · resposta até 25/12", "Estornado"...), com "ver pedido"
e "cancelar pedido" enquanto a análise não terminou. Um pedido em aberto por cobrança; até **180 dias** depois do
pagamento (limite do Mercado Pago para estorno).

**Equipe (admin → Pagamentos → Pedidos de reembolso):** lista os pedidos em aberto, com o prazo (vencido em vermelho),
cliente, motivo e o nº do Mercado Pago. Ações: **Iniciar análise**, **Aprovar e estornar** (estorno **total** pela API
do Mercado Pago, `POST /v1/payments/{id}/refunds`; a cobrança vira "Reembolsada") e **Recusar** (exige uma explicação,
que o cliente recebe). O contador do menu Pagamentos soma os pedidos esperando decisão. Pedido novo também chega por
e-mail para contato@cmkcogit.com.br (Resend), e o cliente recebe e-mail com a decisão. Estorno parcial: faça no painel
do Mercado Pago. Estorno feito direto no painel do Mercado Pago também fecha o pedido (gatilho no banco).

**Ajustar prazos, motivos e textos:** `POLITICA` em `lib/reembolsos.js` (a tela do cliente lê de lá). Os prazos de
devolução por forma de pagamento são do Mercado Pago e dos bancos; confira na central de ajuda do Mercado Pago antes de
divulgar e ajuste o texto se mudarem.

**Rota:** `/api/reembolso` (o `vercel.json` reescreve para `/api/verificar-pagamento?rota=reembolso`, por causa do
limite de 12 funções do plano Hobby da Vercel).
