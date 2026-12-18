// Reembolso (sql/42_reembolsos.sql) — política, regras e a rota /api/reembolso.
// (vercel.json reescreve /api/reembolso -> /api/verificar-pagamento?rota=reembolso: o plano
// Hobby da Vercel aceita só 12 arquivos em api/.)
//
//   GET                                         -> { ok, politica, pedidos }  (pedidos do próprio cliente)
//   POST { acao: 'solicitar', pagamento_id, motivo, detalhes }   cliente pede o reembolso
//   POST { acao: 'cancelar', reembolso_id }                      cliente desiste do pedido
//   POST { acao: 'analisar', reembolso_id }                      admin: "em análise"
//   POST { acao: 'recusar', reembolso_id, resposta }             admin: recusa com a explicação
//   POST { acao: 'aprovar', reembolso_id, resposta? }            admin: estorna no Mercado Pago
//
// O valor do estorno é sempre o valor TOTAL pago na cobrança (estorno parcial: no painel do
// Mercado Pago). Quem grava é só o servidor; o banco avisa cliente e equipe no sino.
import { criarDb } from './supabase.js';
import { json, erro, lerCorpo, exigirUsuario, exigirCadastroCompleto, registrarErro, UUID } from './http.js';
import { estornarPagamento, buscarPagamento, aplicarNoBanco, ErroPagamento } from './mercadopago.js';
import { enviarEmail, emailConfigurado } from './email.js';
import { EMAIL_EQUIPE, APP, esc, brl, dataHora, linhaDado, emailComLink, telefoneComLink, layoutEmailEquipe } from './email-equipe.js';

// ---------------------------------------------------------------------
// POLÍTICA DE REEMBOLSO — ajuste aqui (a tela do cliente lê daqui pelo GET)
// ---------------------------------------------------------------------
export const POLITICA = Object.freeze({
  // a CMK responde o pedido em até N dias úteis
  prazoRespostaDiasUteis: 5,
  // o Mercado Pago só estorna até 180 dias depois da aprovação do pagamento
  prazoPedidoDias: 180,
  // depois de aprovado pela CMK: quando o dinheiro volta, por forma de pagamento
  // (prazos do Mercado Pago e dos bancos; a CMK não controla depois do estorno feito)
  prazosEstorno: {
    pix: 'Pix: o valor volta para a conta que fez o Pix, normalmente no mesmo dia (até 1 dia útil).',
    cartao: 'Cartão de crédito: o estorno aparece na fatura em até 2 faturas, conforme o banco do cartão. Cartão de débito: volta para a conta em até 10 dias úteis.',
    boleto: 'Boleto: o valor volta para a conta do Mercado Pago de quem pagou, em até 2 dias úteis (o Mercado Pago orienta o resgate para quem não tem conta).',
    outro: 'Saldo do Mercado Pago: o valor volta para a conta do Mercado Pago de quem pagou, em até 2 dias úteis.'
  },
  motivos: [
    { id: 'desistencia', rotulo: 'Desisti da compra' },
    { id: 'nao_atendeu', rotulo: 'O serviço não atendeu o que foi combinado' },
    { id: 'atraso', rotulo: 'Atraso na entrega' },
    { id: 'cobranca_duplicada', rotulo: 'Paguei duas vezes (cobrança duplicada)' },
    { id: 'valor_errado', rotulo: 'Fui cobrado com o valor errado' },
    { id: 'outro', rotulo: 'Outro motivo' }
  ]
});

const MOTIVOS = POLITICA.motivos.map((m) => m.id);
const ABERTOS = ['solicitado', 'em_analise', 'aprovado'];
const DIA = 86400_000;

export class ErroReembolso extends Error {
  constructor(status, mensagem, codigo) { super(mensagem); this.status = status; this.codigo = codigo; }
}

const limpar = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max) : '');
export const rotuloMotivo = (id) => (POLITICA.motivos.find((m) => m.id === id) || {}).rotulo || id;

