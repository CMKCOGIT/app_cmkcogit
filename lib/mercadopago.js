// Integração com o Mercado Pago (Checkout Pro) via API REST, sem SDK.
// Documentação: https://www.mercadopago.com.br/developers/pt/docs/checkout-pro
import crypto from 'node:crypto';
import { notificarCompraOferta } from './notificacoes.js';
import { avisarPagamentoConfirmado } from './aviso-pagamento.js';
import { registrarErro } from './http.js';

const API = 'https://api.mercadopago.com';

function tokenMp(env = process.env) {
  const t = env.MP_ACCESS_TOKEN;
  if (!t) throw new Error('MP_ACCESS_TOKEN não configurado.');
  return t;
}

async function chamar(caminho, { method = 'GET', body, env, idempotencia } = {}) {
  const headers = { Authorization: 'Bearer ' + tokenMp(env), Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencia) headers['X-Idempotency-Key'] = idempotencia;
  const r = await fetch(API + caminho, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const dados = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, dados };
}

export async function criarPreferencia(preferencia, env = process.env) {
  const r = await chamar('/checkout/preferences', { method: 'POST', body: preferencia, env });
  if (!r.ok || !r.dados.id) {
    const e = new Error('Mercado Pago recusou a preferência (' + r.status + '): ' + (r.dados.message || ''));
    e.status = r.status;
    throw e;
  }
  return r.dados;
}

// Com as credenciais de produção da CONTA DE TESTE (recomendado pelo Mercado Pago)
// o link é o init_point normal. Credenciais antigas "TEST-..." usam o sandbox_init_point.
export function linkDaPreferencia(pref, env = process.env) {
  const teste = String(env.MP_ACCESS_TOKEN || '').startsWith('TEST-');
  return teste ? pref.sandbox_init_point || pref.init_point : pref.init_point;
}

export async function buscarPagamento(id, env = process.env) {
  if (!/^\d{1,30}$/.test(String(id))) return null;
  const r = await chamar('/v1/payments/' + id, { env });
  if (r.status === 404) return null;
  if (!r.ok) {
    const e = new Error('Mercado Pago indisponível (' + r.status + ')');
    e.status = r.status;
    throw e;
  }
  return r.dados;
}

// Todos os pagamentos do Mercado Pago ligados a uma cobrança nossa (external_reference = pagamentos.id)
export async function buscarPorReferencia(ref, env = process.env) {
  const q = new URLSearchParams({ external_reference: ref, sort: 'date_created', criteria: 'desc', limit: '20' });
  const r = await chamar('/v1/payments/search?' + q, { env });
  if (!r.ok) {
    const e = new Error('Mercado Pago indisponível (' + r.status + ')');
    e.status = r.status;
    throw e;
  }
  return Array.isArray(r.dados.results) ? r.dados.results : [];
}

// Escolhe, entre várias tentativas, a que importa: aprovada > estornada > mais recente
export function tentativaRelevante(lista) {
  if (!lista.length) return null;
  return lista.find((p) => p.status === 'approved')
    || lista.find((p) => p.status === 'refunded' || p.status === 'charged_back')
    || lista[0];
}

export function metodoDe(p) {
  if (p.payment_method_id === 'pix') return 'pix';
  switch (p.payment_type_id) {
    case 'credit_card': case 'debit_card': case 'prepaid_card': return 'cartao';
    case 'ticket': return 'boleto';
    case 'bank_transfer': return 'pix';
    default: return 'outro';
  }
}

