import { test } from 'node:test';
import assert from 'node:assert/strict';
import { somarDiasUteis, hojeBrasilia, motivoParaNaoPedir, validarPedido, POLITICA } from '../lib/reembolsos.js';
import { montarPagamento, dadosParaCliente } from '../lib/mercadopago.js';

test('prazo de resposta em dias úteis (pula sábado e domingo)', () => {
  assert.equal(somarDiasUteis('2026-12-18', 5), '2026-12-25'); // sexta + 5 úteis = sexta seguinte
  assert.equal(somarDiasUteis('2026-12-19', 1), '2026-12-21'); // sábado + 1 útil = segunda
  assert.equal(hojeBrasilia(Date.parse('2026-12-19T02:00:00Z')), '2026-12-18'); // 23h em Brasília
});

test('quem pode pedir reembolso', () => {
  const agora = Date.parse('2026-12-18T12:00:00Z');
  const pago = { status: 'pago', mp_payment_id: '123', pago_em: '2026-12-01T12:00:00Z' };
  assert.equal(motivoParaNaoPedir(pago, agora), null);
  assert.match(motivoParaNaoPedir({ ...pago, status: 'pendente' }, agora), /cobrança paga/);
  assert.match(motivoParaNaoPedir({ ...pago, status: 'reembolsado' }, agora), /já foi reembolsada/);
  assert.match(motivoParaNaoPedir({ ...pago, mp_payment_id: null }, agora), /Mensagens/);
  assert.match(motivoParaNaoPedir({ ...pago, pago_em: '2026-05-01T12:00:00Z' }, agora), new RegExp(POLITICA.prazoPedidoDias + ' dias'));
});

test('pedido: motivo da lista; "outro" exige explicação', () => {
  assert.deepEqual(validarPedido({ motivo: 'atraso' }), { motivo: 'atraso', detalhes: null });
  assert.throws(() => validarPedido({ motivo: 'qualquer' }), /motivo/);
  assert.throws(() => validarPedido({ motivo: 'outro', detalhes: 'curto' }), /poucas palavras/);
  assert.equal(validarPedido({ motivo: 'outro', detalhes: '  Quero cancelar o contrato.  ' }).detalhes, 'Quero cancelar o contrato.');
});

test('corpo do pagamento: valor do banco, débito à vista, boleto com endereço, Pix que vence', () => {
  const pag = { id: 'p1', valor: 100, descricao: 'PLN-2026-0001 — Landing' };
  const base = { pag, email: 'ana@ex.com', nome: 'Ana Souza', documento: '52998224725', agora: 0 };
  const deb = montarPagamento({ ...base, tipo: 'debit_card', dados: { token: 'abcdefabcdef12345678', payment_method_id: 'debvisa', installments: 6 } });
  assert.equal(deb.installments, 1);
  assert.equal(deb.transaction_amount, 100);
  assert.deepEqual(deb.payer.identification, { type: 'CPF', number: '52998224725' });
  const pix = montarPagamento({ ...base, tipo: 'bank_transfer', dados: { payment_method_id: 'pix' }, venceEm: 30 * 60_000 });
  assert.equal(pix.date_of_expiration, new Date(30 * 60_000).toISOString()); // prazo da Black antes da 1 h
  const bol = montarPagamento({ ...base, tipo: 'ticket', dados: { payment_method_id: 'bolbradesco', payer: { address: { zip_code: '15015-000', street_name: 'Rua A', street_number: 10, neighborhood: 'Centro', city: 'São José do Rio Preto', federal_unit: 'sp' } } } });
  assert.deepEqual([bol.payer.first_name, bol.payer.last_name, bol.payer.address.zip_code, bol.payer.address.federal_unit], ['Ana', 'Souza', '15015000', 'SP']);
  assert.throws(() => montarPagamento({ ...base, tipo: 'bank_transfer', dados: { payment_method_id: 'visa' } }), /inválida/);
  assert.throws(() => montarPagamento({ ...base, tipo: 'credit_card', dados: { payment_method_id: 'visa', token: 'x' } }), /cartão/);
});

test('o que a tela mostra: QR Code do Pix e boleto só do Mercado Pago', () => {
  const pix = dadosParaCliente({ id: 1, status: 'pending', payment_method_id: 'pix', payment_type_id: 'bank_transfer', point_of_interaction: { transaction_data: { qr_code: 'abc', qr_code_base64: 'iVBO<script>' } } });
  assert.deepEqual(pix.pix, { copia_e_cola: 'abc', qr_code_base64: null });
  const bol = dadosParaCliente({ id: 2, status: 'pending', payment_type_id: 'ticket', transaction_details: { external_resource_url: 'https://evil.com/x' }, barcode: { content: '2379' } });
  assert.deepEqual(bol.boleto, { url: null, linha_digitavel: '2379' });
});