// Data de hoje em Brasília (AAAA-MM-DD) + N dias úteis (seg-sex), igual a somar_dias_uteis do banco
export function somarDiasUteis(inicioIso, dias) {
  const d = new Date(inicioIso + 'T12:00:00Z');
  let falta = Math.max(dias, 1);
  while (falta > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) falta--;
  }
  return d.toISOString().slice(0, 10);
}
export function hojeBrasilia(agora = Date.now()) {
  return new Date(agora - 3 * 3600_000).toISOString().slice(0, 10);
}

/**
 * A cobrança pode receber pedido de reembolso? Devolve null (pode) ou a explicação.
 * @param {object} pag linha de pagamentos  @param {number} agora
 */
export function motivoParaNaoPedir(pag, agora = Date.now()) {
  if (!pag) return 'Cobrança não encontrada.';
  if (pag.status === 'reembolsado') return 'Esta cobrança já foi reembolsada.';
  if (pag.status !== 'pago') return 'Só dá para pedir reembolso de uma cobrança paga.';
  if (!pag.mp_payment_id) return 'Este pagamento não foi feito pelo Mercado Pago. Fale com a equipe pelas Mensagens para combinar a devolução.';
  const pagoEm = Date.parse(pag.pago_em || pag.created_at || '');
  if (pagoEm && agora - pagoEm > POLITICA.prazoPedidoDias * DIA) {
    return `O prazo para estorno pelo Mercado Pago (${POLITICA.prazoPedidoDias} dias depois do pagamento) terminou. Fale com a equipe pelas Mensagens.`;
  }
  return null;
}

// Confere o que o cliente mandou. Devolve { motivo, detalhes } ou lança ErroReembolso.
export function validarPedido(corpo) {
  const motivo = String((corpo && corpo.motivo) || '');
  if (!MOTIVOS.includes(motivo)) throw new ErroReembolso(400, 'Escolha o motivo do reembolso.', 'motivo_invalido');
  const detalhes = limpar(corpo.detalhes, 2000);
  if (motivo === 'outro' && detalhes.length < 10) {
    throw new ErroReembolso(400, 'Conte em poucas palavras por que você quer o reembolso.', 'detalhes_curtos');
  }
  return { motivo, detalhes: detalhes || null };
}

// O que o cliente vê de cada pedido
function publico(r) {
  return {
    id: r.id, codigo: r.codigo, pagamento_id: r.pagamento_id, valor: Number(r.valor), metodo: r.metodo,
    motivo: r.motivo, motivo_rotulo: rotuloMotivo(r.motivo), detalhes: r.detalhes, status: r.status,
    responder_ate: r.responder_ate, resposta: r.resposta, analisado_em: r.analisado_em,
    estornado_em: r.estornado_em, cancelado_em: r.cancelado_em, created_at: r.created_at
  };
}

// ---------------------------------------------------------------------
// Ações
// ---------------------------------------------------------------------
export async function solicitar(db, usuario, corpo, agora = Date.now()) {
  if (typeof corpo.pagamento_id !== 'string' || !UUID.test(corpo.pagamento_id)) throw new ErroReembolso(400, 'Cobrança inválida.', 'cobranca_invalida');
  const pedido = validarPedido(corpo);
  const pag = await db.um('pagamentos', { select: '*', id: 'eq.' + corpo.pagamento_id, cliente_id: 'eq.' + usuario.id });
  const impedimento = motivoParaNaoPedir(pag, agora);
  if (impedimento) throw new ErroReembolso(pag ? 409 : 404, impedimento, 'nao_pode');

  const aberto = await db.um('reembolsos', { select: '*', pagamento_id: 'eq.' + pag.id, status: 'in.(' + ABERTOS.join(',') + ')' });
  if (aberto) throw new ErroReembolso(409, `Já existe um pedido de reembolso em aberto para esta cobrança (${aberto.codigo}).`, 'ja_existe');

  let novo;
  try {
    novo = await db.inserir('reembolsos', {
      pagamento_id: pag.id, cliente_id: usuario.id, valor: pag.valor, metodo: pag.metodo || null,
      motivo: pedido.motivo, detalhes: pedido.detalhes,
      responder_ate: somarDiasUteis(hojeBrasilia(agora), POLITICA.prazoRespostaDiasUteis)
    });
  } catch (e) {
    if (e.status === 409 || e.code === '23505') throw new ErroReembolso(409, 'Já existe um pedido de reembolso em aberto para esta cobrança.', 'ja_existe');
    throw e;
  }
  await avisarEquipe(db, novo, pag, usuario);
  return publico(novo);
}