// Valida o cabeçalho x-signature do webhook.
// Modelo do Mercado Pago: "id:[data.id];request-id:[x-request-id];ts:[ts];" (HMAC-SHA256, hex)
export function assinaturaValida({ segredo, xSignature, xRequestId, dataId }) {
  if (!segredo || !xSignature) return false;
  const partes = {};
  for (const p of String(xSignature).split(',')) {
    const i = p.indexOf('=');
    if (i > 0) partes[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  if (!partes.ts || !partes.v1) return false;
  const id = /^[a-z0-9]+$/i.test(dataId || '') ? String(dataId).toLowerCase() : dataId;
  let manifesto = '';
  if (id) manifesto += 'id:' + id + ';';
  if (xRequestId) manifesto += 'request-id:' + xRequestId + ';';
  manifesto += 'ts:' + partes.ts + ';';
  const esperado = crypto.createHmac('sha256', segredo).update(manifesto).digest('hex');
  const a = Buffer.from(esperado);
  const b = Buffer.from(String(partes.v1));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Leva o resultado consultado no Mercado Pago para o banco (função SQL aplicar_pagamento_mp).
// Pagamento confirmado agora: avisa a compra de oferta (regras em lib/notificacoes.config.js).
export async function aplicarNoBanco(db, pagamentoId, mp, origem) {
  const resultado = await db.rpc('aplicar_pagamento_mp', {
    p_pagamento_id: pagamentoId,
    p_mp_payment_id: String(mp.id),
    p_status: String(mp.status || ''),
    p_status_detalhe: mp.status_detail ? String(mp.status_detail).slice(0, 120) : null,
    p_metodo: metodoDe(mp),
    p_valor: mp.transaction_amount == null ? null : Number(mp.transaction_amount),
    p_moeda: mp.currency_id || null,
    p_pago_em: mp.date_approved || null,
    p_origem: origem
  });
  if (resultado === 'pago') {
    await notificarCompraOferta(db, pagamentoId);
    // e-mail para contato@cmkcogit.com.br (uma vez: só a confirmação que virou 'pago' chega aqui)
    await avisarPagamentoConfirmado(db, pagamentoId, origem);
  }
  return resultado;
}

// ---------------------------------------------------------------------
// Renovação automática no cartão: assinatura do Mercado Pago sem plano
// associado (POST /preapproval, status "pending"). O cliente cadastra o
// cartão no link (init_point); depois o Mercado Pago cobra sozinho.
// https://www.mercadopago.com.br/developers/pt/docs/subscriptions
// ---------------------------------------------------------------------
export async function criarAssinaturaMp({ referencia, motivo, email, valor, plano, inicio, voltarPara }, env = process.env) {
  const corpo = {
    reason: String(motivo).slice(0, 120),
    external_reference: referencia,
    payer_email: email,
    auto_recurring: {
      frequency: plano === 'anual' ? 12 : 1,
      frequency_type: 'months',
      start_date: inicio.toISOString(),
      transaction_amount: Number(valor),
      currency_id: 'BRL'
    },
    back_url: voltarPara,
    status: 'pending'
  };
  const r = await chamar('/preapproval', { method: 'POST', body: corpo, env, idempotencia: 'cmk-pre-' + referencia + '-' + inicio.toISOString().slice(0, 10) });
  if (!r.ok || !r.dados.id) {
    const e = new Error('Mercado Pago recusou a assinatura (' + r.status + '): ' + (r.dados.message || ''));
    e.status = r.status;
    throw e;
  }
  return r.dados;
}

export async function buscarAssinaturaMp(id, env = process.env) {
  const r = await chamar('/preapproval/' + encodeURIComponent(id), { env });
  if (!r.ok) {
    const e = new Error('Assinatura não encontrada no Mercado Pago (' + r.status + ')');
    e.status = r.status;
    throw e;
  }
  return r.dados;
}

export async function cancelarAssinaturaMp(id, env = process.env) {
  const r = await chamar('/preapproval/' + encodeURIComponent(id), { method: 'PUT', body: { status: 'cancelled' }, env });
  // já cancelada lá também serve
  if (!r.ok && r.status !== 404) throw new Error('Não foi possível cancelar no Mercado Pago (' + r.status + ')');
  return r.dados;
}

// Números dos pagamentos que o cartão já fez nesta assinatura, do mais antigo para o mais novo.
// Só devolve se a lista bate com o total cobrado (senão null): o banco liga cada número à sua renovação.
export async function pagamentosDaAssinaturaMp(preapprovalId, total, env = process.env) {
  if (!(total > 0)) return null;
  const r = await chamar('/authorized_payments/search?' + new URLSearchParams({ preapproval_id: preapprovalId, limit: '100' }), { env });
  if (!r.ok || !Array.isArray(r.dados.results)) return null;
  const feitos = r.dados.results
    .filter((x) => x && x.payment && x.payment.id && ['approved', 'refunded', 'charged_back'].includes(x.payment.status))
    .sort((a, b) => Date.parse(a.debit_date || a.date_created || 0) - Date.parse(b.debit_date || b.date_created || 0))
    .map((x) => String(x.payment.id));
  return feitos.length === total ? feitos : null;
}

// Estado que importa da assinatura: status e quantas cobranças o cartão já pagou
export function estadoAssinaturaMp(pre) {
  const p = pre && typeof pre === 'object' ? pre : {};
  const resumo = p.summarized && typeof p.summarized === 'object' ? p.summarized : {};
  const num = (v) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : null);
  const cobrancas = num(resumo.charged_quantity) ?? num(p.charged_quantity);
  const ultima = resumo.last_charged_date || p.last_charged_date || null;
  return {
    status: ['pending', 'authorized', 'paused', 'cancelled'].includes(p.status) ? p.status : 'pending',
    cobrancas,
    ultimaCobranca: ultima && !Number.isNaN(Date.parse(ultima)) ? new Date(ultima).toISOString() : null
  };
}

// ---------------------------------------------------------------------
// Pagamento NA PLATAFORMA (pagar.html): o formulário do Mercado Pago (Payment Brick,
// MercadoPago.js v2) roda dentro da página da CMK e o servidor cria o pagamento em
// POST /v1/payments. Dados do cartão nunca passam por aqui: o Brick gera um token.
// https://www.mercadopago.com.br/developers/pt/docs/checkout-bricks/payment-brick/introduction
// ---------------------------------------------------------------------
export class ErroPagamento extends Error {
  constructor(status, mensagem, codigo) { super(mensagem); this.status = status; this.codigo = codigo; }
}

// tipos de pagamento que o Brick informa em selectedPaymentMethod
export const TIPOS_BRICK = ['credit_card', 'debit_card', 'bank_transfer', 'ticket'];
const BOLETOS = ['bolbradesco', 'pec'];
const MAX_PARCELAS = 12;
// Pix gerado na plataforma vale 1 hora (depois o cliente gera outro): um QR Code antigo não fica pagável
export const VALIDADE_PIX_MS = 60 * 60_000;

const textoCurto = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max) : '');
const emailOk = (v) => typeof v === 'string' && v.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function identificacao(dados, documento) {
  const num = String((dados && dados.number) || '').replace(/\D/g, '');
  if (/^(\d{11}|\d{14})$/.test(num)) return { type: num.length === 11 ? 'CPF' : 'CNPJ', number: num };
  return { type: documento.length === 11 ? 'CPF' : 'CNPJ', number: documento };
}

