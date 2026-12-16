// Cálculo e regras puras dos cupons (lib/cupons.js). O fluxo com as rotas está em fluxo-api.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularDesconto, normalizarCodigo, aceitaCupom, resumoCobranca, percentualPara } from '../lib/cupons.js';

test('desconto de 10% em centavos exatos', () => {
  assert.deepEqual(calcularDesconto(600, 10), { valor_original: 600, desconto_valor: 60, valor: 540 });
  assert.deepEqual(calcularDesconto(1490, 10), { valor_original: 1490, desconto_valor: 149, valor: 1341 });
  assert.deepEqual(calcularDesconto(0.3 + 0.6, 10), { valor_original: 0.9, desconto_valor: 0.09, valor: 0.81 });
  assert.deepEqual(calcularDesconto(1999.99, 10), { valor_original: 1999.99, desconto_valor: 200, valor: 1799.99 });
  assert.deepEqual(calcularDesconto('750.00', 12.5), { valor_original: 750, desconto_valor: 93.75, valor: 656.25 });
});

test('percentual e base fora da faixa são recusados', () => {
  for (const [b, p] of [[600, 0], [600, 100], [600, -10], [0, 10], [600, 'x']]) assert.throws(() => calcularDesconto(b, p));
});

test('código normalizado: maiúsculas e sem espaços', () => {
  assert.equal(normalizarCodigo(' ejnPodJovens '), 'EJNPODJOVENS');
  assert.equal(normalizarCodigo(' aqui rp '), 'AQUIRP');
  assert.equal(normalizarCodigo(null), '');
});

test('renovação de plano não aceita cupom; resumo com e sem cupom', () => {
  assert.equal(aceitaCupom({ id: 'x', assinatura_id: 'a' }), false);
  assert.equal(aceitaCupom({ id: 'x', solicitacao_id: 's' }), true);
  assert.deepEqual(resumoCobranca({ id: 'p', descricao: 'd', valor: 600 }),
    { pagamento_id: 'p', descricao: 'd', valor_original: 600, desconto: 0, valor_final: 600, cupom: null, aceita_cupom: true });
  assert.deepEqual(resumoCobranca({ id: 'p', descricao: 'd', valor: 540, valor_original: 600, desconto_valor: 60, cupom_codigo: 'AQUIRP', cupom_percentual: 10 }),
    { pagamento_id: 'p', descricao: 'd', valor_original: 600, desconto: 60, valor_final: 540, cupom: { codigo: 'AQUIRP', percentual: 10 }, aceita_cupom: true });
});

test('faixa de valor: 10% abaixo de R$ 1.000 e 20% a partir de R$ 1.000; sem faixa, um desconto só', () => {
  const parceria = { percentual: 10, valor_faixa: 1000, percentual_faixa: 20 };
  assert.equal(percentualPara(parceria, 600), 10);
  assert.equal(percentualPara(parceria, 999.99), 10);
  assert.equal(percentualPara(parceria, 1000), 20);
  assert.equal(percentualPara(parceria, '1000.00'), 20);
  assert.equal(percentualPara(parceria, 1490), 20);
  assert.equal(percentualPara({ percentual: 15, valor_faixa: null, percentual_faixa: null }, 5000), 15);
  assert.equal(percentualPara({ percentual: '10.00', valor_faixa: '1000.00', percentual_faixa: '20.00' }, 1080), 20);
});