async function lerPedido(db, id, filtroExtra = {}) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new ErroReembolso(400, 'Pedido inválido.', 'pedido_invalido');
  const r = await db.um('reembolsos', { select: '*', id: 'eq.' + id, ...filtroExtra });
  if (!r) throw new ErroReembolso(404, 'Pedido de reembolso não encontrado.', 'nao_encontrado');
  return r;
}

// muda o status só se ele ainda for o que foi lido (dois cliques / duas pessoas não atropelam)
async function mudar(db, r, campos) {
  const novo = await db.atualizar('reembolsos', { id: 'eq.' + r.id, status: 'eq.' + r.status }, campos);
  if (!novo) throw new ErroReembolso(409, 'O pedido mudou enquanto você salvava. Atualize a página.', 'pedido_mudou');
  return novo;
}

export async function cancelar(db, usuario, corpo) {
  const r = await lerPedido(db, corpo.reembolso_id, { cliente_id: 'eq.' + usuario.id });
  if (!['solicitado', 'em_analise'].includes(r.status)) throw new ErroReembolso(409, 'Este pedido não pode mais ser cancelado.', 'nao_pode');
  return publico(await mudar(db, r, { status: 'cancelado', cancelado_em: new Date().toISOString() }));
}

export async function analisar(db, admin, corpo) {
  const r = await lerPedido(db, corpo.reembolso_id);
  if (r.status !== 'solicitado') throw new ErroReembolso(409, 'Só pedidos novos passam para "em análise".', 'nao_pode');
  return mudar(db, r, { status: 'em_analise', analisado_por: admin.id, analisado_em: new Date().toISOString() });
}

export async function recusar(db, admin, corpo) {
  const r = await lerPedido(db, corpo.reembolso_id);
  if (!['solicitado', 'em_analise'].includes(r.status)) throw new ErroReembolso(409, 'Este pedido já foi decidido.', 'nao_pode');
  const resposta = limpar(corpo.resposta, 1000);
  if (resposta.length < 10) throw new ErroReembolso(400, 'Explique ao cliente por que o reembolso não foi aprovado.', 'resposta_curta');
  const novo = await mudar(db, r, { status: 'recusado', resposta, analisado_por: admin.id, analisado_em: new Date().toISOString() });
  await avisarCliente(db, novo);
  return novo;
}

// Aprova e estorna o valor total no Mercado Pago.
export async function aprovar(db, admin, corpo) {
  const r = await lerPedido(db, corpo.reembolso_id);
  if (!['solicitado', 'em_analise'].includes(r.status)) throw new ErroReembolso(409, 'Este pedido já foi decidido.', 'nao_pode');
  const pag = await db.um('pagamentos', { select: '*', id: 'eq.' + r.pagamento_id });
  if (!pag || pag.status !== 'pago' || !pag.mp_payment_id) {
    throw new ErroReembolso(409, 'A cobrança não está paga pelo Mercado Pago (talvez já tenha sido estornada). Confira em Pagamentos.', 'cobranca_nao_paga');
  }

  // a mesma chave para o mesmo pedido: repetir o clique não estorna duas vezes
  const estorno = await estornarPagamento(pag.mp_payment_id, 'cmk-ref-' + r.id);
  const mp = await buscarPagamento(pag.mp_payment_id).catch(() => null);
  const devolvido = Boolean(mp && mp.status === 'refunded');
  const agora = new Date().toISOString();
  const novo = await mudar(db, r, {
    status: devolvido ? 'estornado' : 'aprovado',
    resposta: limpar(corpo.resposta, 1000) || null,
    analisado_por: admin.id, analisado_em: agora,
    mp_refund_id: estorno && estorno.id != null ? String(estorno.id) : null,
    estornado_em: devolvido ? agora : null
  });
  // cobrança vira "reembolsado" (e o projeto/funcionalidade também), pelo mesmo caminho do webhook
  if (devolvido) await aplicarNoBanco(db, pag.id, mp, 'reembolso');
  await avisarCliente(db, novo);
  return novo;
}