/**
 * Monta o corpo do POST /v1/payments a partir do que o Brick devolveu.
 * O VALOR vem sempre da cobrança (banco); o do navegador só é conferido.
 * @param {{ pag: object, tipo: string, dados: object, email: string, nome?: string, documento: string,
 *           notificacao?: string|null, venceEm?: number|null, agora?: number }} o
 */
export function montarPagamento({ pag, tipo, dados, email, nome = '', documento, notificacao = null, venceEm = null, agora = Date.now() }) {
  const d = dados && typeof dados === 'object' ? dados : {};
  if (!TIPOS_BRICK.includes(tipo)) throw new ErroPagamento(400, 'Forma de pagamento inválida.', 'metodo_invalido');
  if (d.transaction_amount != null && Math.round(Number(d.transaction_amount) * 100) !== Math.round(Number(pag.valor) * 100)) {
    throw new ErroPagamento(409, 'O valor desta cobrança mudou. Confira o novo valor e tente de novo.', 'valor_alterado');
  }
  const metodo = String(d.payment_method_id || '');
  if (!/^[a-z_]{2,30}$/.test(metodo)) throw new ErroPagamento(400, 'Forma de pagamento inválida.', 'metodo_invalido');

  const payerBrick = d.payer && typeof d.payer === 'object' ? d.payer : {};
  const partesNome = String(nome || '').trim().split(/\s+/).filter(Boolean);
  const payer = {
    email: emailOk(payerBrick.email) ? payerBrick.email : email,
    identification: identificacao(payerBrick.identification, documento)
  };

  const corpo = {
    transaction_amount: Number(pag.valor),
    description: textoCurto(pag.descricao, 120) || 'Projeto CMKCOGIT',
    payment_method_id: metodo,
    external_reference: pag.id,
    metadata: { pagamento_id: pag.id, origem: 'plataforma' },
    statement_descriptor: 'CMKCOGIT',
    payer
  };
  if (notificacao) corpo.notification_url = notificacao;

  if (tipo === 'credit_card' || tipo === 'debit_card') {
    const token = String(d.token || '');
    if (!/^[A-Za-z0-9-]{16,80}$/.test(token)) throw new ErroPagamento(400, 'Os dados do cartão não foram lidos. Preencha de novo.', 'token_invalido');
    const parcelas = Number(d.installments || 1);
    if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > MAX_PARCELAS) throw new ErroPagamento(400, 'Número de parcelas inválido.', 'parcelas_invalidas');
    corpo.token = token;
    corpo.installments = tipo === 'debit_card' ? 1 : parcelas;
    if (/^\d{1,12}$/.test(String(d.issuer_id || ''))) corpo.issuer_id = Number(d.issuer_id);
  } else if (tipo === 'bank_transfer') {
    if (metodo !== 'pix') throw new ErroPagamento(400, 'Forma de pagamento inválida.', 'metodo_invalido');
    corpo.date_of_expiration = new Date(Math.min(agora + VALIDADE_PIX_MS, venceEm || Infinity)).toISOString();
  } else {
    if (!BOLETOS.includes(metodo)) throw new ErroPagamento(400, 'Forma de pagamento inválida.', 'metodo_invalido');
    // boleto registrado: nome completo e endereço de quem paga (o Brick pede na tela)
    const end = payerBrick.address && typeof payerBrick.address === 'object' ? payerBrick.address : {};
    payer.first_name = textoCurto(payerBrick.first_name, 60) || partesNome[0] || 'Cliente';
    payer.last_name = textoCurto(payerBrick.last_name, 60) || partesNome.slice(1).join(' ') || 'CMKCOGIT';
    payer.address = {
      zip_code: String(end.zip_code || '').replace(/\D/g, '').slice(0, 8),
      street_name: textoCurto(end.street_name, 80),
      street_number: textoCurto(String(end.street_number ?? ''), 10),
      neighborhood: textoCurto(end.neighborhood, 60),
      city: textoCurto(end.city, 60),
      federal_unit: textoCurto(end.federal_unit, 2).toUpperCase()
    };
    if (payer.address.zip_code.length !== 8 || !payer.address.street_name || !payer.address.city || !/^[A-Z]{2}$/.test(payer.address.federal_unit)) {
      throw new ErroPagamento(400, 'Para o boleto, preencha o endereço completo com CEP.', 'endereco_incompleto');
    }
    if (venceEm) corpo.date_of_expiration = new Date(venceEm).toISOString();
  }
  return corpo;
}

