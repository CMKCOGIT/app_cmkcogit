// =====================================================================
// admin-pagamentos.js — aba "Pagamentos" do admin: todas as cobranças
// (solicitações, funcionalidades e renovações), filtros, busca, "verificar no
// Mercado Pago", os pagamentos que precisam de revisão (sql/33) com
// "marcar como resolvido" (sql/34), os pedidos de reembolso (sql/42: analisar, aprovar e
// estornar, recusar), os cupons de desconto (sql/36 e 38) e os últimos avisos do Mercado Pago.
// =====================================================================
(async function () {
  const perfil = await protegerPagina();
  if (!perfil) return;

  const params = new URLSearchParams(window.location.search);
  const busca = document.getElementById('busca');
  const tabela = document.getElementById('tabela-pagamentos');
  const contagem = document.getElementById('contagem');
  busca.value = params.get('busca') || '';
  let status = ['pendente', 'pago', 'cancelado', 'reembolsado'].includes(params.get('filtro')) ? params.get('filtro') : 'todas';
  let periodo = 0;
  let pagamentos = [];
  let eventos = [];
  let problemas = []; // eventos: pagamentos que precisam de revisão (sql/33 e sql/34)

  ligarPilulas('filtro-status', 'status', (v) => { status = v; render(); }, status);
  ligarPilulas('filtro-periodo', 'periodo', (v) => { periodo = Number(v); render(); }, '0');
  busca.addEventListener('input', render);
  document.getElementById('barra-pagamentos').addEventListener('submit', (e) => e.preventDefault());
  document.getElementById('btn-recarregar').addEventListener('click', carregar);
  await carregar();
  if (params.get('ver') === 'problemas') document.getElementById('secao-problemas').scrollIntoView({ block: 'start' });
  if (params.get('ver') === 'reembolsos') document.getElementById('secao-reembolsos').scrollIntoView({ block: 'start' });

  async function carregar() {
    mostrarErro('');
    const [pg, ev, pr] = await Promise.all([
      db.from('pagamentos')
        .select('*, cliente:profiles!pagamentos_cliente_id_fkey(id, nome, email, telefone), solicitacao:solicitacoes!pagamentos_solicitacao_id_fkey(id, codigo, status), projeto:projetos!pagamentos_projeto_id_fkey(id, codigo, nome)')
        .order('created_at', { ascending: false }).limit(1000),
      db.from('pagamento_eventos').select('*').order('created_at', { ascending: false }).limit(300),
      // à parte: muitos avisos de um cliente não escondem o problema de outro
      db.from('pagamento_eventos').select('*').in('resultado', PROBLEMAS_PAGAMENTO).is('revisado_em', null).order('created_at', { ascending: false }).limit(300)
    ]);
    if (pg.error || ev.error || pr.error) {
      mostrarErro('Não foi possível carregar: ' + (pg.error || ev.error || pr.error).message);
      tabela.innerHTML = '';
      return;
    }
    pagamentos = (pg.data || []).map((p) => ({
      ...p,
      texto: normalizar([p.descricao, p.cliente && p.cliente.nome, p.cliente && p.cliente.email, p.solicitacao && p.solicitacao.codigo, p.projeto && p.projeto.codigo, p.mp_payment_id, p.cupom_codigo].join(' '))
    }));
    eventos = ev.data || [];
    problemas = pr.data || [];
    renderResumo();
    await carregarReembolsos();
    renderProblemas();
    render();
    renderEventos();
    carregarCupons();
  }

  // ---------------- resumo ----------------
  function renderResumo() {
    const mes = new Date(); mes.setDate(1); mes.setHours(0, 0, 0, 0);
    const soma = (lista) => lista.reduce((t, p) => t + Number(p.valor || 0), 0);
    const pagosMes = pagamentos.filter((p) => p.status === 'pago' && new Date(p.pago_em || p.created_at) >= mes);
    const abertos = pagamentos.filter((p) => p.status === 'pendente');
    const vencidos = abertos.filter(vencida);
    const abertosRevisao = problemasAbertos();
    document.getElementById('resumo-pagamentos').innerHTML = [
      { rotulo: 'Recebido no mês', valor: soma(pagosMes), formato: 'brl', icone: 'pagamentos', destaque: true, nota: pagosMes.length + (pagosMes.length === 1 ? ' pagamento' : ' pagamentos') },
      { rotulo: 'Em aberto', valor: soma(abertos), formato: 'brl', icone: 'recibo', nota: abertos.length ? abertos.length + ' cobrança(s), ' + vencidos.length + ' vencida(s)' : 'nada em aberto', alerta: vencidos.length ? 'atencao' : null },
      { rotulo: 'Precisam de revisão', valor: abertosRevisao.length, icone: 'alerta', nota: abertosRevisao.length ? 'veja a lista abaixo' : 'nenhum problema', alerta: abertosRevisao.length ? 'perigo' : null },
      { rotulo: 'Estornado (total)', valor: soma(pagamentos.filter((p) => p.status === 'reembolsado')), formato: 'brl', icone: 'cancelado' }
    ].map(kpiHtml).join('');
    animarNumeros(document.getElementById('resumo-pagamentos'));
  }

  // ---------------- pedidos de reembolso (sql/42) ----------------
  async function carregarReembolsos() {
    const secao = document.getElementById('secao-reembolsos');
    const { data, error } = await db.from('reembolsos')
      .select('*, cliente:profiles!reembolsos_cliente_id_fkey(nome, email, telefone), pagamento:pagamentos!reembolsos_pagamento_id_fkey(descricao, mp_payment_id, metodo, pago_em)')
      .in('status', ['solicitado', 'em_analise', 'aprovado'])
      .order('responder_ate', { ascending: true }).limit(100);
    if (error) { secao.hidden = true; return; } // sql/42 ainda não rodou
    const lista = data || [];
    secao.hidden = !lista.length;
    if (!lista.length) return;
    const hoje = new Date().toISOString().slice(0, 10);
    const motivos = { desistencia: 'Desistiu da compra', nao_atendeu: 'O serviço não atendeu o combinado', atraso: 'Atraso na entrega', cobranca_duplicada: 'Cobrança duplicada', valor_errado: 'Valor errado', outro: 'Outro motivo' };
    const ul = document.getElementById('lista-reembolsos');
    ul.innerHTML = lista.map((r) => {
      const c = r.cliente || {};
      const pg = r.pagamento || {};
      const atrasado = ['solicitado', 'em_analise'].includes(r.status) && r.responder_ate < hoje;
      const situacao = r.status === 'aprovado' ? '<span data-etiqueta="ok">Aprovado · estorno em processamento no Mercado Pago</span>'
        : r.status === 'em_analise' ? '<span data-etiqueta="atencao">Em análise</span>' : '<span data-etiqueta="atencao">Novo</span>';
      return `<li${atrasado ? ' data-atrasado' : ''}>
        <span class="reembolso-topo"><strong>${esc(r.codigo)} · ${brl(r.valor)} · ${esc(c.nome || c.email || 'Cliente')}</strong>
          <span>${situacao} ${atrasado ? '<span data-etiqueta="perigo">Prazo vencido</span>' : ''}</span></span>
        <small>${esc(pg.descricao || '-')} · ${pg.metodo ? esc(rotulo('metodo', pg.metodo)) + ' · ' : ''}Mercado Pago nº ${esc(pg.mp_payment_id || '-')}${pg.pago_em ? ' · pago em ' + fmtData(pg.pago_em) : ''}</small>
        <small>Pedido em ${fmtDataHora(r.created_at)} · <strong>responder até ${fmtData(r.responder_ate + 'T12:00:00')}</strong> · ${esc(c.email || '')}${c.telefone ? ' · ' + esc(c.telefone) : ''}</small>
        <p class="reembolso-detalhes"><strong>${esc(motivos[r.motivo] || r.motivo)}</strong>${r.detalhes ? ': ' + esc(r.detalhes) : ''}</p>
        ${r.status === 'aprovado' ? '' : `<span class="acoes">
          ${r.status === 'solicitado' ? `<button type="button" data-reembolso-acao="analisar" data-id="${esc(r.id)}" data-secundario>${icone('relogio')} Iniciar análise</button>` : ''}
          <button type="button" data-reembolso-acao="aprovar" data-id="${esc(r.id)}" data-primario>${icone('aprovar')} Aprovar e estornar</button>
          <button type="button" data-reembolso-acao="recusar" data-id="${esc(r.id)}" data-cancelar>${icone('cancelado')} Recusar</button>
        </span>`}
      </li>`;
    }).join('');
    ul.querySelectorAll('[data-reembolso-acao]').forEach((b) => b.addEventListener('click', () => decidirReembolso(b, lista.find((r) => r.id === b.dataset.id))));
  }

  async function decidirReembolso(btn, r) {
    const acao = btn.dataset.reembolsoAcao;
    const corpo = { acao, reembolso_id: r.id };
    if (acao === 'aprovar') {
      const ok = await confirmarModal({
        titulo: 'Aprovar e estornar ' + brl(r.valor) + '?',
        texto: `O Mercado Pago devolve ${brl(r.valor)} para ${(r.cliente && r.cliente.nome) || 'o cliente'} na mesma forma de pagamento (${r.pagamento && r.pagamento.metodo ? rotulo('metodo', r.pagamento.metodo) : 'Mercado Pago'}). A cobrança fica como reembolsada. Isso não pode ser desfeito.`,
        confirmar: 'Aprovar e estornar', icone: 'aprovar'
      });
      if (!ok) return;
      const msg = window.prompt('Mensagem para o cliente (opcional):', '');
      if (msg === null) return;
      corpo.resposta = msg;
    }
    if (acao === 'recusar') {
      const msg = window.prompt('Por que o reembolso não foi aprovado? O cliente recebe esta explicação.', '');
      if (msg === null) return;
      if (msg.trim().length < 10) { mostrarErro('Escreva uma explicação para o cliente (pelo menos 10 caracteres).'); return; }
      corpo.resposta = msg;
    }
    ocupado(btn, true, acao === 'aprovar' ? 'Estornando...' : 'Salvando...');
    try {
      const r2 = await api('reembolso', corpo);
      toast(acao === 'aprovar'
        ? (r2.pedido.status === 'estornado' ? 'Estorno feito no Mercado Pago. O cliente foi avisado.' : 'Aprovado. O Mercado Pago está processando o estorno.')
        : acao === 'recusar' ? 'Pedido recusado. O cliente foi avisado.' : 'Pedido em análise. O cliente foi avisado.');
      await carregar();
      contarProblemasPagamento();
    } catch (e) {
      ocupado(btn, false);
      mostrarErro(e.message);
    }
  }

  // ---------------- problemas (revisão) ----------------
  function problemasAbertos() {
    // um item por pagamento do Mercado Pago + resultado (avisos repetidos contam uma vez)
    const vistos = new Set();
    return problemas.filter((e) => {
      const chave = (e.mp_payment_id || e.id) + ':' + e.resultado;
      if (vistos.has(chave)) return false;
      vistos.add(chave);
      return true;
    });
  }

  function renderProblemas() {
    const lista = problemasAbertos();
    const secao = document.getElementById('secao-problemas');
    secao.hidden = !lista.length;
    if (!lista.length) return;
    const porId = Object.fromEntries(pagamentos.map((p) => [p.id, p]));
    const ul = document.getElementById('lista-problemas');
    ul.innerHTML = lista.map((e) => {
      const p = porId[e.pagamento_id] || {};
      const c = p.cliente || {};
      return `<li data-tom="perigo">
        <span><strong>${esc(ROTULO_RESULTADO_MP[e.resultado] || e.resultado)} · ${e.valor_mp != null ? brl(e.valor_mp) : '-'}</strong>
          <small>${esc(p.descricao || 'Cobrança removida')}${c.nome ? ' · ' + esc(c.nome) : ''} · Mercado Pago nº ${esc(e.mp_payment_id || '-')} · ${fmtDataHora(e.created_at)}</small>
          <small>${esc(orientacao(e.resultado))}</small></span>
        <span class="acoes">${linkDestino(p)}
          <button type="button" data-resolver="${esc(e.id)}">${icone('aprovar')} Marcar como resolvido</button></span>
      </li>`;
    }).join('');
    ul.querySelectorAll('[data-resolver]').forEach((b) => b.addEventListener('click', () => resolver(b)));
  }

  function orientacao(resultado) {
    switch (resultado) {
      case 'valor_divergente': return 'O valor pago não é o da cobrança. Estorne no Mercado Pago ou ajuste com o cliente.';
      case 'pago_em_duplicidade': return 'A cobrança já estava paga. Estorne o pagamento repetido no Mercado Pago.';
      case 'solicitacao_nao_liberada': return 'Pagaram antes da aprovação da CMK. Analise e aprove a solicitação ou estorne.';
      default: return 'A cobrança não estava mais em aberto. Estorne no Mercado Pago ou gere uma nova cobrança com o cliente.';
    }
  }

  async function resolver(btn) {
    const nota = window.prompt('O que foi feito? (ex.: estornado no Mercado Pago em 24/11)', '');
    if (nota === null) return;
    ocupado(btn, true, 'Salvando...');
    const { error } = await db.rpc('admin_resolver_problema_pagamento', { p_evento_id: Number(btn.dataset.resolver), p_nota: nota });
    if (error) {
      ocupado(btn, false);
      mostrarErro(/admin_resolver_problema_pagamento/.test(error.message) ? 'Falta atualizar o banco: rode o sql/34_admin_revisao_pagamentos.sql.' : 'Não foi possível salvar: ' + error.message);
      return;
    }
    toast('Marcado como resolvido.');
    await carregar();
  }

  // ---------------- tabela de cobranças ----------------
  function render() {
    const q = normalizar(busca.value.trim());
    const limite = periodo ? Date.now() - periodo * 86400000 : 0;
    const visiveis = pagamentos.filter((p) => (status === 'todas' || p.status === status)
      && (!q || p.texto.includes(q))
      && (!limite || new Date(p.pago_em || p.created_at).getTime() >= limite));
    contagem.textContent = pagamentos.length ? `${visiveis.length} de ${pagamentos.length} cobranças` : '';
    if (!visiveis.length) {
      tabela.innerHTML = `<tr><td colspan="6"><p class="widget-vazio">${pagamentos.length ? 'Nenhuma cobrança com esse filtro.' : 'Nenhuma cobrança ainda.'}</p></td></tr>`;
      return;
    }
    tabela.innerHTML = visiveis.map((p) => {
      const c = p.cliente || {};
      const data = p.status === 'pago' ? 'Pago em ' + fmtData(p.pago_em) : p.status === 'pendente' && p.vencimento ? 'Vence em ' + fmtData(p.vencimento) : fmtData(p.created_at);
      const extra = [
        p.status === 'pendente' && vencida(p) ? '<span data-etiqueta="atencao">Vencida</span>' : '',
        p.status === 'pendente' && p.solicitacao && p.solicitacao.status !== 'aguardando_pagamento' ? '<span data-etiqueta="neutro">Aguardando aprovação</span>' : '',
        p.status === 'pendente' && !p.link_pagamento ? '<small>Cliente ainda não abriu o pagamento</small>' : '',
        p.status === 'pendente' && p.mp_ultimo_status ? `<small>Última tentativa: ${esc(rotulo('mp', p.mp_ultimo_status))}</small>` : '',
        p.metodo ? `<small>${esc(rotulo('metodo', p.metodo))}</small>` : ''
      ].join('');
      return `<tr>
        <td data-rotulo="Cobrança" class="celula-cobranca"><span class="codigo">${esc(origem(p))}</span><strong>${esc(semCodigo(p))}</strong></td>
        <td data-rotulo="Cliente" class="celula-cliente">${esc(c.nome || '-')}<small>${esc(c.email || '')}</small></td>
        <td data-rotulo="Valor" class="num">${brl(p.valor)}${linhaCupom(p)}</td>
        <td data-rotulo="Status">${etiquetaStatus('pagamento', p.status)}${extra}</td>
        <td data-rotulo="Data">${data}</td>
        <td data-rotulo="Ações" class="acoes">${linkDestino(p)}${p.status === 'pendente' || p.status === 'pago'
          ? `<button type="button" class="botao-icone" data-verificar="${esc(p.id)}" aria-label="Consultar no Mercado Pago" title="Consultar no Mercado Pago">${icone('recarregar')}</button>` : ''}</td>
      </tr>`;
    }).join('');
    tabela.querySelectorAll('[data-verificar]').forEach((b) => b.addEventListener('click', () => verificar(b)));
  }

  function vencida(p) {
    return p.status === 'pendente' && p.vencimento && p.vencimento < new Date().toISOString().slice(0, 10);
  }

  // a descrição já começa com o código da solicitação ("PLN-2026-0005 — Landing Page"): não repete
  function semCodigo(p) {
    const cod = p.solicitacao && p.solicitacao.codigo;
    const d = String(p.descricao || '');
    return cod && d.startsWith(cod) ? d.slice(cod.length).replace(/^\s*[—-]\s*/, '') || d : d;
  }

  function origem(p) {
    if (p.solicitacao) return p.solicitacao.codigo;
    if (p.projeto_funcionalidade_id) return 'Funcionalidade' + (p.projeto && p.projeto.codigo ? ' · ' + p.projeto.codigo : '');
    if (p.assinatura_id) return 'Renovação' + (p.projeto && p.projeto.codigo ? ' · ' + p.projeto.codigo : '');
    return (p.projeto && p.projeto.codigo) || 'Cobrança';
  }

  function linkDestino(p) {
    if (p.solicitacao) return `<a class="botao-link" data-secundario href="admin-solicitacao.html?id=${encodeURIComponent(p.solicitacao.id)}">Solicitação</a>`;
    const projeto = p.projeto ? p.projeto.id : p.projeto_id;
    if (projeto) return `<a class="botao-link" data-secundario href="projeto.html?id=${encodeURIComponent(projeto)}">Projeto</a>`;
    return '';
  }

  async function verificar(btn) {
    ocupado(btn, true, '');
    try {
      const r = await api('verificar-pagamento', { pagamento_id: btn.dataset.verificar });
      toast(r.resultado === 'nenhum_pagamento_encontrado'
        ? 'Nenhum pagamento no Mercado Pago para esta cobrança.'
        : 'Mercado Pago: ' + rotulo('mp', r.mp_status) + ' · ' + (ROTULO_RESULTADO_MP[r.resultado] || r.resultado));
      await carregar();
    } catch (e) {
      ocupado(btn, false);
      mostrarErro(e.message);
    }
  }

  // ---------------- cupons de desconto (sql/36 e sql/38) ----------------
  // O admin lê e altera a tabela direto (RLS: só admin). Quem valida o cupom do cliente é o servidor.
  // Faixa de valor: abaixo de valor_faixa vale "percentual"; a partir dele, "percentual_faixa".
  const tabelaCupons = document.getElementById('tabela-cupons');
  const formCupom = document.getElementById('form-cupom');
  const campoCodigo = document.getElementById('cupom-codigo');
  const campoPct = document.getElementById('cupom-percentual');
  const campoFaixa = document.getElementById('cupom-valor-faixa');
  const campoPctFaixa = document.getElementById('cupom-percentual-faixa');
  const campoDescricao = document.getElementById('cupom-descricao');
  const btnSalvarCupom = document.getElementById('btn-salvar-cupom');
  const btnCancelarEdicao = document.getElementById('btn-cancelar-edicao');
  let cupons = [];
  const TEXTO_CODIGO_INVALIDO = 'Código do cupom: de 3 a 40 caracteres, só letras, números, - e _ (sem espaços nem acentos).';
  const dicaCodigo = document.getElementById('cupom-codigo-dica');
  let editando = null; // cupom em edição (o formulário de cadastro vira edição)
  let codigoLiberado = false; // o admin confirmou no modal que quer mudar o nome
  let perguntandoNome = false;
  formCupom.addEventListener('submit', salvarCupom);
  btnCancelarEdicao.addEventListener('click', () => sairDaEdicao());
  // Na edição, o nome só fica editável depois de confirmar no modal (clique ou foco no campo)
  campoCodigo.addEventListener('focus', pedirTrocaDeNome);
  campoCodigo.addEventListener('click', pedirTrocaDeNome);

  async function carregarCupons() {
    const { data, error } = await db.from('cupons').select('*').order('created_at', { ascending: true });
    if (error) {
      tabelaCupons.innerHTML = `<tr><td colspan="5"><p class="widget-vazio">${/cupons/.test(error.message)
        ? 'Falta atualizar o banco: rode o sql/36_cupons.sql.' : 'Não foi possível carregar os cupons: ' + esc(error.message)}</p></td></tr>`;
      return;
    }
    cupons = data || [];
    renderCupons();
  }

  const pct = (n) => Number(n).toLocaleString('pt-BR') + '%';
  function textoDesconto(c) {
    if (c.valor_faixa == null || c.percentual_faixa == null) return `${pct(c.percentual)}<small>em qualquer valor</small>`;
    return `${pct(c.percentual)}<small>abaixo de ${brl(c.valor_faixa)}</small>${pct(c.percentual_faixa)}<small>a partir de ${brl(c.valor_faixa)}</small>`;
  }

  function renderCupons() {
    if (!cupons.length) {
      tabelaCupons.innerHTML = '<tr><td colspan="5"><p class="widget-vazio">Nenhum cupom cadastrado.</p></td></tr>';
      return;
    }
    // usos: cobranças pagas com o cupom (pelo id: renomear não zera a contagem)
    const usos = {};
    pagamentos.filter((p) => p.status === 'pago' && p.cupom_id).forEach((p) => {
      const u = usos[p.cupom_id] || (usos[p.cupom_id] = { n: 0, desconto: 0 });
      u.n += 1;
      u.desconto += Number(p.desconto_valor || 0);
    });
    tabelaCupons.innerHTML = cupons.map((c) => {
      const u = usos[c.id];
      return `<tr>
        <td data-rotulo="Cupom"><button type="button" class="codigo-cupom" data-cupom-acao="renomear" data-cupom="${esc(c.id)}" title="Alterar o nome do cupom" aria-label="Alterar o nome do cupom ${esc(c.codigo)}">${esc(c.codigo)} ${icone('editar')}</button>${c.descricao ? `<small>${esc(c.descricao)}</small>` : ''}<small>Cadastrado em ${fmtData(c.created_at)}</small></td>
        <td data-rotulo="Desconto" class="num">${textoDesconto(c)}</td>
        <td data-rotulo="Status"><span data-etiqueta="${c.ativo ? 'ok' : 'neutro'}">${c.ativo ? 'Ativo' : 'Inativo'}</span></td>
        <td data-rotulo="Usos pagos" class="num">${u ? u.n + '<small>− ' + brl(u.desconto) + ' em descontos</small>' : '0'}</td>
        <td data-rotulo="Ações" class="acoes">
          <button type="button" data-cupom-acao="editar" data-cupom="${esc(c.id)}">${icone('editar')} Editar cupom</button>
          <button type="button" data-cupom-acao="${c.ativo ? 'desativar' : 'ativar'}" data-cupom="${esc(c.id)}">${c.ativo ? 'Desativar' : 'Ativar'}</button>
          <button type="button" class="botao-icone" data-cancelar data-cupom-acao="excluir" data-cupom="${esc(c.id)}" aria-label="Excluir o cupom ${esc(c.codigo)}" title="Excluir">${icone('remover')}</button>
        </td>
      </tr>`;
    }).join('');
    tabelaCupons.querySelectorAll('[data-cupom-acao]').forEach((b) => b.addEventListener('click', () => acaoCupom(b)));
  }

  function lerNumero(valor) {
    const t = String(valor ?? '').trim().replace(',', '.');
    return t === '' ? null : Number(t);
  }
  const pctValido = (n) => n != null && n > 0 && n < 100;

  // Lê e confere o formulário. Devolve os campos para salvar ou null (com a mensagem de erro na tela).
  function lerFormulario() {
    const pctBase = lerNumero(campoPct.value);
    const faixa = lerNumero(campoFaixa.value);
    const pctFaixa = lerNumero(campoPctFaixa.value);
    if (!pctValido(pctBase)) { mostrarErro('Desconto: informe uma porcentagem maior que 0 e menor que 100.'); return null; }
    if ((faixa == null) !== (pctFaixa == null)) { mostrarErro('Faixa de valor: preencha "A partir de (R$)" e "Desconto a partir desse valor (%)" juntos, ou deixe os dois vazios.'); return null; }
    if (faixa != null && !(faixa > 0)) { mostrarErro('"A partir de (R$)": informe um valor maior que zero.'); return null; }
    if (pctFaixa != null && !pctValido(pctFaixa)) { mostrarErro('Desconto a partir do valor: informe uma porcentagem maior que 0 e menor que 100.'); return null; }
    const r2 = (n) => Math.round(n * 100) / 100;
    return {
      percentual: r2(pctBase),
      valor_faixa: faixa == null ? null : r2(faixa),
      percentual_faixa: pctFaixa == null ? null : r2(pctFaixa),
      descricao: campoDescricao.value.trim() || null
    };
  }

  async function salvarCupom(e) {
    e.preventDefault();
    mostrarErro('');
    const campos = lerFormulario();
    if (!campos) return;
    if (editando) {
      const antigo = editando.codigo;
      const novoCodigo = codigoLiberado ? normalizarCodigoCupom(campoCodigo.value) : antigo;
      if (novoCodigo !== antigo) {
        if (!codigoValido(novoCodigo)) { mostrarErro(TEXTO_CODIGO_INVALIDO); campoCodigo.focus(); return; }
        if (cupons.some((c) => c.codigo === novoCodigo && c.id !== editando.id)) { mostrarErro('Já existe um cupom com o código ' + novoCodigo + '.'); campoCodigo.focus(); return; }
        campos.codigo = novoCodigo;
      }
      ocupado(btnSalvarCupom, true, 'Salvando...');
      const { error } = await db.from('cupons').update(campos).eq('id', editando.id);
      ocupado(btnSalvarCupom, false);
      if (error) {
        mostrarErro(error.code === '23505' ? 'Já existe um cupom com o código ' + novoCodigo + '.'
          : /cupons_codigo_check/.test(error.message) ? TEXTO_CODIGO_INVALIDO
          : /valor_faixa|percentual_faixa/.test(error.message) ? 'Falta atualizar o banco: rode o sql/38_cupons_faixa_valor.sql.'
          : 'Não foi possível salvar: ' + error.message);
        return;
      }
      toast(novoCodigo !== antigo
        ? `Cupom renomeado: ${antigo} → ${novoCodigo}. A partir de agora só ${novoCodigo} vale; ${antigo} não é mais aceito.`
        : 'Cupom ' + antigo + ' atualizado. Vale para as próximas aplicações e para as cobranças em aberto.');
      sairDaEdicao();
      carregarCupons();
      return;
    }
    const codigo = normalizarCodigoCupom(campoCodigo.value);
    if (!codigoValido(codigo)) { mostrarErro(TEXTO_CODIGO_INVALIDO); return; }
    if (cupons.some((c) => c.codigo === codigo)) { mostrarErro('Já existe um cupom com o código ' + codigo + '.'); return; }
    ocupado(btnSalvarCupom, true, 'Salvando...');
    const { error } = await db.from('cupons').insert({ codigo, ...campos, ativo: true, criado_por: perfil.id });
    ocupado(btnSalvarCupom, false);
    if (error) {
      mostrarErro(error.code === '23505' ? 'Já existe um cupom com o código ' + codigo + '.'
        : /valor_faixa|percentual_faixa/.test(error.message) ? 'Falta atualizar o banco: rode o sql/38_cupons_faixa_valor.sql.'
        : 'Não foi possível cadastrar: ' + error.message);
      return;
    }
    toast('Cupom ' + codigo + ' cadastrado e ativo.');
    sairDaEdicao();
    carregarCupons();
  }

  function entrarNaEdicao(c, focar = true) {
    editando = c;
    codigoLiberado = false;
    campoCodigo.value = c.codigo;
    campoCodigo.readOnly = true; // para mudar o nome, clica no campo e confirma no modal
    dicaCodigo.hidden = false;
    campoPct.value = Number(c.percentual);
    campoFaixa.value = c.valor_faixa == null ? '' : Number(c.valor_faixa);
    campoPctFaixa.value = c.percentual_faixa == null ? '' : Number(c.percentual_faixa);
    campoDescricao.value = c.descricao || '';
    formCupom.dataset.editando = '';
    btnSalvarCupom.textContent = 'Salvar ' + c.codigo;
    btnCancelarEdicao.hidden = false;
    formCupom.scrollIntoView({ block: 'center', behavior: MOVIMENTO_REDUZIDO ? 'auto' : 'smooth' });
    if (focar) campoPct.focus({ preventScroll: true });
  }

  // Clique no nome do cupom (no formulário de edição ou na lista): confirma antes de liberar a troca
  async function pedirTrocaDeNome() {
    if (!editando || codigoLiberado || perguntandoNome) return;
    perguntandoNome = true;
    const c = editando;
    const ok = await confirmarModal({
      titulo: 'Alterar o nome do cupom ' + c.codigo + '?',
      texto: `Depois de salvar, só o novo nome vale: quem digitar ${c.codigo} vai ver "cupom inválido". `
        + 'O desconto e a faixa continuam os mesmos. Cobranças em aberto com este cupom passam a mostrar o novo nome; '
        + 'cobranças já pagas continuam com o nome usado na época. Avise os parceiros que divulgam o cupom.',
      confirmar: 'Alterar o nome', cancelar: 'Manter ' + c.codigo, icone: 'editar'
    });
    perguntandoNome = false;
    if (editando !== c) return;
    if (!ok) { campoPct.focus({ preventScroll: true }); return; }
    codigoLiberado = true;
    campoCodigo.readOnly = false;
    dicaCodigo.hidden = true;
    campoCodigo.focus({ preventScroll: true });
    campoCodigo.select();
  }

  function sairDaEdicao() {
    editando = null;
    codigoLiberado = false;
    formCupom.reset();
    campoCodigo.readOnly = false;
    dicaCodigo.hidden = true;
    delete formCupom.dataset.editando;
    btnSalvarCupom.innerHTML = `${icone('adicionar')} Cadastrar cupom`;
    btnCancelarEdicao.hidden = true;
  }

  async function acaoCupom(btn) {
    const c = cupons.find((x) => x.id === btn.dataset.cupom);
    if (!c) return;
    const acao = btn.dataset.cupomAcao;
    mostrarErro('');
    if (acao === 'editar') { entrarNaEdicao(c); return; }
    if (acao === 'renomear') {
      if (!editando || editando.id !== c.id) entrarNaEdicao(c, false);
      await pedirTrocaDeNome();
      return;
    }
    let campos = null;
    if (acao === 'ativar' || acao === 'desativar') {
      if (acao === 'desativar' && !(await confirmarModal({
        titulo: 'Desativar o cupom ' + c.codigo + '?',
        texto: 'Ninguém mais consegue aplicar este cupom em novas compras, e ele sai das cobranças em aberto que ainda não foram pagas. Cobranças já pagas não mudam. Você pode ativar de novo quando quiser.',
        confirmar: 'Desativar', cancelar: 'Manter ativo'
      }))) return;
      campos = { ativo: acao === 'ativar' };
    } else if (acao === 'excluir') {
      if (!(await confirmarModal({
        titulo: 'Excluir o cupom ' + c.codigo + '?',
        texto: 'O cupom deixa de existir e não pode mais ser usado. Cobranças já pagas continuam com o código e o desconto registrados. Se for só uma pausa, prefira desativar.',
        confirmar: 'Excluir', cancelar: 'Cancelar', icone: 'remover'
      }))) return;
    }
    ocupado(btn, true, '');
    const { error } = acao === 'excluir'
      ? await db.from('cupons').delete().eq('id', c.id)
      : await db.from('cupons').update(campos).eq('id', c.id);
    if (error) { ocupado(btn, false); mostrarErro('Não foi possível salvar: ' + error.message); return; }
    if (editando && editando.id === c.id && acao === 'excluir') sairDaEdicao();
    toast(acao === 'excluir' ? 'Cupom ' + c.codigo + ' excluído.' : 'Cupom ' + c.codigo + (campos.ativo ? ' ativado.' : ' desativado.'));
    carregarCupons();
  }

  function normalizarCodigoCupom(v) { return String(v || '').replace(/\s+/g, '').toUpperCase(); }
  function codigoValido(codigo) { return /^[A-Z0-9_-]{3,40}$/.test(codigo); }

  // ---------------- avisos do Mercado Pago ----------------
  function renderEventos() {
    const corpo = document.getElementById('tabela-eventos');
    const ultimos = eventos.slice(0, 40);
    corpo.innerHTML = ultimos.length ? ultimos.map((e) => `<tr>
        <td data-rotulo="Quando">${fmtDataHora(e.created_at)}</td>
        <td data-rotulo="Origem">${esc(ROTULO_ORIGEM_MP[e.origem] || e.origem)}</td>
        <td data-rotulo="Mercado Pago">${esc(rotulo('mp', e.status_mp))}${e.mp_payment_id ? ` <small>nº ${esc(e.mp_payment_id)}</small>` : ''}</td>
        <td data-rotulo="Valor" class="num">${e.valor_mp != null ? brl(e.valor_mp) : '-'}</td>
        <td data-rotulo="Resultado">${PROBLEMAS_PAGAMENTO.includes(e.resultado)
          ? `<span data-etiqueta="${e.revisado_em ? 'neutro' : 'perigo'}">${esc(ROTULO_RESULTADO_MP[e.resultado] || e.resultado)}${e.revisado_em ? ' (resolvido)' : ''}</span>`
          : esc(ROTULO_RESULTADO_MP[e.resultado] || e.resultado || '-')}</td>
      </tr>`).join('') : '<tr><td colspan="5">Nenhum aviso ainda.</td></tr>';
  }

  function ligarPilulas(id, campo, aoMudar, inicial) {
    const grupo = document.getElementById(id);
    const botoes = [...grupo.querySelectorAll('[data-' + campo + ']')];
    const marcar = (v) => botoes.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[campo] === v)));
    marcar(String(inicial));
    botoes.forEach((b) => b.addEventListener('click', () => { marcar(b.dataset[campo]); aoMudar(b.dataset[campo]); }));
  }
})();

function normalizar(t) {
  return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