// ---------------------------------------------------------------------
// E-mails (melhor esforço: nunca derrubam a ação)
// ---------------------------------------------------------------------
async function avisarEquipe(db, r, pag, usuario, env = process.env) {
  if (!emailConfigurado(env)) return;
  try {
    const c = (await db.um('profiles', { select: 'nome,email,telefone', id: 'eq.' + usuario.id })) || {};
    const nome = String(c.nome || '').trim() || 'Cliente';
    const prazo = new Date(r.responder_ate + 'T12:00:00Z').toLocaleDateString('pt-BR', { timeZone: 'UTC' });
    const assunto = `Pedido de reembolso ${r.codigo}: ${nome} — ${brl(r.valor)}`;
    const html = layoutEmailEquipe({
      assunto, previa: `${nome} pediu reembolso de ${brl(r.valor)}. Responder até ${prazo}.`,
      sobretitulo: 'Pedido de reembolso', titulo: `${nome} pediu reembolso de ${brl(r.valor)}`, subtitulo: dataHora(r.created_at || Date.now()),
      dadosHtml: [
        linhaDado('Protocolo', esc(r.codigo)),
        linhaDado('Cobrança', esc(pag.descricao || '-')),
        linhaDado('Motivo', esc(rotuloMotivo(r.motivo))),
        linhaDado('Detalhes', esc(r.detalhes || '-')),
        linhaDado('Responder até', `<strong>${esc(prazo)}</strong>`),
        linhaDado('Nº no Mercado Pago', esc(pag.mp_payment_id || '-')),
        linhaDado('Cliente', `${esc(nome)}<br>${emailComLink(c.email)}<br>${telefoneComLink(c.telefone)}`)
      ].join(''),
      botoes: [{ href: APP + '/admin-pagamentos.html?ver=reembolsos', texto: 'Analisar no painel &rarr;' }],
      nota: 'Responder este e-mail escreve direto para o cliente.',
      rodape: 'Aviso automático da plataforma para a equipe: um por pedido de reembolso.'
    });
    const texto = `${nome} pediu reembolso (${r.codigo}) de ${brl(r.valor)}.\nCobrança: ${pag.descricao}\nMotivo: ${rotuloMotivo(r.motivo)}\nDetalhes: ${r.detalhes || '-'}\nResponder até: ${prazo}\n\nAnalisar: ${APP}/admin-pagamentos.html?ver=reembolsos`;
    await enviarEmail({ para: EMAIL_EQUIPE, assunto, texto, html, responderPara: c.email }, env);
  } catch (e) {
    registrarErro('reembolso:email-equipe', e);
  }
}

