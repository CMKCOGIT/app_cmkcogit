// =====================================================================
// reembolso.js — pedido de reembolso do cliente (sql/42, lib/reembolsos.js)
// Usado em Pagamentos (botão "Pedir reembolso" nas cobranças pagas) e na página de
// pagamento (link "Ver como funciona o reembolso"). A política (prazos e motivos) vem do
// servidor: GET /api/reembolso.
// =====================================================================
const Reembolso = (function () {
  let cache = null;

  // { politica, pedidos } do cliente logado (pedidos: mais recentes primeiro)
  async function carregar(forcar = false) {
    if (cache && !forcar) return cache;
    const r = await api('reembolso', null, 'GET');
    cache = { politica: r.politica, pedidos: r.pedidos || [] };
    return cache;
  }

  const STATUS = {
    solicitado: { texto: 'Reembolso solicitado', tom: 'atencao' },
    em_analise: { texto: 'Reembolso em análise', tom: 'atencao' },
    aprovado: { texto: 'Reembolso aprovado', tom: 'ok' },
    estornado: { texto: 'Estornado', tom: 'ok' },
    recusado: { texto: 'Reembolso não aprovado', tom: 'perigo' },
    cancelado: { texto: 'Pedido cancelado', tom: 'neutro' }
  };
  const ABERTOS = ['solicitado', 'em_analise', 'aprovado'];

  function fmtDia(iso) {
    return iso ? new Date(iso + (iso.length === 10 ? 'T12:00:00Z' : '')).toLocaleDateString('pt-BR', iso.length === 10 ? { timeZone: 'UTC' } : {}) : '';
  }
  const prazoEstorno = (politica, metodo) => politica.prazosEstorno[metodo] || politica.prazosEstorno.outro;

  // Os 3 passos do reembolso, com os prazos da política
  function passosHtml(politica, metodo) {
    const estorno = metodo ? `<p>${esc(prazoEstorno(politica, metodo))}</p>`
      : `<ul>${['pix', 'cartao', 'boleto'].map((m) => `<li>${esc(politica.prazosEstorno[m])}</li>`).join('')}</ul>`;
    return `<ol class="reembolso-passos">
      <li><strong>Você envia o pedido</strong><p>Conte o motivo. Você recebe um protocolo e acompanha tudo aqui em Pagamentos.</p></li>
      <li><strong>A CMK analisa em até ${politica.prazoRespostaDiasUteis} dias úteis</strong><p>Você recebe a resposta no sino da plataforma e por e-mail.</p></li>
      <li><strong>Se estiver tudo certo, o dinheiro volta</strong><p>O estorno é feito pelo Mercado Pago na mesma forma de pagamento usada.</p>${estorno}</li>
    </ol>`;
  }

  function dialogo(html, rotulo) {
    const voltaFoco = document.activeElement;
    const dlg = document.createElement('dialog');
    dlg.className = 'confirmacao reembolso-dialogo';
    dlg.setAttribute('aria-labelledby', rotulo);
    dlg.innerHTML = html;
    document.body.appendChild(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.querySelectorAll('[data-fechar], [data-voltar]').forEach((b) => b.addEventListener('click', () => dlg.close()));
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (voltaFoco && typeof voltaFoco.focus === 'function' && document.contains(voltaFoco)) voltaFoco.focus();
    });
    dlg.showModal();
    return dlg;
  }

  // Só explica (página de pagamento)
  async function mostrarPolitica() {
    let politica;
    try { politica = (await carregar()).politica; } catch (e) { toast(e.message, 'erro'); return; }
    const dlg = dialogo(`
      <header><h2 id="reembolso-politica-titulo">Como funciona o reembolso</h2>
        <button type="button" data-fechar aria-label="Fechar">${icone('fechar')}</button></header>
      <div class="gaveta-corpo">
        <p>Depois de pago, você pode pedir o reembolso em <strong>Pagamentos</strong>, no botão "Pedir reembolso" da cobrança, em até ${politica.prazoPedidoDias} dias.</p>
        ${passosHtml(politica)}
      </div>
      <footer class="gaveta-rodape gaveta-rodape-um"><button type="button" data-primario data-voltar>Entendi</button></footer>`, 'reembolso-politica-titulo');
    dlg.querySelector('[data-voltar]').focus();
  }

  /**
   * Pedido de reembolso de uma cobrança paga.
   * @param {{ id: string, descricao: string, valor: number, metodo?: string, pago_em?: string }} pag
   * @returns {Promise<object|null>} o pedido criado, ou null se o cliente fechou
   */
  async function pedir(pag) {
    const { politica } = await carregar();
    return new Promise((resolver) => {
      let criado = null;
      const dlg = dialogo(`
        <header><h2 id="reembolso-titulo">Pedir reembolso</h2>
          <button type="button" data-fechar aria-label="Fechar">${icone('fechar')}</button></header>
        <form class="gaveta-corpo reembolso-form" novalidate>
          <div class="reembolso-cobranca">
            <span><strong>${esc(pag.descricao)}</strong><small>Pago${pag.pago_em ? ' em ' + fmtData(pag.pago_em) : ''}${pag.metodo ? ' · ' + esc(rotulo('metodo', pag.metodo)) : ''}</small></span>
            <span class="num">${brl(pag.valor)}</span>
          </div>
          <fieldset class="reembolso-motivos">
            <legend>Por que você quer o reembolso?</legend>
            ${politica.motivos.map((m, i) => `<label><input type="radio" name="motivo" value="${esc(m.id)}"${i === 0 ? ' required' : ''}> ${esc(m.rotulo)}</label>`).join('')}
          </fieldset>
          <p class="campo">
            <label for="reembolso-detalhes">Conte um pouco mais <small data-opcional>(opcional)</small></label>
            <textarea id="reembolso-detalhes" name="detalhes" maxlength="2000" rows="3" placeholder="Ex.: o que aconteceu e o que você esperava."></textarea>
          </p>
          <details class="reembolso-como" open>
            <summary>O que acontece depois</summary>
            ${passosHtml(politica, pag.metodo)}
          </details>
          <p class="etapa-pag-msg" data-msg role="alert"></p>
        </form>
        <footer class="gaveta-rodape">
          <button type="button" data-voltar>Voltar</button>
          <button type="button" data-primario data-enviar>${icone('enviado')} Enviar pedido</button>
        </footer>`, 'reembolso-titulo');

      const form = dlg.querySelector('form');
      const msg = dlg.querySelector('[data-msg]');
      const detalhes = dlg.querySelector('#reembolso-detalhes');
      form.addEventListener('change', () => {
        const outro = form.motivo.value === 'outro';
        dlg.querySelector('[data-opcional]').textContent = outro ? '(obrigatório)' : '(opcional)';
        detalhes.required = outro;
      });
      form.addEventListener('submit', (e) => { e.preventDefault(); enviar(); });
      dlg.querySelector('[data-enviar]').addEventListener('click', enviar);

      async function enviar() {
        msg.textContent = '';
        const motivo = form.motivo.value;
        if (!motivo) { msg.textContent = 'Escolha o motivo do reembolso.'; form.querySelector('input[name=motivo]').focus(); return; }
        if (motivo === 'outro' && detalhes.value.trim().length < 10) { msg.textContent = 'Conte em poucas palavras por que você quer o reembolso.'; detalhes.focus(); return; }
        const btn = dlg.querySelector('[data-enviar]');
        ocupado(btn, true, 'Enviando...');
        try {
          const r = await api('reembolso', { acao: 'solicitar', pagamento_id: pag.id, motivo, detalhes: detalhes.value.trim() });
          criado = r.pedido;
          cache = null;
          mostrarEnviado(dlg, r.pedido, politica);
        } catch (e) {
          ocupado(btn, false);
          msg.textContent = e.message;
        }
      }
      dlg.addEventListener('close', () => resolver(criado));
      form.querySelector('input[name=motivo]').focus();
    });
  }

  // Confirmação dentro do mesmo diálogo: protocolo e prazos
  function mostrarEnviado(dlg, pedido, politica) {
    dlg.querySelector('h2').textContent = 'Pedido enviado';
    dlg.querySelector('form').outerHTML = `<div class="gaveta-corpo reembolso-enviado">
        <p class="reembolso-ok">${icone('ok')}<span>Recebemos seu pedido. Protocolo <strong>${esc(pedido.codigo)}</strong>.</span></p>
        <dl class="etapa-pag-valores">
          <div><dt>Valor</dt><dd>${brl(pedido.valor)}</dd></div>
          <div><dt>Resposta da CMK até</dt><dd>${esc(fmtDia(pedido.responder_ate))}</dd></div>
        </dl>
        <p><strong>Se o reembolso for aprovado:</strong> ${esc(prazoEstorno(politica, pedido.metodo))}</p>
        <p class="nota">Você é avisado no sino e por e-mail. Até a análise começar, dá para cancelar o pedido em Pagamentos.</p>
      </div>`;
    dlg.querySelector('footer').outerHTML = '<footer class="gaveta-rodape gaveta-rodape-um"><button type="button" data-primario data-ok>Entendi</button></footer>';
    const ok = dlg.querySelector('[data-ok]');
    ok.addEventListener('click', () => dlg.close());
    ok.focus();
  }

  // Detalhe de um pedido (cliente): situação, prazos, resposta e "cancelar pedido"
  async function verPedido(pedido) {
    const { politica } = await carregar();
    return new Promise((resolver) => {
      let mudou = false;
      const st = STATUS[pedido.status] || { texto: pedido.status, tom: 'neutro' };
      const aberto = ['solicitado', 'em_analise'].includes(pedido.status);
      const linhas = [
        ['Protocolo', esc(pedido.codigo)],
        ['Situação', `<span data-etiqueta="${st.tom}">${esc(st.texto)}</span>`],
        ['Valor', brl(pedido.valor)],
        ['Motivo', esc(pedido.motivo_rotulo)],
        ['Pedido em', fmtDataHora(pedido.created_at)],
        aberto ? ['Resposta da CMK até', esc(fmtDia(pedido.responder_ate))] : null,
        pedido.estornado_em ? ['Estornado em', fmtDataHora(pedido.estornado_em)] : null
      ].filter(Boolean);
      const dlg = dialogo(`
        <header><h2 id="reembolso-ver-titulo">Pedido de reembolso</h2>
          <button type="button" data-fechar aria-label="Fechar">${icone('fechar')}</button></header>
        <div class="gaveta-corpo">
          <dl class="etapa-pag-valores">${linhas.map(([t, d]) => `<div><dt>${t}</dt><dd>${d}</dd></div>`).join('')}</dl>
          ${pedido.detalhes ? `<p><strong>Você escreveu:</strong> ${esc(pedido.detalhes)}</p>` : ''}
          ${pedido.resposta ? `<p class="reembolso-resposta"><strong>Resposta da CMK:</strong> ${esc(pedido.resposta)}</p>` : ''}
          ${['aprovado', 'estornado'].includes(pedido.status) ? `<p><strong>Quando o dinheiro volta:</strong> ${esc(prazoEstorno(politica, pedido.metodo))}</p>` : ''}
          ${aberto ? passosHtml(politica, pedido.metodo) : ''}
          <p class="etapa-pag-msg" data-msg role="alert"></p>
        </div>
        <footer class="gaveta-rodape${aberto ? '' : ' gaveta-rodape-um'}">
          ${aberto ? `<button type="button" data-cancelar-pedido data-cancelar>${icone('cancelado')} Cancelar pedido</button>` : ''}
          <button type="button" data-primario data-voltar>Fechar</button>
        </footer>`, 'reembolso-ver-titulo');
      const btn = dlg.querySelector('[data-cancelar-pedido]');
      if (btn) btn.addEventListener('click', async () => {
        if (!window.confirm('Cancelar o pedido de reembolso ' + pedido.codigo + '?')) return;
        ocupado(btn, true, 'Cancelando...');
        try {
          await api('reembolso', { acao: 'cancelar', reembolso_id: pedido.id });
          cache = null;
          mudou = true;
          toast('Pedido de reembolso cancelado.');
          dlg.close();
        } catch (e) {
          ocupado(btn, false);
          dlg.querySelector('[data-msg]').textContent = e.message;
        }
      });
      dlg.addEventListener('close', () => resolver(mudou));
    });
  }

  return { carregar, pedir, verPedido, mostrarPolitica, STATUS, ABERTOS, fmtDia };
})();
