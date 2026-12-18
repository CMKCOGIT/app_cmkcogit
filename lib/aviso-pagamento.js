// Aviso por e-mail para a CMK quando o pagamento de um cliente é CONFIRMADO.
// Chamado por aplicarNoBanco (lib/mercadopago.js) só quando aplicar_pagamento_mp devolve 'pago':
// isso acontece UMA vez por cobrança (o banco trava a confirmação), venha ela do webhook,
// da volta do checkout, do botão "Já paguei" ou da conciliação diária. Repetições
// ('ja_processado') não geram outro e-mail. Melhor esforço: nunca derruba a confirmação.
import { enviarEmail, emailConfigurado } from './email.js';
import { registrarErro } from './http.js';
import { EMAIL_EQUIPE, APP, esc, brl, dataHora, linkWhatsApp, linhaDado, emailComLink, telefoneComLink, layoutEmailEquipe, FONTE } from './email-equipe.js';

const METODOS = { pix: 'Pix', cartao: 'Cartão', boleto: 'Boleto', outro: 'Outro' };
const ORIGENS = { plataforma: 'pagamento feito na página da CMK', reembolso: 'estorno pela plataforma', webhook: 'aviso automático do Mercado Pago', retorno: 'volta do cliente do Mercado Pago', verificacao: 'verificação na plataforma', conciliacao: 'conferência diária' };

/**
 * @param {{ pagamento: object, cliente?: object, solicitacao?: {codigo?:string}|null,
 *           projeto?: {codigo?:string,nome?:string}|null, origem?: string }} d
 */
export function emailPagamentoConfirmado(d) {
  const p = d.pagamento || {};
  const c = d.cliente || {};
  const nome = String(c.nome || '').trim() || 'Cliente sem nome';
  const valor = brl(p.valor);
  const quando = dataHora(p.pago_em || Date.now());
  const metodo = METODOS[p.metodo] || 'Mercado Pago';
  const tipo = p.assinatura_id ? 'Renovação de plano'
    : p.solicitacao_id ? 'Solicitação' + (d.solicitacao && d.solicitacao.codigo ? ' ' + d.solicitacao.codigo : '')
    : p.projeto_id ? 'Funcionalidade extra' : 'Cobrança';
  const comCupom = Boolean(p.cupom_codigo);
  const pct = comCupom ? Number(p.cupom_percentual).toLocaleString('pt-BR') + '%' : '';
  const wpp = linkWhatsApp(c.telefone);
  const projeto = d.projeto && (d.projeto.codigo || d.projeto.nome)
    ? [d.projeto.codigo, d.projeto.nome].filter(Boolean).join(' — ') : null;

  const assunto = `Pagamento confirmado: ${nome} — ${valor}`;
  const texto = [
    `${nome} pagou ${valor}.`,
    '',
    `Quando: ${quando} (horário de Brasília)`,
    `Cobrança: ${p.descricao || '-'}`,
    `Tipo: ${tipo}`,
    ...(comCupom ? [`Valor original: ${brl(p.valor_original)}`, `Cupom ${p.cupom_codigo} (${pct}): − ${brl(p.desconto_valor)}`] : []),
    `Valor pago: ${valor}`,
    `Forma de pagamento: ${metodo}`,
    `Nº no Mercado Pago: ${p.mp_payment_id || '-'}`,
    ...(projeto ? [`Projeto: ${projeto}`] : []),
    `Cliente: ${c.email || '-'} · ${c.telefone || '-'}`,
    `Confirmado por: ${ORIGENS[d.origem] || d.origem || '-'}`,
    '',
    `Ver no painel: ${APP}/admin-pagamentos.html`,
    ...(wpp ? [`WhatsApp do cliente: ${wpp}`] : []),
    '',
    'CMKCOGIT · Pensamos antes de construir.'
  ].join('\n');

  // faixa de destaque com o valor (verde: dinheiro entrou)
  const destaqueHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px;">
                <tr><td style="padding:18px 20px;background:#EAF6EF;border-left:3px solid #1E7F4F;${FONTE}">
                  <span style="display:block;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#1E7F4F;">Valor pago</span>
                  <span style="display:block;margin-top:4px;font-size:30px;font-weight:700;line-height:1.1;color:#121314;">${esc(valor)}</span>
                  <span style="display:block;margin-top:6px;font-size:14px;line-height:1.5;color:#55595E;">${esc(metodo)}${comCupom ? ` · com cupom <strong style="color:#121314;">${esc(p.cupom_codigo)}</strong> (${esc(pct)})` : ''}</span>
                </td></tr>
              </table>`;

  const html = layoutEmailEquipe({
    assunto, previa: `${nome} pagou ${valor} (${metodo}).`,
    sobretitulo: 'Pagamento confirmado', titulo: `${nome} pagou ${valor}`, subtitulo: quando,
    destaqueHtml,
    dadosHtml: [
      linhaDado('Cobrança', esc(p.descricao || '-')),
      linhaDado('Tipo', esc(tipo)),
      comCupom ? linhaDado('Valor original', esc(brl(p.valor_original))) : '',
      comCupom ? linhaDado('Desconto', `Cupom <strong>${esc(p.cupom_codigo)}</strong> (${esc(pct)}): <span style="color:#1E7F4F;">− ${esc(brl(p.desconto_valor))}</span>`) : '',
      linhaDado('Nº no Mercado Pago', esc(p.mp_payment_id || '-')),
      projeto ? linhaDado('Projeto', esc(projeto)) : '',
      linhaDado('Cliente', `${esc(nome)}<br>${emailComLink(c.email)}<br>${telefoneComLink(c.telefone)}`),
      linhaDado('Confirmado por', esc(ORIGENS[d.origem] || d.origem || '-'))
    ].join(''),
    botoes: [{ href: APP + '/admin-pagamentos.html', texto: 'Ver no painel &rarr;' }, wpp && { href: wpp, texto: 'Chamar no WhatsApp', cor: '#1E7F4F' }],
    nota: 'Responder este e-mail escreve direto para o cliente.',
    rodape: 'Aviso automático da plataforma para a equipe: um por pagamento confirmado.'
  });
  return { assunto, texto, html };
}

/** Busca os dados e manda o aviso. Devolve 'enviado' | 'sem_configuracao' | 'erro'. Nunca lança. */
export async function avisarPagamentoConfirmado(db, pagamentoId, origem, env = process.env) {
  try {
    if (!emailConfigurado(env)) return 'sem_configuracao';
    const pagamento = await db.um('pagamentos', { select: '*', id: 'eq.' + pagamentoId });
    if (!pagamento) return 'erro';
    const [cliente, solicitacao, projeto] = await Promise.all([
      db.um('profiles', { select: 'nome,email,telefone', id: 'eq.' + pagamento.cliente_id }),
      pagamento.solicitacao_id ? db.um('solicitacoes', { select: 'codigo', id: 'eq.' + pagamento.solicitacao_id }).catch(() => null) : null,
      pagamento.projeto_id ? db.um('projetos', { select: 'codigo,nome', id: 'eq.' + pagamento.projeto_id }).catch(() => null) : null
    ]);
    const msg = emailPagamentoConfirmado({ pagamento, cliente, solicitacao, projeto, origem });
    const envio = await enviarEmail({ para: EMAIL_EQUIPE, assunto: msg.assunto, texto: msg.texto, html: msg.html, responderPara: cliente && cliente.email }, env);
    if (!envio.enviado) { registrarErro('pagamento:email', 'não enviado: ' + envio.motivo); return 'erro'; }
    return 'enviado';
  } catch (e) {
    registrarErro('pagamento:email', e);
    return 'erro';
  }
}