async function avisarCliente(db, r, env = process.env) {
  if (!emailConfigurado(env)) return;
  try {
    const c = await db.um('profiles', { select: 'nome,email', id: 'eq.' + r.cliente_id });
    if (!c || !c.email) return;
    const primeiro = String(c.nome || '').trim().split(/\s+/)[0] || '';
    const recusado = r.status === 'recusado';
    const prazo = POLITICA.prazosEstorno[r.metodo] || POLITICA.prazosEstorno.outro;
    const titulo = recusado ? 'Seu pedido de reembolso não foi aprovado' : r.status === 'estornado' ? 'Estorno feito: seu dinheiro está voltando' : 'Reembolso aprovado';
    const assunto = `${titulo} (${r.codigo})`;
    const corpo = recusado
      ? `Resposta da equipe: ${r.resposta || '-'}`
      : `O Mercado Pago está devolvendo ${brl(r.valor)} para a forma de pagamento usada. ${prazo}`;
    const html = layoutEmailEquipe({
      assunto, previa: corpo, sobretitulo: 'Reembolso ' + r.codigo, titulo: (primeiro ? primeiro + ', ' : '') + titulo.charAt(0).toLowerCase() + titulo.slice(1),
      dadosHtml: [
        linhaDado('Valor', esc(brl(r.valor))),
        linhaDado(recusado ? 'Resposta da CMK' : 'Quando o dinheiro volta', esc(recusado ? r.resposta || '-' : prazo)),
        !recusado && r.resposta ? linhaDado('Mensagem da CMK', esc(r.resposta)) : ''
      ].join(''),
      botoes: [{ href: APP + '/pagamentos.html?reembolso=' + r.id, texto: 'Ver na plataforma &rarr;' }],
      nota: 'Dúvidas? Responda pelas Mensagens da plataforma.',
      rodape: 'Aviso automático da plataforma.'
    });
    await enviarEmail({ para: c.email, assunto, texto: `${titulo}.\n\n${corpo}\n\nAcompanhe em ${APP}/pagamentos.html`, html, responderPara: EMAIL_EQUIPE }, env);
  } catch (e) {
    registrarErro('reembolso:email-cliente', e);
  }
}

// ---------------------------------------------------------------------
// Rota
// ---------------------------------------------------------------------
export default async function rotaReembolso(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return erro(res, 405, 'Método não permitido.');
  let db;
  try { db = criarDb(); } catch (e) { registrarErro('reembolso:config', e); return erro(res, 500, 'Indisponível no momento.'); }

  const usuario = await exigirUsuario(req, res, db);
  if (!usuario) return;
  const perfil = await exigirCadastroCompleto(usuario, res, db);
  if (!perfil) return;
  const admin = perfil.role === 'admin';

  try {
    if (req.method === 'GET') {
      const pedidos = admin ? [] : await db.select('reembolsos', { select: '*', cliente_id: 'eq.' + usuario.id, order: 'created_at.desc', limit: '100' });
      return json(res, 200, { ok: true, politica: POLITICA, pedidos: pedidos.map(publico) });
    }

    let corpo;
    try { corpo = await lerCorpo(req, 6000); } catch { return erro(res, 400, 'Requisição inválida.'); }
    const acao = corpo.acao;
    if (['solicitar', 'cancelar'].includes(acao)) {
      if (admin) return json(res, 403, { ok: false, codigo: 'somente_cliente', erro: 'O pedido de reembolso é feito pelo cliente.' });
      const pedido = acao === 'solicitar' ? await solicitar(db, usuario, corpo) : await cancelar(db, usuario, corpo);
      return json(res, acao === 'solicitar' ? 201 : 200, { ok: true, pedido, politica: POLITICA });
    }
    if (['analisar', 'recusar', 'aprovar'].includes(acao)) {
      if (!admin) return erro(res, 403, 'Somente a equipe da CMK decide reembolsos.');
      const fn = { analisar, recusar, aprovar }[acao];
      const pedido = await fn(db, usuario, corpo);
      return json(res, 200, { ok: true, pedido: publico(pedido) });
    }
    return erro(res, 400, 'Ação inválida.');
  } catch (e) {
    if (e instanceof ErroReembolso || e instanceof ErroPagamento) return json(res, e.status, { ok: false, codigo: e.codigo, erro: e.message });
    registrarErro('reembolso', e);
    return erro(res, 502, 'Não foi possível concluir agora. Tente novamente em instantes.');
  }
}
