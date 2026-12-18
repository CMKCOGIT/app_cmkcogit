// =====================================================================
// pagamentos.js — cobranças do cliente
// "Pagar" abre a página de pagamento da CMK (pagar.html) ou o Mercado Pago. Na volta
// (ou pelo botão "Já paguei"), o servidor consulta o pagamento direto no Mercado Pago e confirma.
// Cobrança paga: "Pedir reembolso" (js/reembolso.js) e a situação do pedido na linha.
// =====================================================================
(async function () {
  const perfil = await protegerPagina();
  if (!perfil) return;

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const tabela = document.getElementById('tabela-pagamentos');
  const resumo = document.getElementById('resumo-pagamentos');
  let lista = [];
  let reembolsos = []; // pedidos de reembolso do cliente (sql/42); sem o banco atualizado, fica vazio

  document.getElementById('como-reembolso').addEventListener('click', () => Reembolso.mostrarPolitica());
  document.getElementById('falar-conosco').href = linkWhatsApp(
    `Olá! Sou ${perfil.nome || 'cliente'} (${perfil.email || ''}) e preciso de ajuda com um pagamento na plataforma COGIT.`
  );

  // ---- volta do Mercado Pago: ?mp=sucesso|pendente|falha&payment_id=...&external_reference=... ----
  const q = new URLSearchParams(window.location.search);
  const retorno = q.get('mp');
  const ref = q.get('external_reference');
  const paymentId = q.get('payment_id') || q.get('collection_id');
  if (retorno || q.get('renovacao')) history.replaceState(null, '', window.location.pathname);

  let filtroStatus = ['pendente', 'pago'].includes(q.get('filtro')) ? q.get('filtro') : 'todas';
  let periodo = 0;
  const ligarPilulas = (id, attr, definir) => document.querySelectorAll(`#${id} > button`).forEach((b) => b.addEventListener('click', () => {
    definir(b.dataset[attr]);
    document.querySelectorAll(`#${id} > button`).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderTabela();
  }));
  ligarPilulas('filtro-status', 'status', (v) => { filtroStatus = v; });
  ligarPilulas('filtro-periodo-pag', 'periodo', (v) => { periodo = Number(v); });
  document.querySelectorAll('#filtro-status > button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.status === filtroStatus)));

  await carregar();
  carregarPlanos();
  const abrirReembolso = q.get('reembolso');
  if (abrirReembolso && UUID.test(abrirReembolso)) {
    history.replaceState(null, '', window.location.pathname);
    const pedido = reembolsos.find((r) => r.id === abrirReembolso);
    if (pedido && (await Reembolso.verPedido(pedido))) await carregar();
  }
  const renovacao = q.get('renovacao');
  if (renovacao && UUID.test(renovacao)) confirmarCartao(renovacao);

  if (ref && UUID.test(ref)) {
    avisar('Confirmando seu pagamento com o Mercado Pago...');
    await verificar(ref, /^\d+$/.test(paymentId || '') ? paymentId : null, true);
  } else if (retorno === 'falha') {
    avisar('O pagamento não foi concluído. Você pode tentar de novo pelo botão "Pagar".');
  }

  async function carregar() {
    const { data, error } = await db
      .from('pagamentos')
      .select('*, projetos(nome), solicitacoes(id, codigo, status, comprovante_token)')
      .order('created_at', { ascending: false });
    if (error) {
      mostrarErro('Não foi possível carregar os pagamentos: ' + error.message);
      return;
    }
    lista = data || [];
    try { reembolsos = (await Reembolso.carregar(true)).pedidos; } catch (_) { reembolsos = []; }
    renderResumo();
    renderTabela();
  }

  // Planos mensal/anual (sql/19 e 20). Sem a tabela no banco, a seção só não aparece.
  // Renovação: por cobrança (e-mail + Pagamentos) ou, se o cliente ativar, automática no cartão.
  async function carregarPlanos() {
    const secao = document.getElementById('secao-planos');
    const ul = document.getElementById('lista-planos');
    const { data, error } = await db.from('assinaturas')
      .select('id, nome, plano, valor, status, proximo_vencimento, renovacao_automatica, mp_status')
      .order('created_at', { ascending: false });
    if (error || !data || !data.length) { secao.hidden = true; return; }
    const situacao = { ativa: 'Ativo', atrasada: 'Renovação em atraso', cancelada: 'Cancelado' };
    ul.innerHTML = data.map((a) => {
      const periodo = a.plano === 'anual' ? '/ano' : '/mês';
      const quando = a.status === 'cancelada'
        ? 'No ar até ' + fmtData(a.proximo_vencimento)
        : a.renovacao_automatica ? 'Renova automaticamente no cartão em ' + fmtData(a.proximo_vencimento)
        : 'Próximo vencimento: ' + fmtData(a.proximo_vencimento) + ' · cobrança por e-mail e aqui em Pagamentos';
      const acoes = a.status === 'cancelada' ? '' : (a.renovacao_automatica
        ? `<button type="button" data-plano-acao="desligar_cartao" data-plano="${esc(a.id)}">Desligar renovação automática</button>`
        : `<button type="button" data-plano-acao="ativar_cartao" data-plano="${esc(a.id)}">${icone('pagamentos')} Renovar automaticamente no cartão</button>`)
        + `<button type="button" data-plano-acao="cancelar" data-plano="${esc(a.id)}" data-cancelar>Cancelar plano</button>`;
      return `<li data-status-plano="${esc(a.status)}">
        <span><strong>${esc(a.nome)}</strong><small>${esc(situacao[a.status] || a.status)} · ${esc(quando)}</small></span>
        <span class="num">${brl(a.valor)}<small>${periodo}</small></span>
        <span class="acoes-plano">${acoes}</span>
      </li>`;
    }).join('');
    secao.hidden = false;
    ul.querySelectorAll('[data-plano-acao]').forEach((btn) => btn.addEventListener('click', async () => {
      const a = data.find((x) => x.id === btn.dataset.plano);
      const acao = btn.dataset.planoAcao;
      if (acao === 'cancelar' && !window.confirm(`Cancelar o plano "${a.nome}"?\n\nO site continua no ar até ${fmtData(a.proximo_vencimento)}. A renovação em aberto e a renovação automática (se houver) são canceladas.`)) return;
      if (acao === 'desligar_cartao' && !window.confirm('Desligar a renovação automática no cartão?\n\nAs próximas renovações chegam por e-mail e aparecem aqui em Pagamentos.')) return;
      ocupado(btn, true, acao === 'ativar_cartao' ? 'Abrindo o Mercado Pago...' : 'Salvando...');
      try {
        const r = await api('assinatura', { assinatura_id: a.id, acao });
        if (acao === 'ativar_cartao') {
          if (!urlMercadoPagoValida(r.url)) throw new Error('Não foi possível abrir o Mercado Pago.');
          window.location.href = r.url; // o cliente cadastra o cartão lá e volta para cá
          return;
        }
        toast(acao === 'cancelar' ? 'Plano cancelado. O site fica no ar até ' + fmtData(a.proximo_vencimento) + '.' : 'Renovação automática desligada.');
      } catch (e) {
        mostrarErro(e.message);
      }
      ocupado(btn, false);
      await carregar();
      carregarPlanos();
    }));
  }

  // volta do cadastro do cartão no Mercado Pago: ?renovacao=<id da assinatura>
  async function confirmarCartao(id) {
    avisar('Confirmando a renovação automática com o Mercado Pago...');
    try {
      const r = await api('assinatura', { assinatura_id: id, acao: 'verificar_cartao' });
      avisar(r.renovacao_automatica
        ? 'Pronto! A renovação agora é automática no cartão.'
        : 'O cartão ainda não foi confirmado pelo Mercado Pago. Se você concluiu o cadastro, aguarde alguns minutos e atualize a página.');
    } catch (e) {
      avisar('');
      mostrarErro(e.message);
    }
    await carregar();
    carregarPlanos();
  }

  function renderResumo() {
    const soma = (st) => lista.filter((p) => p.status === st).reduce((t, p) => t + Number(p.valor), 0);
    const abertas = lista.filter((p) => p.status === 'pendente').length;
    resumo.innerHTML = [
      { rotulo: 'Em aberto', valor: soma('pendente'), formato: 'brl', icone: 'recibo', destaque: true, nota: abertas ? `${abertas} ${abertas === 1 ? 'cobrança pendente' : 'cobranças pendentes'}` : 'nada em aberto' },
      { rotulo: 'Total pago', valor: soma('pago'), formato: 'brl', icone: 'aprovar', nota: 'confirmado pelo Mercado Pago' },
      { rotulo: 'Cobranças', valor: lista.length, icone: 'pagamentos', nota: 'desde o início' }
    ].map(kpiHtml).join('');
    resumo.removeAttribute('aria-busy');
    animarNumeros(resumo);
  }

  function renderTabela() {
    if (!lista.length) {
      tabela.innerHTML = '<tr><td colspan="5"><p class="widget-vazio">Nenhuma cobrança ainda. Elas aparecem quando você clica em "Pagar" em Minhas solicitações.</p></td></tr>';
      return;
    }
    const limite = periodo ? Date.now() - periodo * 86400000 : 0;
    const visiveis = lista.filter((p) => (filtroStatus === 'todas' || p.status === filtroStatus)
      && (!limite || new Date(p.pago_em || p.created_at).getTime() >= limite));
    if (!visiveis.length) {
      tabela.innerHTML = '<tr><td colspan="5"><p class="widget-vazio">Nenhuma cobrança nesse filtro.</p></td></tr>';
      return;
    }
    tabela.innerHTML = visiveis.map((p) => {
      const tentativa = p.status === 'pendente' && p.mp_ultimo_status
        ? `<small>Última tentativa: ${esc(rotulo('mp', p.mp_ultimo_status))}</small>` : '';
      const data = p.status === 'pago' ? fmtData(p.pago_em) : p.vencimento ? 'Vence em ' + fmtData(p.vencimento) : fmtData(p.created_at);
      const comprovante = p.solicitacoes && p.solicitacoes.comprovante_token
        ? `<a class="acao-icone" href="comprovante.html?t=${encodeURIComponent(p.solicitacoes.comprovante_token)}" target="_blank" rel="noopener" aria-label="Ver comprovante" title="Ver comprovante">${icone('comprovante')}</a>` : '';
      // cobrança de solicitação só é pagável depois da aprovação da CMK (o servidor também recusa)
      const bloqueada = p.status === 'pendente' && p.solicitacoes && p.solicitacoes.status !== 'aguardando_pagamento';
      const acao = bloqueada
        ? `<a class="botao-link" data-secundario href="continuar.html?abrir=${encodeURIComponent(p.solicitacoes.id)}" title="O pagamento é liberado depois da aprovação da CMK">Em análise · ver</a>`
        : p.status === 'pendente'
        ? `<button type="button" data-pagar="${esc(p.id)}">${icone('pagamentos')} Pagar</button>
           <button type="button" class="botao-icone" data-verificar="${esc(p.id)}" aria-label="Já paguei: verificar no Mercado Pago" title="Já paguei: verificar no Mercado Pago">${icone('recarregar')}</button>`
        : p.status === 'pago' && p.projeto_id ? `<a class="acao-icone" href="projetos.html" aria-label="Ver projeto" title="Ver projeto">${icone('projetos')}</a>` : '';
      // reembolso: o pedido mais recente desta cobrança e, se não houver um em aberto, o botão
      const pedido = reembolsos.find((r) => r.pagamento_id === p.id);
      const temAberto = pedido && Reembolso.ABERTOS.includes(pedido.status);
      const situacaoReembolso = pedido && pedido.status !== 'cancelado'
        ? `<small class="linha-reembolso"><span data-etiqueta="${Reembolso.STATUS[pedido.status].tom}">${esc(Reembolso.STATUS[pedido.status].texto)}</span>
           ${['solicitado', 'em_analise'].includes(pedido.status) ? ' · resposta até ' + esc(Reembolso.fmtDia(pedido.responder_ate)) : ''}
           <button type="button" data-ver-reembolso="${esc(pedido.id)}">ver pedido</button></small>` : '';
      const botaoReembolso = p.status === 'pago' && !temAberto
        ? `<button type="button" data-reembolso="${esc(p.id)}" data-secundario title="Pedir reembolso desta cobrança">${icone('recarregar')} Pedir reembolso</button>` : '';
      return `<tr>
        <td data-rotulo="Cobrança">${p.solicitacoes ? `<span class="codigo">${esc(p.solicitacoes.codigo)}</span>` : ''}<strong>${esc(p.descricao)}</strong>${p.projetos ? '<small>' + esc(p.projetos.nome) + '</small>' : ''}</td>
        <td data-rotulo="Valor" class="num">${brl(p.valor)}${linhaCupom(p)}</td>
        <td data-rotulo="Status">${etiquetaStatus('pagamento', p.status)}${tentativa}${p.metodo ? `<small>${esc(rotulo('metodo', p.metodo))}</small>` : ''}${situacaoReembolso}</td>
        <td data-rotulo="Data">${data}</td>
        <td data-rotulo="Ações" class="acoes">${acao}${botaoReembolso}${comprovante}</td>
      </tr>`;
    }).join('');

    tabela.querySelectorAll('[data-pagar]').forEach((btn) => btn.addEventListener('click', async () => {
      ocupado(btn, true, 'Abrindo...');
      mostrarErro('');
      try {
        // false: o cliente fechou a etapa de pagamento (o cupom aplicado ou removido já mudou o valor)
        if (!(await irParaCheckout({ pagamento_id: btn.dataset.pagar }))) { ocupado(btn, false); carregar(); }
      } catch (e) {
        if (e.status === 409) carregar(); // cobrança não está mais liberada: atualiza a lista
        mostrarErro(e.message);
        ocupado(btn, false);
      }
    }));
    tabela.querySelectorAll('[data-reembolso]').forEach((btn) => btn.addEventListener('click', async () => {
      const p = lista.find((x) => x.id === btn.dataset.reembolso);
      try {
        if (await Reembolso.pedir(p)) await carregar();
      } catch (e) {
        mostrarErro(e.message);
      }
    }));
    tabela.querySelectorAll('[data-ver-reembolso]').forEach((btn) => btn.addEventListener('click', async () => {
      const pedido = reembolsos.find((r) => r.id === btn.dataset.verReembolso);
      if (pedido && (await Reembolso.verPedido(pedido))) await carregar();
    }));
    tabela.querySelectorAll('[data-verificar]').forEach((btn) => btn.addEventListener('click', async () => {
      ocupado(btn, true, 'Verificando...');
      avisar('Consultando o Mercado Pago...');
      await verificar(btn.dataset.verificar, null, false);
      ocupado(btn, false);
    }));
  }

  // Pede ao servidor para consultar o Mercado Pago. Se ainda estiver em análise
  // logo depois do checkout (ex.: Pix), tenta mais algumas vezes.
  async function verificar(pagamentoId, mpId, insistir) {
    mostrarErro('');
    for (let tentativa = 0; tentativa < (insistir ? 6 : 1); tentativa++) {
      if (tentativa > 0) await new Promise((r) => setTimeout(r, 5000));
      let r;
      try {
        r = await api('verificar-pagamento', { pagamento_id: pagamentoId, payment_id: mpId });
      } catch (e) {
        avisar('');
        mostrarErro(e.message);
        return;
      }
      await carregar();
      if (r.status === 'pago') {
        avisar('Pagamento confirmado! Seu projeto já está em "Meus projetos". Obrigado!');
        return;
      }
      if (r.resultado === 'valor_divergente') {
        avisar('');
        mostrarErro('O valor pago não confere com a cobrança atual. Nossa equipe vai verificar — fale conosco se precisar.');
        return;
      }
      if (r.mp_status === 'rejected' || r.mp_status === 'cancelled') {
        avisar('O Mercado Pago recusou a última tentativa. Você pode tentar de novo pelo botão "Pagar" (outro cartão ou Pix).');
        return;
      }
      if (!r.mp_status) {
        avisar('Ainda não encontramos pagamento para esta cobrança no Mercado Pago. Se você acabou de pagar, aguarde alguns instantes e verifique de novo.');
        if (!insistir) return;
        continue;
      }
      avisar('Pagamento ' + rotulo('mp', r.mp_status) + '. Pix costuma confirmar em instantes; boleto em até 3 dias úteis. Esta página atualiza ao verificar de novo.');
    }
  }
})();