export async function criarPagamento(corpo, idempotencia, env = process.env) {
  const r = await chamar('/v1/payments', { method: 'POST', body: corpo, env, idempotencia });
  if (!r.ok || !r.dados.id) {
    // 4xx do Mercado Pago com dados recusados (ex.: CPF inválido): o cliente pode corrigir
    const e = new ErroPagamento(r.status >= 400 && r.status < 500 ? 422 : 502,
      r.status >= 400 && r.status < 500 ? 'O Mercado Pago não aceitou os dados do pagamento. Confira e tente de novo.' : 'Não foi possível falar com o Mercado Pago agora. Tente de novo em instantes.',
      'mp_recusou');
    e.detalhe = r.dados && (r.dados.message || r.dados.error);
    throw e;
  }
  return r.dados;
}

// Pix/boleto ainda não pago: cancela no Mercado Pago (o valor mudou ou o cliente escolheu outra forma)
export async function cancelarPagamentoMp(id, env = process.env) {
  if (!/^\d{1,30}$/.test(String(id))) return null;
  const r = await chamar('/v1/payments/' + id, { method: 'PUT', body: { status: 'cancelled' }, env });
  return r.ok ? r.dados : null;
}

// Ainda não pago nem recusado (Pix/boleto esperando, cartão em análise)
export const PENDENTES_MP = ['pending', 'in_process', 'authorized'];

