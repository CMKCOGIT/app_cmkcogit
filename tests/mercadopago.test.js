import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { assinaturaValida, metodoDe, tentativaRelevante, linkDaPreferencia, idDispositivo, criarPagamento } from '../lib/mercadopago.js';

function assinar(segredo, id, requestId, ts) {
  const manifesto = `id:${id};request-id:${requestId};ts:${ts};`;
  return `ts=${ts},v1=${crypto.createHmac('sha256', segredo).update(manifesto).digest('hex')}`;
}

test('assinatura do webhook (modelo id;request-id;ts) é validada', () => {
  const xSignature = assinar('segredo', '123456', 'req-1', '1700000000');
  assert.equal(assinaturaValida({ segredo: 'segredo', xSignature, xRequestId: 'req-1', dataId: '123456' }), true);
  assert.equal(assinaturaValida({ segredo: 'outro', xSignature, xRequestId: 'req-1', dataId: '123456' }), false);
  assert.equal(assinaturaValida({ segredo: 'segredo', xSignature, xRequestId: 'req-1', dataId: '999' }), false);
  assert.equal(assinaturaValida({ segredo: 'segredo', xSignature: 'ts=1', xRequestId: 'req-1', dataId: '123456' }), false);
});

test('método de pagamento', () => {
  assert.equal(metodoDe({ payment_method_id: 'pix', payment_type_id: 'bank_transfer' }), 'pix');
  assert.equal(metodoDe({ payment_type_id: 'credit_card' }), 'cartao');
  assert.equal(metodoDe({ payment_type_id: 'ticket' }), 'boleto');
  assert.equal(metodoDe({ payment_type_id: 'account_money' }), 'outro');
});

test('entre várias tentativas, vale a aprovada', () => {
  const lista = [{ id: 3, status: 'rejected' }, { id: 2, status: 'approved' }, { id: 1, status: 'pending' }];
  assert.equal(tentativaRelevante(lista).id, 2);
  assert.equal(tentativaRelevante([{ id: 9, status: 'pending' }]).id, 9);
  assert.equal(tentativaRelevante([]), null);
});

test('link: conta de teste usa init_point; credencial TEST- usa sandbox', () => {
  const pref = { init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1', sandbox_init_point: 'https://sandbox.mercadopago.com.br/checkout/v1/redirect?pref_id=1' };
  assert.equal(linkDaPreferencia(pref, { MP_ACCESS_TOKEN: 'APP_USR-123' }), pref.init_point);
  assert.equal(linkDaPreferencia(pref, { MP_ACCESS_TOKEN: 'TEST-123' }), pref.sandbox_init_point);
});

test('identificador do aparelho (MP_DEVICE_SESSION_ID) só passa se tiver formato seguro', () => {
  assert.equal(idDispositivo('armor.1a2b3c4d5e6f'), null); // ponto não é aceito
  assert.equal(idDispositivo('a1b2c3d4-e5f6_7890'), 'a1b2c3d4-e5f6_7890');
  assert.equal(idDispositivo('curto'), null);
  assert.equal(idDispositivo('x\r\nInjetado: 1aaaaaaa'), null);
  assert.equal(idDispositivo(null), null);
});

test('criarPagamento envia X-meli-session-id quando o navegador mandou o aparelho', async () => {
  const original = globalThis.fetch;
  const vistos = [];
  globalThis.fetch = async (url, op) => { vistos.push(op.headers); return new Response(JSON.stringify({ id: 1, status: 'approved' }), { status: 201 }); };
  try {
    const env = { MP_ACCESS_TOKEN: 'APP_USR-teste' };
    await criarPagamento({ transaction_amount: 10 }, 'chave-1', env, 'dispositivo-abc123');
    await criarPagamento({ transaction_amount: 10 }, 'chave-2', env, 'invalido com espaço');
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(vistos[0]['X-meli-session-id'], 'dispositivo-abc123');
  assert.equal(vistos[0]['X-Idempotency-Key'], 'chave-1');
  assert.equal('X-meli-session-id' in vistos[1], false);
});
