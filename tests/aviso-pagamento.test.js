// E-mail para a CMK quando o pagamento de um cliente é confirmado (lib/aviso-pagamento.js).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { emailPagamentoConfirmado, avisarPagamentoConfirmado } from '../lib/aviso-pagamento.js';
import { aplicarNoBanco } from '../lib/mercadopago.js';

const RESEND = { RESEND_API_KEY: 're_teste', EMAIL_FROM: 'CMKCOGIT <avisos@cmkcogit.com.br>' };
let emails, resultados;

const PAG = {
  id: 'p1', cliente_id: 'c1', solicitacao_id: 's1', projeto_id: 'pr1', descricao: 'PLN-2026-0101 — Site Institucional',
  status: 'pago', valor: 1192, valor_original: 1490, desconto_valor: 298, cupom_codigo: 'AQUIRP', cupom_percentual: 20,
  metodo: 'pix', mp_payment_id: '123456789', pago_em: '2026-12-16T17:42:00Z'
};
function dbFalso(pagamento = PAG) {
  return {
    async rpc(nome) { assert.equal(nome, 'aplicar_pagamento_mp'); return resultados.shift(); },
    async um(tabela, filtros) {
      if (tabela === 'pagamentos') return filtros.id === 'eq.' + pagamento.id ? pagamento : null;
      if (tabela === 'profiles') return { nome: 'Mariana <Alves>', email: 'mariana@ex.com', telefone: '(17) 99123-4567' };
      if (tabela === 'solicitacoes') return { codigo: 'PLN-2026-0101' };
      if (tabela === 'projetos') return { codigo: 'PRJ-2026-0007', nome: 'Site Institucional' };
      throw new Error('tabela ' + tabela);
    },
    async select() { return []; }, async inserir() { return {}; }, async atualizar() { return null; }
  };
}

beforeEach(() => {
  emails = [];
  resultados = [];
  Object.assign(process.env, RESEND);
  globalThis.fetch = async (url, op = {}) => {
    if (String(url).startsWith('https://api.resend.com')) { emails.push(JSON.parse(op.body)); return new Response('{"id":"e"}', { status: 200 }); }
    throw new Error('fetch não simulado ' + url);
  };
});

test('pagamento confirmado (pago): 1 e-mail para contato@cmkcogit.com.br; repetição (ja_processado) não manda outro', async () => {
  const db = dbFalso();
  resultados = ['pago', 'ja_processado', 'valor_divergente', 'sem_alteracao'];
  const mp = { id: 123456789, status: 'approved', transaction_amount: 1192, currency_id: 'BRL', payment_method_id: 'pix' };
  assert.equal(await aplicarNoBanco(db, 'p1', mp, 'webhook'), 'pago');
  assert.equal(await aplicarNoBanco(db, 'p1', mp, 'retorno'), 'ja_processado');
  assert.equal(await aplicarNoBanco(db, 'p1', mp, 'webhook'), 'valor_divergente');
  assert.equal(await aplicarNoBanco(db, 'p1', mp, 'verificacao'), 'sem_alteracao');
  assert.equal(emails.length, 1);
  const e = emails[0];
  assert.deepEqual(e.to, ['contato@cmkcogit.com.br']);
  assert.equal(e.reply_to, 'mariana@ex.com');
  assert.equal(e.subject, 'Pagamento confirmado: Mariana <Alves> — R$ 1.192,00');
  assert.match(e.text, /Valor original: R\$\s1\.490,00/);
  assert.match(e.text, /Cupom AQUIRP \(20%\): − R\$\s298,00/);
  assert.match(e.text, /Forma de pagamento: Pix/);
  assert.match(e.text, /Tipo: Solicitação PLN-2026-0101/);
  assert.match(e.text, /Projeto: PRJ-2026-0007 — Site Institucional/);
  assert.match(e.text, /Confirmado por: aviso automático do Mercado Pago/);
  assert.match(e.text, /Quando: 16\/12\/2026 às 14:42/);
  assert.match(e.html, /cogit-logo-email-escuro\.png/);
  assert.match(e.html, /Mariana &lt;Alves&gt; pagou/);
  assert.doesNotMatch(e.html, /<Alves>/);
});

test('falha no e-mail (ou sem Resend) nunca derruba a confirmação do pagamento', async () => {
  resultados = ['pago'];
  globalThis.fetch = async () => new Response('erro', { status: 500 });
  assert.equal(await aplicarNoBanco(dbFalso(), 'p1', { id: 1, status: 'approved', transaction_amount: 1192, currency_id: 'BRL' }, 'webhook'), 'pago');
  delete process.env.RESEND_API_KEY;
  assert.equal(await avisarPagamentoConfirmado(dbFalso(), 'p1', 'webhook'), 'sem_configuracao');
  Object.assign(process.env, RESEND);
  const quebrado = { ...dbFalso(), um: async () => { throw new Error('banco fora'); } };
  assert.equal(await avisarPagamentoConfirmado(quebrado, 'p1', 'webhook'), 'erro');
});

test('sem cupom, funcionalidade e renovação: textos certos', () => {
  const base = { ...PAG, cupom_codigo: null, cupom_percentual: null, valor_original: null, desconto_valor: null, valor: 450, metodo: 'cartao' };
  const func = emailPagamentoConfirmado({ pagamento: { ...base, solicitacao_id: null }, cliente: { nome: 'Ana' }, origem: 'retorno' });
  assert.match(func.texto, /Tipo: Funcionalidade extra/);
  assert.doesNotMatch(func.texto, /Cupom/);
  assert.match(func.texto, /Forma de pagamento: Cartão/);
  assert.match(func.texto, /Confirmado por: volta do cliente do Mercado Pago/);
  const ren = emailPagamentoConfirmado({ pagamento: { ...base, solicitacao_id: null, projeto_id: null, assinatura_id: 'a1' }, cliente: {} });
  assert.match(ren.assunto, /^Pagamento confirmado: Cliente sem nome — R\$\s450,00$/);
  assert.match(ren.texto, /Tipo: Renovação de plano/);
  assert.doesNotMatch(ren.html, /Chamar no WhatsApp/);
});
