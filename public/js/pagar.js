// =====================================================================
// pagar.js — página de pagamento da CMK (pagar.html?pagamento=<id>)
// Resumo do pedido e cupom (blocoCupom, app.js) + o formulário do Mercado Pago (Payment Brick)
// dentro da página. O Brick transforma o cartão em token no navegador; o servidor cria o
// pagamento (/api/checkout, acao 'pagar_plataforma') e devolve o status, o QR Code do Pix ou
// o boleto, que esta página mostra com a cara da CMK. A confirmação é sempre do servidor
// (/api/verificar-pagamento, consultando o Mercado Pago), nunca do navegador.
// Sem a Public Key (MP_PUBLIC_KEY), ou se o Mercado Pago não carregar, o botão
// "Pagar pelo site do Mercado Pago" continua levando ao Checkout Pro.
// =====================================================================
(async function () {
  const perfil = await protegerPagina();
  if (!perfil) return;

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SDK = 'https://sdk.mercadopago.com/js/v2';
  const $ = (id) => document.getElementById(id);
  const grade = $('grade-pagar');
  const brickEl = $('brick-pagamento');
  const resultado = $('pagar-resultado');
  const carregando = $('pagar-carregando');
  let controle = null;     // Brick montado (para desmontar ao trocar o valor ou mostrar o resultado)
  let sdkPromessa = null;
  let parar = null;        // encerra o acompanhamento do Pix/análise em andamento

  $('falar-conosco').href = linkWhatsApp(`Olá! Sou ${perfil.nome || 'cliente'} (${perfil.email || ''}) e preciso de ajuda com um pagamento na plataforma COGIT.`);
  $('ver-politica').addEventListener('click', () => Reembolso.mostrarPolitica());

  const pagamentoId = new URLSearchParams(window.location.search).get('pagamento');
  if (!UUID.test(pagamentoId || '')) {
    mostrarErro('Cobrança não encontrada. Abra o pagamento pela tela Pagamentos.');
    return;
  }
  const alvo = { pagamento_id: pagamentoId };

  let resumo;
  try {
    resumo = await api('checkout', { ...alvo, acao: 'resumo' });
  } catch (e) {
    mostrarErro(e.status === 404 ? 'Esta cobrança já foi paga ou não está mais em aberto. Veja em Pagamentos.' : e.message);
    return;
  }
  grade.hidden = false;
  $('pagar-descricao').textContent = resumo.descricao || '';
  const cupom = blocoCupom($('bloco-cupom'), resumo, { prefixo: 'pagar', aoMudar: () => { if (!resultado.hidden) return; montarBrick(); } });

  // ---- "Pagar pelo site do Mercado Pago" (Checkout Pro): sempre disponível ----
  $('pagar-mp').addEventListener('click', async () => {
    const btn = $('pagar-mp');
    ocupado(btn, true, 'Abrindo o Mercado Pago...');
    try {
      const r = await api('checkout', alvo);
      if (!urlMercadoPagoValida(r.url)) throw new Error('Não foi possível iniciar o pagamento.');
      window.location.href = r.url;
    } catch (e) {
      ocupado(btn, false);
      if (e.dados && e.dados.codigo === 'cupom_alterado') { cupom.atualizar(e.dados); cupom.mensagem(e.message, 'erro'); return; }
      mostrarErro(e.message);
    }
  });

  const naPlataforma = Boolean(resumo.pagar_na_plataforma && CFG.mpPublicKey);
  if (!naPlataforma) return semPlataforma();

  // Pix/boleto já gerado e ainda não pago: mostra de novo (o cliente pode trocar a forma)
  if (resumo.em_andamento) {
    carregando.innerHTML = '';
    mostrarResultado(resumo.em_andamento);
  } else {
    montarBrick();
  }

  // ===================================================================
  // Payment Brick
  // ===================================================================
  function carregarSdk() {
    if (window.MercadoPago) return Promise.resolve();
    if (!sdkPromessa) {
      sdkPromessa = new Promise((ok, falha) => {
        const s = document.createElement('script');
        s.src = SDK;
        s.async = true;
        s.onload = () => (window.MercadoPago ? ok() : falha(new Error('sdk')));
        s.onerror = () => { sdkPromessa = null; falha(new Error('sdk')); };
        document.head.appendChild(s);
      });
    }
    return sdkPromessa;
  }

  async function desmontar() {
    if (controle) {
      try { await controle.unmount(); } catch (_) { /* já saiu */ }
      controle = null;
    }
    brickEl.innerHTML = '';
  }

  async function montarBrick() {
    await desmontar();
    resultado.hidden = true;
    resultado.innerHTML = '';
    brickEl.hidden = false;
    $('linha-pagar-mp').hidden = false;
    carregando.innerHTML = carregandoCogit('Carregando as formas de pagamento...');
    try {
      await carregarSdk();
      const mp = new window.MercadoPago(CFG.mpPublicKey, { locale: 'pt-BR' });
      const atual = cupom.resumo();
      controle = await mp.bricks().create('payment', 'brick-pagamento', {
        initialization: { amount: Number(atual.valor_final), payer: { email: perfil.email || '' } },
        customization: {
          paymentMethods: { bankTransfer: ['pix'], creditCard: 'all', debitCard: 'all', ticket: ['bolbradesco'], maxInstallments: 12 },
          // identidade CMK: marinho, grafite, cantos retos
          visual: {
            style: {
              theme: 'default',
              customVariables: {
                baseColor: '#1A2C52', baseColorFirstVariant: '#13213E', baseColorSecondVariant: '#2E4270',
                textPrimaryColor: '#121314', textSecondaryColor: '#55595E', buttonTextColor: '#FFFFFF',
                errorColor: '#B42318', successColor: '#1E7A4C',
                outlinePrimaryColor: '#D9DAD6', outlineSecondaryColor: '#8A8D91',
                formBackgroundColor: '#FFFFFF', inputBackgroundColor: '#FFFFFF',
                borderRadiusSmall: '2px', borderRadiusMedium: '2px', borderRadiusLarge: '2px'
              }
            }
          }
        },
        callbacks: {
          onReady: () => { carregando.innerHTML = ''; },
          onSubmit: ({ selectedPaymentMethod, formData }) => enviar(selectedPaymentMethod, formData),
          onError: (e) => { console.warn('Mercado Pago:', e && e.message); }
        }
      });
    } catch (e) {
      console.warn('Mercado Pago não carregou:', e && e.message);
      semPlataforma('Não conseguimos carregar o formulário do Mercado Pago (conexão ou bloqueador de anúncios). Você pode pagar pela tela do Mercado Pago:');
    }
  }

  function semPlataforma(texto) {
    carregando.innerHTML = '';
    brickEl.hidden = true;
    const caixa = $('pagar-sem-plataforma');
    if (texto) caixa.querySelector('p').textContent = texto;
    caixa.hidden = false;
    $('pagar-mp').setAttribute('data-primario', '');
    $('pagar-mp').removeAttribute('data-secundario');
  }

  // O Brick chama aqui ao clicar em "Pagar". Resolve sempre: quem mostra o resultado é a página.
  async function enviar(tipo, dados) {
    mostrarErro('');
    try {
      const r = await api('checkout', { ...alvo, acao: 'pagar_plataforma', tipo, dados, chave: crypto.randomUUID() });
      await desmontar();
      mostrarResultado(r);
    } catch (e) {
      if (e.dados && ['cupom_alterado', 'valor_alterado'].includes(e.dados.codigo)) {
        if (e.dados.valor_final != null) cupom.atualizar(e.dados);
        else await recarregarResumo();
        cupom.mensagem(e.message, 'erro');
        montarBrick();
        return;
      }
      mostrarErro(e.message);
      if (e.status === 409 && e.dados && e.dados.codigo !== 'pagamento_em_analise') await recarregarResumo();
      throw e; // o Brick volta ao formulário para tentar de novo
    }
  }

  async function recarregarResumo() {
    try { cupom.atualizar(await api('checkout', { ...alvo, acao: 'resumo' })); } catch (_) { /* a mensagem de erro já está na tela */ }
  }

  // ===================================================================
  // Resultado: aprovado, Pix, boleto, em análise ou recusado
  // ===================================================================
  function mostrarResultado(r) {
    if (parar) parar();
    brickEl.hidden = true;
    $('pagar-sem-plataforma').hidden = true;
    resultado.hidden = false;
    if (r.status === 'approved' || r.resultado === 'pago') return aprovado(r);
    if (r.status === 'pending' && r.pix) return pix(r);
    if (r.status === 'pending' && r.boleto) return boleto(r);
    if (r.status === 'in_process' || r.status === 'pending' || r.status === 'authorized') return emAnalise(r);
    return recusado(r);
  }

  function painel(tom, icon, titulo, corpo, acoes = '') {
    resultado.dataset.tom = tom;
    resultado.innerHTML = `
      <div class="pagar-resultado-topo">${icone(icon)}<h3>${esc(titulo)}</h3></div>
      ${corpo}
      ${acoes ? `<p class="pagar-resultado-acoes">${acoes}</p>` : ''}`;
    resultado.focus();
    $('linha-pagar-mp').hidden = tom === 'ok';
    const outra = resultado.querySelector('[data-outra-forma]');
    if (outra) outra.addEventListener('click', () => montarBrick());
  }

  function aprovado(r) {
    $('linha-pagar-mp').hidden = true;
    $('bloco-cupom').querySelectorAll('button, input').forEach((x) => { x.disabled = true; });
    painel('ok', 'aprovar', 'Pagamento aprovado!',
      `<p class="pagar-valor">${brl(r.valor != null ? r.valor : cupom.resumo().valor_final)}${r.metodo === 'cartao' && r.parcelas > 1 ? ` <small>em ${r.parcelas}x no cartão</small>` : ''}</p>
       <p>Obrigado! O pagamento foi confirmado pelo Mercado Pago e o seu projeto já está em <strong>Meus projetos</strong>. O comprovante fica em Pagamentos.</p>
       <p class="nota">Se precisar, o reembolso é pedido em Pagamentos, no botão da cobrança.</p>`,
      `<a class="botao-link" href="projetos.html">${icone('projetos')} Ver meus projetos</a>
       <a class="botao-link" data-secundario href="pagamentos.html">Ver pagamentos</a>`);
    toast('Pagamento confirmado!');
  }

  function venceTexto(r) {
    if (!r.expira_em) return '';
    const d = new Date(r.expira_em);
    return d.toDateString() === new Date().toDateString()
      ? 'até ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
      : 'até ' + d.toLocaleDateString('pt-BR');
  }

  function pix(r) {
    painel('pix', 'valor', 'Pague com Pix',
      `<p class="pagar-valor">${brl(r.valor)}</p>
       <div class="pagar-pix">
         ${r.pix.qr_code_base64 ? `<img src="data:image/png;base64,${r.pix.qr_code_base64}" width="220" height="220" alt="QR Code do Pix de ${brl(r.valor)}">` : ''}
         <ol class="pagar-passos">
           <li>Abra o app do seu banco e escolha <strong>Pix</strong>.</li>
           <li>Leia o QR Code ou use o <strong>Pix copia e cola</strong>.</li>
           <li>Confira o valor e confirme. A confirmação aqui é automática.</li>
         </ol>
       </div>
       <p class="campo"><label for="pix-copia">Pix copia e cola</label>
         <span class="pagar-copiar"><input type="text" id="pix-copia" readonly value="${esc(r.pix.copia_e_cola)}">
         <button type="button" data-copiar="pix-copia">${icone('copiar')} Copiar</button></span></p>
       <p class="pagar-aguardando" role="status">${SVG_CARREGANDO}<span>Aguardando o pagamento${venceTexto(r) ? ' · vale ' + venceTexto(r) : ''}. Esta página atualiza sozinha.</span></p>`,
      `<button type="button" data-outra-forma data-secundario>Escolher outra forma de pagamento</button>`);
    ligarCopiar();
    acompanhar(r, 5000, 75 * 60_000);
  }

  function boleto(r) {
    const b = r.boleto;
    painel('boleto', 'recibo', 'Boleto gerado',
      `<p class="pagar-valor">${brl(r.valor)}${venceTexto(r) ? ` <small>vence ${venceTexto(r)}</small>` : ''}</p>
       ${b.linha_digitavel ? `<p class="campo"><label for="boleto-linha">Linha digitável</label>
         <span class="pagar-copiar"><input type="text" id="boleto-linha" readonly value="${esc(b.linha_digitavel)}">
         <button type="button" data-copiar="boleto-linha">${icone('copiar')} Copiar</button></span></p>` : ''}
       <p>Pague no app do banco, internet banking ou lotérica. A compensação leva até 3 dias úteis; a plataforma confirma sozinha e avisa no sino.</p>`,
      `${b.url ? `<a class="botao-link" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">${icone('externo')} Abrir boleto</a>` : ''}
       <button type="button" data-outra-forma data-secundario>Escolher outra forma de pagamento</button>`);
    ligarCopiar();
  }

  function emAnalise(r) {
    painel('atencao', 'relogio', 'Pagamento em análise',
      `<p class="pagar-valor">${brl(r.valor)}</p>
       <p>O Mercado Pago está analisando o pagamento (costuma levar poucos minutos, em alguns casos até 2 dias úteis). Você não precisa pagar de novo: avisamos no sino quando for confirmado.</p>
       <p class="pagar-aguardando" role="status">${SVG_CARREGANDO}<span>Verificando com o Mercado Pago...</span></p>`,
      `<a class="botao-link" data-secundario href="pagamentos.html">Ver pagamentos</a>`);
    acompanhar(r, 10000, 10 * 60_000);
  }

  function recusado(r) {
    painel('perigo', 'alerta', 'Pagamento não aprovado',
      `<p>${esc(motivoRecusa(r.status_detalhe))}</p><p class="nota">Nada foi cobrado. Você pode tentar de novo com outro cartão, Pix ou boleto.</p>`,
      `<button type="button" data-outra-forma data-primario>${icone('recarregar')} Tentar de novo</button>`);
  }

  // Mensagens do Mercado Pago para cartão recusado (status_detail)
  function motivoRecusa(det) {
    const m = {
      cc_rejected_bad_filled_card_number: 'O número do cartão está incorreto. Confira e tente de novo.',
      cc_rejected_bad_filled_date: 'A data de validade do cartão está incorreta.',
      cc_rejected_bad_filled_security_code: 'O código de segurança (CVV) está incorreto.',
      cc_rejected_bad_filled_other: 'Algum dado do cartão está incorreto. Confira e tente de novo.',
      cc_rejected_insufficient_amount: 'O cartão não tem limite suficiente para este valor.',
      cc_rejected_call_for_authorize: 'O banco do cartão pediu autorização. Ligue para o banco, autorize o pagamento e tente de novo.',
      cc_rejected_card_disabled: 'O cartão está bloqueado para compras online. Fale com o banco para liberar.',
      cc_rejected_duplicated_payment: 'Você já fez um pagamento com este valor agora há pouco. Confira em Pagamentos antes de tentar de novo.',
      cc_rejected_high_risk: 'O pagamento foi recusado pela análise de segurança do Mercado Pago. Tente Pix ou outro cartão.',
      cc_rejected_max_attempts: 'Você atingiu o limite de tentativas com este cartão. Use outro cartão ou Pix.',
      cc_rejected_invalid_installments: 'O cartão não aceita esse número de parcelas.',
      cc_rejected_blacklist: 'Este cartão não pode ser usado. Use outro cartão ou Pix.'
    };
    return m[det] || 'O banco ou o Mercado Pago recusou o pagamento.';
  }

  function ligarCopiar() {
    resultado.querySelectorAll('[data-copiar]').forEach((b) => b.addEventListener('click', async () => {
      const campo = $(b.dataset.copiar);
      try {
        await navigator.clipboard.writeText(campo.value);
      } catch (_) {
        campo.select();
        document.execCommand('copy');
      }
      toast('Copiado!');
    }));
  }

  // Pergunta ao servidor (que consulta o Mercado Pago) até confirmar, recusar ou passar do tempo
  function acompanhar(r, intervalo, limite) {
    let ativo = true;
    const fim = Date.now() + limite;
    parar = () => { ativo = false; };
    (async function laco() {
      while (ativo && Date.now() < fim) {
        await new Promise((ok) => setTimeout(ok, document.hidden ? intervalo * 3 : intervalo));
        if (!ativo) return;
        try {
          const v = await api('verificar-pagamento', { pagamento_id: pagamentoId, payment_id: r.mp_payment_id });
          if (!ativo) return;
          if (v.status === 'pago') { ativo = false; aprovado({ ...r, status: 'approved' }); return; }
          if (v.resultado === 'valor_divergente') {
            ativo = false;
            mostrarErro('O valor pago não confere com a cobrança atual. Nossa equipe vai verificar: fale conosco se precisar.');
            return;
          }
          if (['rejected', 'cancelled'].includes(v.mp_status)) {
            ativo = false;
            if (r.pix) {
              painel('atencao', 'relogio', 'Este Pix venceu',
                '<p>O QR Code não vale mais. Gere outro ou escolha outra forma de pagamento.</p>',
                `<button type="button" data-outra-forma data-primario>${icone('recarregar')} Gerar novo pagamento</button>`);
            } else {
              recusado({ status_detalhe: v.mp_status_detalhe });
            }
            return;
          }
        } catch (_) { /* rede instável: tenta de novo na próxima volta */ }
      }
    }());
  }
})();
