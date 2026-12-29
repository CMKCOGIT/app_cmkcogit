// =====================================================================
// pagar.js — página de pagamento da CMK (pagar.html?pagamento=<id>)
// Checkout com a cara da CMK: escolha da forma (Pix ou cartão; sem endereço: o serviço é todo online), formulário próprio e
// resumo do pedido com cupom (blocoCupom, app.js). Quem processa é o Mercado Pago, por API:
//  - Pix: o servidor cria o pagamento (/api/checkout, acao 'pagar_plataforma') e devolve o
//    QR Code, que esta página mostra.
//  - Cartão: número, validade e código ficam em "Secure Fields" do MercadoPago.js (campos
//    em iframe, estilizados como os nossos). O navegador troca o cartão por um token de uso
//    único e só o token vai para o servidor: a CMK nunca vê o número do cartão. O SDK também
//    anexa ao token a identificação do aparelho (antifraude); por isso /pagar.html tem uma CSP
//    própria que deixa rodar o script dela (vercel.json).
// A confirmação é sempre do servidor (/api/verificar-pagamento), nunca do navegador.
// Boleto (que exige endereço) e a falta da Public Key (MP_PUBLIC_KEY): "Prefere pagar pelo
// site do Mercado Pago?" leva ao Checkout Pro.
// =====================================================================
(async function () {
  const perfil = await protegerPagina();
  if (!perfil) return;

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SDK = 'https://sdk.mercadopago.com/js/v2';
  const MAX_PARCELAS = 12;
  const $ = (id) => document.getElementById(id);
  const grade = $('grade-pagar');
  const checkout = $('pagar-checkout');
  const resultado = $('pagar-resultado');
  const carregando = $('pagar-carregando');
  const forms = { pix: $('form-pix'), cartao: $('form-cartao') };
  const TITULOS = { pix: 'Pagar com Pix', cartao: 'Dados do cartão' };
  const ESCOLHIDO = { pix: 'Pix · aprovação na hora', cartao: 'Cartão de crédito ou débito' };
  let sdkPromessa = null;
  let mp = null;           // instância do MercadoPago.js (só para o cartão)
  let campos = null;       // Secure Fields montados
  let parar = null;        // encerra o acompanhamento do Pix/análise em andamento
  const cartao = { bin: null, lista: [], metodo: null, tipo: 'credit_card', emissor: null, validos: {} };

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
  const cupom = blocoCupom($('bloco-cupom'), resumo, { prefixo: 'pagar', aoMudar: () => atualizarValor() });
  const valor = () => Number(cupom.resumo().valor_final);

  // ---- "Pagar pelo site do Mercado Pago" (Checkout Pro): sempre disponível ----
  async function irParaMercadoPago(btn) {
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
  }
  $('pagar-mp').addEventListener('click', (ev) => irParaMercadoPago(ev.currentTarget));
  $('pagar-mp-principal').addEventListener('click', (ev) => irParaMercadoPago(ev.currentTarget));

  const naPlataforma = Boolean(resumo.pagar_na_plataforma && CFG.mpPublicKey);
  if (!naPlataforma) return semPlataforma();

  // ---- dados que já conhecemos ----
  mascarar($('cartao-documento'), formatarDocumento);

  // ---- escolha da forma de pagamento ----
  document.querySelectorAll('input[name=metodo]').forEach((r) => r.addEventListener('change', () => escolher(r.value)));
  document.querySelectorAll('input[name=tipo-cartao]').forEach((r) => r.addEventListener('change', () => { cartao.tipo = r.value; aplicarMetodo(); }));
  forms.pix.addEventListener('submit', (ev) => { ev.preventDefault(); pagarPix(); });
  forms.cartao.addEventListener('submit', (ev) => { ev.preventDefault(); pagarCartao(); });
  forms.cartao.querySelector('[data-tentar-cartao]').addEventListener('click', () => { sdkPromessa = null; prepararCartao(); });
  // os rótulos dos campos em iframe focam o campo
  [['rot-numero', 'numero'], ['rot-validade', 'validade'], ['rot-cvv', 'cvv']].forEach(([rot, nome]) => {
    $(rot).addEventListener('click', () => { try { campos && campos[nome].focus(); } catch (_) { /* sem foco programático */ } });
  });

  atualizarValor();
  carregarSdk().catch(() => {}); // já vai baixando (o cartão fica pronto mais rápido)

  // Pix (ou boleto do Checkout Pro) já gerado e ainda não pago: mostra de novo (o cliente pode trocar a forma)
  if (resumo.em_andamento) mostrarResultado(resumo.em_andamento);
  else escolher('pix');

  function escolher(metodo) {
    for (const [nome, f] of Object.entries(forms)) f.hidden = nome !== metodo;
    const radio = document.querySelector(`input[name=metodo][value=${metodo}]`);
    if (!radio) return escolher('pix');
    radio.checked = true;
    document.querySelector('[data-titulo-dados]').textContent = TITULOS[metodo];
    document.querySelector('[data-metodo-escolhido]').textContent = 'Forma de pagamento: ' + ESCOLHIDO[metodo];
    limparErro(forms[metodo]);
    etapa(2);
    if (metodo === 'cartao') prepararCartao();
  }

  function etapa(n) {
    document.querySelectorAll('#pagar-etapas li').forEach((li) => {
      const i = Number(li.dataset.etapa);
      if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      li.toggleAttribute('data-feito', i < n);
    });
  }

  function atualizarValor() {
    document.querySelectorAll('[data-valor]').forEach((el) => { el.textContent = brl(valor()); });
    if (cartao.metodo && cartao.tipo === 'credit_card') carregarParcelas();
  }

  function mascarar(campo, fmt) {
    campo.addEventListener('input', () => { campo.value = fmt(campo.value); });
  }

  function erroForm(form, texto) {
    const el = form.querySelector('[data-erro]');
    el.textContent = texto || '';
    if (texto) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function limparErro(form) { erroForm(form, ''); form.querySelectorAll('[aria-invalid]').forEach((x) => x.removeAttribute('aria-invalid')); }
  function invalido(campo, form, texto) {
    campo.setAttribute('aria-invalid', 'true');
    campo.focus();
    erroForm(form, texto);
    return false;
  }

  // ===================================================================
  // MercadoPago.js (só o cartão depende dele)
  // ===================================================================
  function carregarSdk() {
    if (window.MercadoPago) return Promise.resolve();
    if (!sdkPromessa) {
      sdkPromessa = new Promise((ok, falha) => {
        const s = document.createElement('script');
        s.src = SDK;
        s.async = true;
        s.onload = () => (window.MercadoPago ? ok() : falha(new Error('sdk')));
        s.onerror = () => { sdkPromessa = null; s.remove(); falha(new Error('sdk')); };
        document.head.appendChild(s);
      });
    }
    return sdkPromessa;
  }

  async function prepararCartao() {
    const caixa = forms.cartao.querySelector('[data-sem-cartao]');
    const corpo = forms.cartao.querySelector('[data-campos-cartao]');
    const botao = forms.cartao.querySelector('button[type=submit]');
    if (campos) return;
    caixa.hidden = true;
    corpo.hidden = false;
    botao.disabled = true;
    forms.cartao.setAttribute('aria-busy', 'true');
    try {
      await carregarSdk();
      if (!mp) mp = new window.MercadoPago(CFG.mpPublicKey, { locale: 'pt-BR' });
      montarCampos();
      botao.disabled = false;
    } catch (e) {
      console.warn('MercadoPago.js não carregou:', e && e.message);
      caixa.hidden = false;
      corpo.hidden = true;
    } finally {
      forms.cartao.removeAttribute('aria-busy');
    }
  }

  function montarCampos() {
    // o iframe não enxerga as fontes da página: fonte do sistema, mesmo tamanho e cor dos nossos campos
    const style = { height: '100%', padding: '0 16px', fontSize: '16px', fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif', color: '#121314', placeholderColor: '#8A8D91' };
    campos = {
      numero: mp.fields.create('cardNumber', { placeholder: '0000 0000 0000 0000', style }).mount('mp-numero'),
      validade: mp.fields.create('expirationDate', { placeholder: 'MM/AA', style }).mount('mp-validade'),
      cvv: mp.fields.create('securityCode', { placeholder: '123', style }).mount('mp-cvv')
    };
    const caixas = { numero: $('mp-numero'), validade: $('mp-validade'), cvv: $('mp-cvv') };
    for (const [nome, campo] of Object.entries(campos)) {
      const caixa = caixas[nome];
      campo.on('focus', () => caixa.setAttribute('data-foco', ''));
      campo.on('blur', () => caixa.removeAttribute('data-foco'));
      campo.on('validityChange', (ev) => {
        const erros = (ev && ev.errorMessages) || [];
        cartao.validos[nome] = erros.length === 0;
        caixa.toggleAttribute('data-invalido', erros.length > 0);
        forms.cartao.querySelector(`[data-erro-${nome}]`).textContent = erros.length ? textoErroCampo(nome) : '';
      });
    }
    campos.numero.on('binChange', aoMudarBin);
  }

  function textoErroCampo(nome) {
    return { numero: 'Confira o número do cartão.', validade: 'Confira a validade (MM/AA).', cvv: 'Confira o código de segurança.' }[nome];
  }

  async function aoMudarBin(ev) {
    const bin = ev && ev.bin;
    if (!bin) {
      Object.assign(cartao, { bin: null, lista: [], metodo: null, emissor: null });
      mostrarBandeira(null);
      parcelasVazias('Digite o número do cartão');
      return;
    }
    if (bin === cartao.bin) return;
    cartao.bin = bin;
    try {
      const r = await mp.getPaymentMethods({ bin });
      if (cartao.bin !== bin) return; // o cliente já mudou o número
      cartao.lista = (r && r.results) || [];
      aplicarMetodo();
    } catch (_) {
      cartao.lista = [];
      aplicarMetodo();
    }
  }

  // Crédito ou débito: escolhe a forma do Mercado Pago que corresponde ao cartão digitado
  function aplicarMetodo() {
    const linhaParcelas = forms.cartao.querySelector('[data-linha-parcelas]');
    linhaParcelas.hidden = cartao.tipo === 'debit_card';
    if (!cartao.bin) return;
    const m = cartao.lista.find((x) => x.payment_type_id === cartao.tipo) || null;
    cartao.metodo = m;
    erroForm(forms.cartao, '');
    if (!m) {
      mostrarBandeira(null);
      parcelasVazias('Cartão não reconhecido');
      if (cartao.lista.length) erroForm(forms.cartao, cartao.tipo === 'debit_card' ? 'Este cartão não aceita débito online. Escolha Crédito.' : 'Este cartão não aceita crédito online. Escolha Débito.');
      return;
    }
    mostrarBandeira(m);
    const cfg = (m.settings && m.settings[0]) || null;
    try {
      if (cfg && cfg.card_number) campos.numero.update({ settings: cfg.card_number });
      if (cfg && cfg.security_code) campos.cvv.update({ settings: cfg.security_code });
    } catch (_) { /* versão do SDK sem update: segue com a validação padrão */ }
    cartao.emissor = m.issuer && m.issuer.id ? m.issuer.id : null;
    if (cartao.tipo === 'credit_card') carregarParcelas();
  }

  function mostrarBandeira(m) {
    const el = forms.cartao.querySelector('[data-bandeira]');
    if (!m) { el.hidden = true; el.innerHTML = ''; return; }
    const img = /^https:\/\/[\w.-]*(mlstatic|mercadopago|mercadolibre)\.com\//.test(m.secure_thumbnail || '') ? `<img src="${esc(m.secure_thumbnail)}" alt="" width="32" height="20">` : '';
    el.innerHTML = `${img}<span>${esc(m.name || '')}</span>`;
    el.hidden = false;
  }

  function parcelasVazias(texto) {
    const sel = $('cartao-parcelas');
    sel.innerHTML = `<option value="1">${esc(texto)}</option>`;
    sel.disabled = true;
  }

  async function carregarParcelas() {
    const sel = $('cartao-parcelas');
    const bin = cartao.bin;
    const total = valor();
    parcelasVazias('Calculando as parcelas...');
    try {
      const r = await mp.getInstallments({ amount: String(total), bin, paymentTypeId: 'credit_card' });
      if (cartao.bin !== bin || valor() !== total) return;
      const custos = ((r && r[0] && r[0].payer_costs) || []).filter((c) => c.installments >= 1 && c.installments <= MAX_PARCELAS);
      if (!custos.length) throw new Error('sem parcelas');
      sel.innerHTML = custos.map((c) => `<option value="${c.installments}">${esc(c.recommended_message || `${c.installments}x de ${brl(c.installment_amount)}`)}</option>`).join('');
      sel.disabled = false;
    } catch (_) {
      sel.innerHTML = `<option value="1">1x de ${esc(brl(total))}</option>`;
      sel.disabled = false;
    }
  }

  // ===================================================================
  // Envio: Pix e cartão
  // ===================================================================
  async function pagarPix() {
    limparErro(forms.pix);
    await enviar(forms.pix, 'bank_transfer', { payment_method_id: 'pix', transaction_amount: valor(), payer: { email: perfil.email || '' } });
  }

  async function pagarCartao() {
    const f = forms.cartao;
    limparErro(f);
    if (!campos) return erroForm(f, 'O pagamento com cartão ainda está carregando. Aguarde um instante.');
    if (!cartao.bin || !cartao.metodo) return erroForm(f, cartao.bin ? 'Não reconhecemos este cartão para a opção escolhida.' : 'Digite o número do cartão.');
    for (const nome of ['numero', 'validade', 'cvv']) {
      if (cartao.validos[nome] === false) return erroForm(f, textoErroCampo(nome));
    }
    const nome = $('cartao-nome').value.trim().replace(/\s+/g, ' ');
    const doc = $('cartao-documento').value.replace(/\D/g, '');
    if (nome.length < 3 || !/\s/.test(nome)) return invalido($('cartao-nome'), f, 'Digite o nome como está impresso no cartão.');
    if (!documentoValido(doc)) return invalido($('cartao-documento'), f, 'Digite um CPF ou CNPJ válido do titular do cartão.');
    const botao = f.querySelector('button[type=submit]');
    ocupado(botao, true, 'Processando...');
    let token;
    try {
      token = await mp.fields.createCardToken({ cardholderName: nome, identificationType: doc.length === 11 ? 'CPF' : 'CNPJ', identificationNumber: doc });
    } catch (e) {
      ocupado(botao, false);
      console.warn('token do cartão:', e);
      return erroForm(f, 'Confira os dados do cartão (número, validade e código) e tente de novo.');
    }
    if (!token || !token.id) { ocupado(botao, false); return erroForm(f, 'Não conseguimos ler o cartão. Confira os dados e tente de novo.'); }
    const credito = cartao.tipo === 'credit_card';
    await enviar(f, cartao.tipo, {
      token: token.id,
      payment_method_id: cartao.metodo.id,
      issuer_id: cartao.emissor,
      installments: credito ? Number($('cartao-parcelas').value || 1) : 1,
      transaction_amount: valor(),
      payer: { email: perfil.email || '', identification: { type: doc.length === 11 ? 'CPF' : 'CNPJ', number: doc } }
    }, botao);
  }

  function semPlataforma(texto) {
    checkout.hidden = true;
    carregando.innerHTML = '';
    $('pagar-etapas').hidden = true;
    const caixa = $('pagar-sem-plataforma');
    if (texto) caixa.querySelector('p').textContent = texto;
    caixa.hidden = false;
    $('linha-pagar-mp').hidden = true;
  }

  async function enviar(form, tipo, dados, botao = form.querySelector('button[type=submit]')) {
    mostrarErro('');
    if (botao.getAttribute('aria-busy') !== 'true') ocupado(botao, true, 'Processando...');
    try {
      const r = await api('checkout', { ...alvo, acao: 'pagar_plataforma', tipo, dados, chave: crypto.randomUUID() });
      ocupado(botao, false);
      mostrarResultado(r);
    } catch (e) {
      ocupado(botao, false);
      if (e.dados && ['cupom_alterado', 'valor_alterado'].includes(e.dados.codigo)) {
        if (e.dados.valor_final != null) cupom.atualizar(e.dados);
        else await recarregarResumo();
        atualizarValor();
        erroForm(form, e.message + ' Confira o total no resumo.');
        return;
      }
      erroForm(form, e.message);
      if (e.status === 409 && e.dados && e.dados.codigo !== 'pagamento_em_analise') await recarregarResumo();
    }
  }

  async function recarregarResumo() {
    try { cupom.atualizar(await api('checkout', { ...alvo, acao: 'resumo' })); atualizarValor(); } catch (_) { /* a mensagem de erro já está na tela */ }
  }

  // Volta para o formulário (outra forma de pagamento ou nova tentativa)
  function mostrarFormulario() {
    if (parar) parar();
    resultado.hidden = true;
    resultado.innerHTML = '';
    checkout.hidden = false;
    $('linha-pagar-mp').hidden = false;
    const atual = document.querySelector('input[name=metodo]:checked');
    escolher(atual ? atual.value : 'pix');
    document.getElementById('titulo-forma').scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  // ===================================================================
  // Resultado: aprovado, Pix, boleto, em análise ou recusado
  // ===================================================================
  function mostrarResultado(r) {
    if (parar) parar();
    checkout.hidden = true;
    $('pagar-sem-plataforma').hidden = true;
    resultado.hidden = false;
    etapa(3);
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
    if (outra) outra.addEventListener('click', () => mostrarFormulario());
  }

  function aprovado(r) {
    etapa(4); // as três etapas concluídas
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
      `<p>${esc(motivoRecusa(r.status_detalhe))}</p><p class="nota">Nada foi cobrado. Você pode tentar de novo com outro cartão ou com Pix.</p>`,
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