// O valor da cobrança mudou ou ela foi cancelada: o link (preferência) vence agora e o Pix/boleto em
// aberto é cancelado. Melhor esforço: se falhar e o cliente pagar o valor antigo, o banco não libera.
// Recebe a cobrança como estava ANTES da mudança.
export async function invalidarNoMp(pag, env = process.env) {
  if (!pag || !env.MP_ACCESS_TOKEN) return;
  const tarefas = [];
  if (pag.mp_preference_id) {
    const agora = Date.now();
    tarefas.push(chamar('/checkout/preferences/' + encodeURIComponent(pag.mp_preference_id), {
      method: 'PUT', env,
      body: { expires: true, expiration_date_from: new Date(agora - 60_000).toISOString(), expiration_date_to: new Date(agora).toISOString() }
    }).then((r) => { if (!r.ok) throw new Error('link não venceu (' + r.status + ')'); }));
  }
  if (pag.mp_ultimo_payment_id && PENDENTES_MP.includes(pag.mp_ultimo_status)) {
    tarefas.push(buscarPagamento(pag.mp_ultimo_payment_id, env).then((mp) => (
      mp && String(mp.external_reference) === pag.id && mp.status === 'pending' && ['bank_transfer', 'ticket'].includes(mp.payment_type_id)
        ? cancelarPagamentoMp(mp.id, env) : null)));
  }
  for (const r of await Promise.allSettled(tarefas)) if (r.status === 'rejected') registrarErro('mp:invalidar', r.reason);
}

// O que a tela da CMK mostra depois de criar o pagamento: status, QR Code do Pix, boleto
export function dadosParaCliente(mp) {
  const p = mp || {};
  const tx = (p.point_of_interaction && p.point_of_interaction.transaction_data) || {};
  const det = p.transaction_details || {};
  const r = {
    mp_payment_id: String(p.id || ''),
    status: String(p.status || ''),
    status_detalhe: p.status_detail ? String(p.status_detail) : null,
    metodo: metodoDe(p),
    valor: p.transaction_amount == null ? null : Number(p.transaction_amount),
    parcelas: Number(p.installments) || null,
    expira_em: p.date_of_expiration || null
  };
  if (r.metodo === 'pix' && tx.qr_code) {
    r.pix = { copia_e_cola: String(tx.qr_code), qr_code_base64: /^[A-Za-z0-9+/=]+$/.test(tx.qr_code_base64 || '') ? tx.qr_code_base64 : null };
  }
  if (r.metodo === 'boleto') {
    const url = det.external_resource_url || '';
    r.boleto = {
      url: /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.[a-z]{2})?\//i.test(url) ? url : null,
      linha_digitavel: String((p.barcode && p.barcode.content) || det.digitable_line || '') || null
    };
  }
  return r;
}

// ---------------------------------------------------------------------
// Estorno (reembolso aprovado pela CMK): devolve o valor TOTAL ao cliente.
// POST /v1/payments/{id}/refunds sem corpo = estorno total.
// https://www.mercadopago.com.br/developers/pt/reference/chargebacks/_payments_id_refunds/post
// ---------------------------------------------------------------------
export async function estornarPagamento(mpPaymentId, idempotencia, env = process.env) {
  if (!/^\d{1,30}$/.test(String(mpPaymentId))) throw new ErroPagamento(400, 'Pagamento sem número do Mercado Pago.', 'sem_mp');
  const r = await chamar('/v1/payments/' + mpPaymentId + '/refunds', { method: 'POST', body: {}, env, idempotencia });
  if (!r.ok) {
    const e = new ErroPagamento(502, 'O Mercado Pago não fez o estorno' + (r.dados && r.dados.message ? ': ' + String(r.dados.message).slice(0, 160) : '.') + ' Confira no painel do Mercado Pago.', 'estorno_recusado');
    e.detalhe = r.status;
    throw e;
  }
  return r.dados;
}
