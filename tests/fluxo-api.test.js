// Fluxo completo das rotas /api com Supabase e Mercado Pago SIMULADOS (sem internet):
// site -> solicitação -> checkout -> pagamento aprovado -> confirmação (verificação e webhook).
// A regra de confirmação real está no SQL (07_aplicar_pagamento_mp.sql); aqui ela é
// imitada de forma simples só para exercitar as rotas.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const SUPA = 'https://teste.supabase.co';
Object.assign(process.env, {
  SUPABASE_URL: SUPA, SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon',
  MP_ACCESS_TOKEN: 'APP_USR-teste', MP_WEBHOOK_SECRET: 'segredo', APP_URL: 'https://app.cmkcogit.com.br'
});

const catalogo = JSON.parse(fs.readFileSync(new URL('./catalogo.fixture.json', import.meta.url)));
const USUARIOS = { 'tok-ana': { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'ana@ex.com' },
                   'tok-bia': { id: 'bbbbbbbb-0000-4000-8000-000000000002', email: 'bia@ex.com' } };
let banco, mp, seq;

beforeEach(() => {
  const perfis = Object.values(USUARIOS).map((u) => ({ id: u.id, cadastro_concluido_em: '2026-01-01T00:00:00Z', documento: '52998224725' }));
  const cupons = [
    // parcerias (sql/38): 10% abaixo de R$ 1.000 e 20% a partir de R$ 1.000
    { id: uuid(), codigo: 'EJNPODJOVENS', percentual: 10, valor_faixa: 1000, percentual_faixa: 20, ativo: true },
    { id: uuid(), codigo: 'AQUIRP', percentual: 10, valor_faixa: 1000, percentual_faixa: 20, ativo: true },
    { id: uuid(), codigo: 'ANTIGO20', percentual: 20, ativo: false }
  ];
  banco = { solicitacoes: [], pagamentos: [], projetos: [], profiles: perfis, catalogo_precos: catalogo, pagamento_eventos: [], notificacoes: [], solicitacao_eventos: [], solicitacao_versoes: [], cupons, reembolsos: [], tentativas: [] };
  mp = { prefs: [], pagamentos: [], criados: [], estornos: [], vencidas: [] };
  seq = 0;
});

const uuid = () => crypto.randomUUID();
// aprovação pela CMK (no app real: api/admin-solicitacao.js, coberta em admin-solicitacao.test.js)
function aprovarPelaCmk(id) {
  const s = banco.solicitacoes.find((x) => x.id === id);
  Object.assign(s, { status: 'aguardando_pagamento', valor_final: s.valor_final || Number(s.valor_calculado) });
}
function resposta(status, corpo) {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
}
function filtrar(linhas, params) {
  let r = linhas.filter((l) => [...params].every(([k, v]) => {
    if (['select', 'limit', 'order'].includes(k)) return true;
    const [op, ...resto] = v.split('.');
    const val = resto.join('.');
    if (op === 'eq') return String(l[k]) === val;
    if (op === 'is' && val === 'null') return l[k] == null;
    if (op === 'not' && val === 'is.null') return l[k] != null;
    if (op === 'gte') return String(l[k]) >= val;
    if (op === 'in') return val.replace(/^\(|\)$/g, '').split(',').includes(String(l[k]));
    throw new Error('operador não simulado: ' + op);
  }));
  if (params.get('limit')) r = r.slice(0, Number(params.get('limit')));
  return r;
}

// Imita aplicar_pagamento_mp (simplificado)
function aplicar(a) {
  const pg = banco.pagamentos.find((p) => p.id === a.p_pagamento_id);
  if (!pg) return 'pagamento_inexistente';
  let res = 'sem_alteracao';
  if (a.p_status === 'approved') {
    if (a.p_moeda !== 'BRL' || Number(a.p_valor) !== Number(pg.valor)) res = 'valor_divergente';
    else if (pg.status === 'pago') res = pg.mp_payment_id === a.p_mp_payment_id ? 'ja_processado' : 'pago_em_duplicidade';
    else {
      Object.assign(pg, { status: 'pago', mp_payment_id: a.p_mp_payment_id, metodo: a.p_metodo });
      const s = banco.solicitacoes.find((x) => x.id === pg.solicitacao_id);
      if (s && !s.projeto_id) {
        const proj = { id: uuid(), cliente_id: s.cliente_id, solicitacao_id: s.id };
        banco.projetos.push(proj);
        Object.assign(s, { status: 'paga', projeto_id: proj.id });
        pg.projeto_id = proj.id;
      }
      res = 'pago';
    }
  } else if (a.p_status === 'refunded') {
    if (pg.status === 'pago' && pg.mp_payment_id === a.p_mp_payment_id) {
      pg.status = 'reembolsado';
      // gatilho trg_fechar_reembolso_estornado (sql/42)
      banco.reembolsos.filter((r) => r.pagamento_id === pg.id && ['solicitado', 'em_analise', 'aprovado'].includes(r.status)).forEach((r) => { r.status = 'estornado'; });
      res = 'reembolsado';
    } else res = 'ignorado';
  } else if (pg.status === 'pendente') Object.assign(pg, { mp_ultimo_status: a.p_status, mp_ultimo_payment_id: a.p_mp_payment_id });
  banco.pagamento_eventos.push({ origem: a.p_origem, resultado: res });
  return res;
}

globalThis.fetch = async (url, op = {}) => {
  const u = new URL(url);
  const metodo = op.method || 'GET';
  const corpo = op.body ? JSON.parse(op.body) : undefined;

  if (u.origin === SUPA) {
    if (u.pathname === '/auth/v1/user') {
      const tok = (op.headers.Authorization || '').replace('Bearer ', '');
      return USUARIOS[tok] ? resposta(200, USUARIOS[tok]) : resposta(401, { msg: 'invalid' });
    }
    if (u.pathname === '/rest/v1/rpc/aplicar_pagamento_mp') return resposta(200, aplicar(corpo));
    // limite de tentativas de cupom (sql/45)
    if (u.pathname === '/rest/v1/rpc/cupom_reservar_tentativa') {
      if (banco.tentativas.filter((t) => t.chave === corpo.p_chave).length >= corpo.p_max) return resposta(200, null);
      const t = { id: ++seq, chave: corpo.p_chave };
      banco.tentativas.push(t);
      return resposta(200, t.id);
    }
    if (u.pathname === '/rest/v1/rpc/cupom_tentativa_certa') { banco.tentativas = banco.tentativas.filter((t) => t.id !== corpo.p_id); return resposta(204); }
    const tabela = u.pathname.replace('/rest/v1/', '');
    const linhas = banco[tabela];
    if (metodo === 'GET') return resposta(200, filtrar(linhas, u.searchParams));
    if (metodo === 'POST') {
      if (tabela === 'solicitacoes' && linhas.some((l) => l.cliente_id === corpo.cliente_id && l.ref_site === corpo.ref_site)) return resposta(409, { code: '23505' });
      if (tabela === 'pagamentos' && linhas.some((l) => l.solicitacao_id === corpo.solicitacao_id && l.status === 'pendente')) return resposta(409, { code: '23505' });
      if (tabela === 'reembolsos' && linhas.some((l) => l.pagamento_id === corpo.pagamento_id && ['solicitado', 'em_analise', 'aprovado'].includes(l.status))) return resposta(409, { code: '23505' });
      const nova = { id: uuid(), status: 'pendente', created_at: new Date().toISOString(), ...corpo };
      if (tabela === 'solicitacoes') nova.codigo = 'PLN-2026-' + String(++seq).padStart(4, '0');
      if (tabela === 'reembolsos') Object.assign(nova, { status: 'solicitado', codigo: 'REE-2026-' + String(linhas.length + 1).padStart(4, '0') });
      linhas.push(nova);
      return resposta(201, [nova]);
    }
    if (metodo === 'PATCH') {
      const alvo = filtrar(linhas, u.searchParams);
      alvo.forEach((l) => Object.assign(l, corpo));
      return resposta(200, alvo);
    }
  }

  if (u.origin === 'https://api.mercadopago.com') {
    assert.equal(op.headers.Authorization, 'Bearer APP_USR-teste');
    if (u.pathname === '/checkout/preferences') {
      const id = 'pref-' + (mp.prefs.length + 1);
      mp.prefs.push({ id, ...corpo });
      return resposta(201, { id, init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=' + id });
    }
    const venc = /^\/checkout\/preferences\/(.+)$/.exec(u.pathname);
    if (venc && metodo === 'PUT') { mp.vencidas.push(venc[1]); return resposta(200, { id: venc[1] }); }
    // pagamento na plataforma (Payment Brick): Pix fica pendente; cartão 'tok-recusa...' é recusado
    if (u.pathname === '/v1/payments' && metodo === 'POST') {
      mp.criados.push({ corpo, chave: op.headers['X-Idempotency-Key'] });
      const id = 5000 + mp.pagamentos.length;
      const pix = corpo.payment_method_id === 'pix';
      const recusado = String(corpo.token || '').startsWith('tokrecusa');
      const p = {
        id, status: pix ? 'pending' : recusado ? 'rejected' : 'approved',
        status_detail: pix ? 'pending_waiting_transfer' : recusado ? 'cc_rejected_insufficient_amount' : 'accredited',
        external_reference: corpo.external_reference, transaction_amount: corpo.transaction_amount, currency_id: 'BRL',
        payment_method_id: corpo.payment_method_id, payment_type_id: pix ? 'bank_transfer' : 'credit_card', installments: corpo.installments,
        date_of_expiration: corpo.date_of_expiration || null, date_approved: pix || recusado ? null : new Date().toISOString(),
        point_of_interaction: pix ? { transaction_data: { qr_code: '00020126pixcopiaecola', qr_code_base64: 'iVBORw0KGgo=' } } : undefined
      };
      mp.pagamentos.push(p);
      return resposta(201, p);
    }
    const est = /^\/v1\/payments\/(\d+)\/refunds$/.exec(u.pathname);
    if (est) {
      const p = mp.pagamentos.find((x) => String(x.id) === est[1]);
      mp.estornos.push({ id: est[1], chave: op.headers['X-Idempotency-Key'] });
      p.status = 'refunded';
      return resposta(201, { id: 777, status: 'approved', amount: p.transaction_amount });
    }
    const put = /^\/v1\/payments\/(\d+)$/.exec(u.pathname);
    if (put && metodo === 'PUT') {
      const p = mp.pagamentos.find((x) => String(x.id) === put[1]);
      p.status = corpo.status;
      return resposta(200, p);
    }
    if (u.pathname === '/v1/payments/search') {
      return resposta(200, { results: mp.pagamentos.filter((p) => p.external_reference === u.searchParams.get('external_reference')).reverse() });
    }
    const m = /^\/v1\/payments\/(\d+)$/.exec(u.pathname);
    if (m) {
      const p = mp.pagamentos.find((x) => String(x.id) === m[1]);
      return p ? resposta(200, p) : resposta(404, { message: 'not found' });
    }
  }
  throw new Error('fetch não simulado: ' + metodo + ' ' + url);
};

// req/res no formato da Vercel
async function chamar(rota, { token, corpo, metodo = 'POST', url, headers = {} } = {}) {
  const handler = (await import('../api/' + rota + '.js')).default;
  const req = {
    method: metodo, url: url || '/api/' + rota, body: corpo,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }
  };
  const res = {
    statusCode: 200, cabecalhos: {}, corpo: '',
    setHeader(k, v) { this.cabecalhos[k.toLowerCase()] = v; },
    end(t) { this.corpo = t || ''; }
  };
  await handler(req, res);
  let json = null;
  try { json = JSON.parse(res.corpo); } catch { /* texto */ }
  return { status: res.statusCode, json, texto: res.corpo };
}

const cfgSite = (servicos, ref = 'refdosite1234567890') => ({ v: 1, ref, origem: 'configurador', objetivos: ['atrair-vender'], servicos, complementos: [], notas: 'Clínica odontológica' });
function mpPagou(pagamentoId, valor, status = 'approved', id = 1000 + mp.pagamentos.length) {
  const p = { id, status, status_detail: 'accredited', external_reference: pagamentoId, transaction_amount: valor, currency_id: 'BRL', payment_type_id: 'credit_card', date_approved: new Date().toISOString() };
  mp.pagamentos.push(p);
  return p;
}

test('sem login: 401', async () => {
  const r = await chamar('solicitacoes', { corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }]) } });
  assert.equal(r.status, 401);
});

test('cadastro incompleto (ex.: entrou pelo Google e não concluiu): 403 e nada é gravado', async () => {
  banco.profiles.find((p) => p.id === USUARIOS['tok-ana'].id).cadastro_concluido_em = null;
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }]) } });
  assert.equal(r.status, 403);
  assert.equal(r.json.codigo, 'cadastro_incompleto');
  assert.equal(banco.solicitacoes.length, 0);

  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: crypto.randomUUID() } });
  assert.equal(c.status, 403);
  assert.equal(c.json.codigo, 'cadastro_incompleto');
  assert.equal(mp.prefs.length, 0);
});

test('admin não compra: solicitação e checkout recusados (403 somente_cliente)', async () => {
  banco.profiles.find((p) => p.id === USUARIOS['tok-ana'].id).role = 'admin';
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }]) } });
  assert.equal(r.status, 403);
  assert.equal(r.json.codigo, 'somente_cliente');
  assert.equal(banco.solicitacoes.length, 0);

  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: crypto.randomUUID() } });
  assert.equal(c.status, 403);
  assert.equal(c.json.codigo, 'somente_cliente');
  assert.equal(mp.prefs.length, 0);
});

test('sem CPF/CNPJ (conta antiga): checkout recusado (409 documento_pendente) e nada vai ao Mercado Pago', async () => {
  banco.profiles.find((p) => p.id === USUARIOS['tok-ana'].id).documento = null;
  const cfg = cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos', nome: 'Landing', preco: 1 }]);
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  assert.equal(r.status, 201);
  aprovarPelaCmk(r.json.solicitacao.id);
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  assert.equal(c.status, 409);
  assert.equal(c.json.codigo, 'documento_pendente');
  assert.equal(mp.prefs.length, 0);
  assert.equal(banco.pagamentos.length, 0);

  banco.profiles.find((p) => p.id === USUARIOS['tok-ana'].id).documento = '11222333000181';
  const c2 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  assert.equal(c2.status, 200);
  assert.deepEqual(mp.prefs[0].payer.identification, { type: 'CNPJ', number: '11222333000181' });
});

test('logado sem perfil: 403 (não libera por falta de dado)', async () => {
  banco.profiles = banco.profiles.filter((p) => p.id !== USUARIOS['tok-bia'].id);
  const r = await chamar('solicitacoes', { token: 'tok-bia', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }]) } });
  assert.equal(r.status, 403);
  assert.equal(banco.solicitacoes.length, 0);
});

test('modelo pronto: salva com preço do servidor, recarregar não duplica, só paga depois da aprovação da CMK e confirma pela volta do checkout', async () => {
  const cfg = cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos', nome: 'Landing', preco: 1 }]);
  const r1 = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  assert.equal(r1.status, 201);
  assert.equal(r1.json.solicitacao.estruturado, true);
  assert.equal(r1.json.solicitacao.status, 'em_validacao'); // Aguardando análise da CMK
  assert.equal(banco.solicitacoes[0].valor_calculado, 600);
  assert.equal(banco.solicitacoes[0].valor_final, null);
  // pagamento bloqueado no servidor antes da aprovação (não adianta chamar o checkout direto)
  const antes = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r1.json.solicitacao.id } });
  assert.equal(antes.status, 409);
  assert.equal(mp.prefs.length, 0);
  assert.equal(banco.solicitacao_eventos[0].tipo, 'criada');
  assert.ok(banco.notificacoes.some((n) => n.usuario_id === USUARIOS['tok-ana'].id && n.tipo === 'solicitacao_recebida'));

  const r2 = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.nova, false);
  assert.equal(banco.solicitacoes.length, 1);
  aprovarPelaCmk(r1.json.solicitacao.id);

  // outra pessoa não paga a solicitação da Ana
  const alheio = await chamar('checkout', { token: 'tok-bia', corpo: { solicitacao_id: r1.json.solicitacao.id } });
  assert.equal(alheio.status, 404);

  const c1 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r1.json.solicitacao.id } });
  assert.equal(c1.status, 200);
  assert.match(c1.json.url, /^https:\/\/www\.mercadopago\.com\.br\//);
  const pref = mp.prefs[0];
  assert.deepEqual(pref.payer.identification, { type: 'CPF', number: '52998224725' });
  assert.equal(pref.items[0].unit_price, 600);
  assert.equal(pref.external_reference, c1.json.pagamento_id);
  assert.equal(pref.auto_return, 'approved');
  assert.equal(pref.notification_url, 'https://app.cmkcogit.com.br/api/mp-webhook?source_news=webhooks');

  // segundo clique reaproveita a mesma cobrança e o mesmo link
  const c2 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r1.json.solicitacao.id } });
  assert.equal(c2.json.url, c1.json.url);
  assert.equal(banco.pagamentos.length, 1);
  assert.equal(mp.prefs.length, 1);

  const pago = mpPagou(c1.json.pagamento_id, 600);
  const v = await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: c1.json.pagamento_id, payment_id: String(pago.id) } });
  assert.equal(v.status, 200);
  assert.equal(v.json.status, 'pago');
  assert.equal(v.json.resultado, 'pago');
  assert.equal(banco.solicitacoes[0].status, 'paga');
  assert.equal(banco.projetos.length, 1);
});

test('sob medida: fica em validação e não abre pagamento até o admin liberar', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'site-institucional', modelo: 'sob-medida' }], 'outrarefdosite123456') } });
  assert.equal(r.json.solicitacao.status, 'em_validacao');
  assert.equal(banco.solicitacoes[0].valor_final, null);
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  assert.equal(c.status, 409);

  // admin aprova (via função SQL no app real) -> simulado aqui
  Object.assign(banco.solicitacoes[0], { status: 'aguardando_pagamento', valor_final: 1200 });
  const c2 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  assert.equal(c2.status, 200);
  assert.equal(mp.prefs[0].items[0].unit_price, 1200);

  // admin muda o valor: a cobrança é atualizada e um novo link é criado
  banco.solicitacoes[0].valor_final = 1500;
  const c3 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  assert.notEqual(c3.json.url, c2.json.url);
  assert.equal(mp.prefs[1].items[0].unit_price, 1500);
  assert.equal(banco.pagamentos.length, 1);

  // alguém paga o link ANTIGO (1200): nada é liberado
  mpPagou(c2.json.pagamento_id, 1200);
  const v = await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: c2.json.pagamento_id } });
  assert.equal(v.json.resultado, 'valor_divergente');
  assert.equal(banco.solicitacoes[0].status, 'aguardando_pagamento');
});

test('modelo pronto personalizado no editor: vai para validação (a equipe revisa e manda o orçamento), sem pagamento direto', async () => {
  const cfg = { ...cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos', variante: 'landing-page-basica' }], 'personalizadoref12345'), personalizacao: true };
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  assert.equal(r.status, 201);
  assert.equal(r.json.solicitacao.status, 'em_validacao');
  const s = banco.solicitacoes.find((x) => x.id === r.json.solicitacao.id);
  assert.equal(s.valor_final, null);
  assert.equal(s.valor_calculado, 600); // sugestão do catálogo para o admin
  assert.equal(s.selecao.personalizacao, true);
  assert.equal(s.selecao.servicos[0].variante, 'landing-page-basica');
  assert.match(s.notas, /personalizado pelo cliente/);
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  assert.equal(c.status, 409);
});

test('webhook: sem assinatura ou inválida é recusada; válida confirma; repetido não duplica', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'portfolio', modelo: 'modelos-prontos' }], 'webhookref1234567890') } });
  aprovarPelaCmk(r.json.solicitacao.id);
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  const pago = mpPagou(c.json.pagamento_id, 500, 'approved', 777);

  const url = '/api/mp-webhook?data.id=777&type=payment';
  const corpo = { type: 'payment', data: { id: '777' } };
  const ruim = await chamar('mp-webhook', { url, corpo, headers: { 'x-signature': 'ts=1,v1=errado', 'x-request-id': 'r1' } });
  assert.equal(ruim.status, 401);
  assert.equal(banco.pagamentos[0].status, 'pendente');

  // sem o cabeçalho x-signature: recusada também, antes de consultar o Mercado Pago
  const sem = await chamar('mp-webhook', { url, corpo, headers: { 'x-request-id': 'r1' } });
  assert.equal(sem.status, 401);
  assert.equal(banco.pagamentos[0].status, 'pendente');

  const ts = '1700000000';
  const assinar = (id) => `ts=${ts},v1=` + crypto.createHmac('sha256', 'segredo').update(`id:${id};request-id:r1;ts:${ts};`).digest('hex');
  const ok = await chamar('mp-webhook', { url, corpo, headers: { 'x-signature': assinar(pago.id), 'x-request-id': 'r1' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.texto, 'ok'); // resposta constante: não revela o estado do pagamento
  assert.equal(banco.pagamentos[0].status, 'pago');

  const de_novo = await chamar('mp-webhook', { url, corpo, headers: { 'x-signature': assinar(pago.id), 'x-request-id': 'r1' } });
  assert.equal(de_novo.status, 200);
  assert.equal(de_novo.texto, 'ok');
  assert.equal(banco.projetos.length, 1);

  // evento de outro tipo ou id fictício do "simular" do painel: 200 sem efeito
  assert.equal((await chamar('mp-webhook', { url: '/api/mp-webhook?type=merchant_order&data.id=1', corpo: {} })).texto, 'ignorado');
  const simulado = await chamar('mp-webhook', { url: '/api/mp-webhook?type=payment&data.id=123', corpo: {}, headers: { 'x-signature': assinar('123'), 'x-request-id': 'r1' } });
  assert.equal(simulado.status, 200);
  assert.equal(simulado.texto, 'ok');
});

test('verificar: tentativa recusada mantém pendente; outro cliente não consulta', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'identidade-essencial' }], 'recusadoref123456789') } });
  aprovarPelaCmk(r.json.solicitacao.id);
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
  mpPagou(c.json.pagamento_id, 500, 'rejected');
  const v = await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: c.json.pagamento_id } });
  assert.equal(v.json.status, 'pendente');
  assert.equal(v.json.mp_status, 'rejected');
  const bia = await chamar('verificar-pagamento', { token: 'tok-bia', corpo: { pagamento_id: c.json.pagamento_id } });
  assert.equal(bia.status, 404);
});

test('localhost: sem auto_return e sem webhook (confirmação pela verificação)', async () => {
  process.env.APP_URL = 'http://localhost:3000';
  try {
    const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'localhostref12345678') } });
    aprovarPelaCmk(r.json.solicitacao.id);
    await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id } });
    assert.equal(mp.prefs[0].auto_return, undefined);
    assert.equal(mp.prefs[0].notification_url, undefined);
    assert.equal(mp.prefs[0].back_urls.success, 'http://localhost:3000/pagamentos.html?mp=sucesso');
  } finally {
    process.env.APP_URL = 'https://app.cmkcogit.com.br';
  }
});

test('/config.js entrega só as chaves públicas', async () => {
  const handler = (await import('../api/config.js')).default;
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(t) { this.t = t; } };
  handler({ method: 'GET', headers: {} }, res);
  assert.match(res.t, /window\.COGIT_CONFIG/);
  assert.match(res.t, /"supabaseAnonKey":"anon"/);
  assert.doesNotMatch(res.t, /service|APP_USR|segredo/);
});

test('cliente reenvia com alterações: nova versão, volta para "Aguardando análise da CMK", cobrança liberada é cancelada e a CMK é avisada', async () => {
  banco.profiles.push({ id: 'cccccccc-0000-4000-8000-0000000000ad', role: 'admin', cadastro_concluido_em: '2026-01-01T00:00:00Z' });
  const cfg = { ...cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos', variante: 'landing-page-formal' }], 'reenvioref1234567890'), personalizacao: true };
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  const id = r.json.solicitacao.id;
  const s = banco.solicitacoes.find((x) => x.id === id);
  assert.equal(banco.solicitacao_versoes[0].numero, 1);
  assert.equal(banco.solicitacao_versoes[0].storage_path, 'solicitacoes/' + id + '/personalizacao.json');
  assert.ok(banco.notificacoes.some((n) => n.usuario_id === 'cccccccc-0000-4000-8000-0000000000ad' && n.tipo === 'solicitacao_nova'));

  // em análise: o cliente espera a equipe terminar
  s.status = 'em_analise';
  assert.equal((await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'reenviar', solicitacao_id: id, personalizada: true } })).status, 409);

  // aprovada e com cobrança aberta: mudar exige nova análise
  Object.assign(s, { status: 'aguardando_pagamento', valor_final: 600 });
  banco.pagamentos.push({ id: uuid(), solicitacao_id: id, status: 'pendente', valor: 600, link_pagamento: 'https://www.mercadopago.com.br/x' });
  assert.equal((await chamar('solicitacoes', { token: 'tok-bia', corpo: { acao: 'reenviar', solicitacao_id: id } })).status, 404); // outra pessoa
  const re = await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'reenviar', solicitacao_id: id, personalizada: true, mensagem: 'Troquei o logotipo.' } });
  assert.equal(re.status, 200);
  assert.equal(s.status, 'em_validacao');
  assert.equal(s.versao_atual, 2);
  assert.equal(s.valor_final, null);
  assert.equal(banco.pagamentos.at(-1).status, 'cancelado');
  assert.equal(banco.solicitacao_versoes.at(-1).storage_path, 'solicitacoes/' + id + '/v2/personalizacao.json');
  assert.equal(banco.solicitacao_eventos.at(-1).tipo, 'reenviada');
  assert.ok(banco.notificacoes.some((n) => n.tipo === 'solicitacao_reenviada'));
  assert.equal((await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: id } })).status, 409);
});

test('proposta da CMK com alterações: o cliente aprova (libera o pagamento) ou pede revisão (volta para a análise)', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'propostaref123456789') } });
  const id = r.json.solicitacao.id;
  const s = banco.solicitacoes.find((x) => x.id === id);
  assert.equal((await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'aprovar_proposta', solicitacao_id: id } })).status, 409); // sem proposta
  Object.assign(s, { status: 'aguardando_cliente', valor_final: 750 });
  assert.equal((await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: id } })).status, 409);
  assert.equal((await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'recusar_proposta', solicitacao_id: id } })).status, 400); // precisa dizer o quê
  const rec = await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'recusar_proposta', solicitacao_id: id, mensagem: 'Quero manter a seção de serviços.' } });
  assert.equal(rec.status, 200);
  assert.equal(s.status, 'em_validacao');

  Object.assign(s, { status: 'aguardando_cliente', valor_final: 750 });
  const ok = await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'aprovar_proposta', solicitacao_id: id } });
  assert.equal(ok.status, 200);
  assert.equal(s.status, 'aguardando_pagamento');
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: id } });
  assert.equal(c.status, 200);
  assert.equal(mp.prefs[0].items[0].unit_price, 750);
});

test('sem personalização: fica registrado na solicitação e no histórico', async () => {
  const cfg = cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos', variante: 'landing-page-basica' }], 'semperso1234567890ab');
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  const s = banco.solicitacoes.find((x) => x.id === r.json.solicitacao.id);
  assert.equal(s.selecao.personalizacao, false);
  assert.match(s.notas, /SEM personalização/);
  assert.equal(banco.solicitacao_versoes[0].personalizada, false);
  assert.equal(banco.solicitacao_versoes[0].storage_path, null);
  assert.match(banco.solicitacao_eventos[0].mensagem, /sem personalização/);
});

test('cobrança antiga de uma solicitação que voltou para a análise não abre pagamento (nem pela tela Pagamentos)', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'voltouanaliseref1234') } });
  const id = r.json.solicitacao.id;
  const s = banco.solicitacoes.find((x) => x.id === id);
  aprovarPelaCmk(id);
  const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: id } });
  assert.equal(c.status, 200);
  // a solicitação volta para a análise com a cobrança ainda pendente (ex.: dado antigo)
  Object.assign(s, { status: 'em_validacao', valor_final: null });
  const pelaCobranca = await chamar('checkout', { token: 'tok-ana', corpo: { pagamento_id: c.json.pagamento_id } });
  assert.equal(pelaCobranca.status, 409);
  assert.equal(mp.prefs.length, 1);
});

test('link do Mercado Pago vence e só é reaproveitado enquanto válido', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'linkvenceref12345678') } });
  const id = r.json.solicitacao.id;
  aprovarPelaCmk(id);
  const c1 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: id } });
  assert.equal(mp.prefs[0].expires, true);
  assert.ok(Date.parse(mp.prefs[0].expiration_date_to) > Date.now() + 70 * 3600_000);
  const pag = banco.pagamentos.find((p) => p.id === c1.json.pagamento_id);
  assert.ok(pag.link_criado_em);
  pag.link_criado_em = new Date(Date.now() - 50 * 3600_000).toISOString(); // perto de vencer
  const c2 = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: id } });
  assert.equal(c2.status, 200);
  assert.equal(mp.prefs.length, 2); // link novo
});

test('cliente pede revisão da proposta: a cobrança aberta é cancelada', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'revisaocancelaref123') } });
  const id = r.json.solicitacao.id;
  const s = banco.solicitacoes.find((x) => x.id === id);
  banco.pagamentos.push({ id: uuid(), cliente_id: s.cliente_id, solicitacao_id: id, status: 'pendente', valor: 750, link_pagamento: 'https://www.mercadopago.com.br/x', mp_preference_id: 'p' });
  Object.assign(s, { status: 'aguardando_cliente', valor_final: 750 });
  const rec = await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'recusar_proposta', solicitacao_id: id, mensagem: 'Mudar a cor.' } });
  assert.equal(rec.status, 200);
  const pg = banco.pagamentos.find((p) => p.solicitacao_id === id);
  assert.equal(pg.status, 'cancelado');
  assert.equal(pg.link_pagamento, null);
});

// ── Black da Cogit 2026 (lib/black-config.js): a data que vale é a do SERVIDOR ──
const DataReal = Date;
async function naData(iso, fn) {
  const fixo = new DataReal(iso).getTime();
  globalThis.Date = class extends DataReal {
    constructor(...a) { super(...(a.length ? a : [fixo])); }
    static now() { return fixo; }
  };
  try { return await fn(); } finally { globalThis.Date = DataReal; }
}
const DURANTE = '2026-11-26T10:00:00-03:00';

test('Black: Portfólio a R$ 400 do site até o pagamento aprovado (preço e prazo do servidor)', async () => {
  // o site manda o preço errado de propósito: o servidor ignora e calcula pela data dele
  const cfg = { ...cfgSite([{ id: 'portfolio', modelo: 'modelos-prontos', nome: 'Portfólio', preco: 1 }], 'refblackportfolio001'), promo: 'black-2026' };
  const r = await naData(DURANTE, () => chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } }));
  assert.equal(r.status, 201);
  const s = banco.solicitacoes[0];
  assert.equal(s.status, 'em_validacao');
  assert.equal(s.valor_calculado, 400);
  assert.equal(s.tipo_preco, 'fixed');
  assert.equal(s.promo, 'black-2026');
  assert.equal(s.promo_valor, 400);
  assert.equal(s.promo_pedido_em, new Date(DURANTE).toISOString());
  assert.equal(s.promo_pagar_ate, new Date('2026-11-27T23:59:59-03:00').toISOString());
  assert.equal(s.resumo.itens[0].preco_de, 500);

  aprovarPelaCmk(s.id);
  const c = await naData('2026-11-27T20:00:00-03:00', () => chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id } }));
  assert.equal(c.status, 200);
  const pref = mp.prefs[0];
  assert.equal(pref.items[0].unit_price, 400, 'cobrado = mostrado no site');
  assert.equal(pref.expiration_date_to, new Date('2026-11-27T23:59:59-03:00').toISOString(), 'link vence no fim da Black');
  assert.equal(pref.date_of_expiration, pref.expiration_date_to);

  const pago = mpPagou(c.json.pagamento_id, 400);
  const v = await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: c.json.pagamento_id, payment_id: String(pago.id) } });
  assert.equal(v.status, 200);
  assert.equal(v.json.status, 'pago');
  assert.equal(banco.solicitacoes[0].status, 'paga');
});

test('Black: Conversão entra "aguardando validação" com R$ 1.490 e prazo até 04/12', async () => {
  const cfg = cfgSite([{ id: 'identidade-essencial' }, { id: 'landing-page', modelo: 'modelos-prontos' }, { id: 'automacao' }], 'refblackconversao001');
  const r = await naData('2026-11-27T23:59:00-03:00', () => chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } }));
  assert.equal(r.status, 201);
  const s = banco.solicitacoes[0];
  assert.equal(s.status, 'em_validacao');
  assert.equal(s.valor_calculado, 1490);
  assert.equal(s.tipo_preco, 'from');
  assert.equal(s.promo, 'black-2026');
  assert.equal(s.promo_pagar_ate, new Date('2026-12-04T23:59:59-03:00').toISOString());
  assert.equal(s.resumo.desconto.id, 'conversao');
  assert.equal(s.resumo.desconto.por, 1490);
  // não há como pagar antes da validação
  const c = await naData('2026-11-28T10:00:00-03:00', () => chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id } }));
  assert.equal(c.status, 409);
});

test('Black: antes de 26/11 e a partir de 28/11 o pedido tem preço normal e sem marca (mesmo com promo vindo do site)', async () => {
  for (const [quando, ref] of [['2026-11-25T23:59:59-03:00', 'refblackantes0000001'], ['2026-11-28T00:00:00-03:00', 'refblackdepois000001']]) {
    const cfg = { ...cfgSite([{ id: 'portfolio', modelo: 'modelos-prontos' }], ref), promo: 'black-2026' };
    const r = await naData(quando, () => chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } }));
    assert.equal(r.status, 201, quando);
    const s = banco.solicitacoes.find((x) => x.ref_site === ref);
    assert.equal(s.valor_calculado, 500, quando);
    assert.equal(s.promo, undefined, quando);
  }
});

test('Black: depois do prazo do pedido o checkout recusa o preço da Black', async () => {
  const cfg = cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'refblackvencida00001');
  await naData(DURANTE, () => chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } }));
  const s = banco.solicitacoes[0];
  assert.equal(s.valor_calculado, 480);
  aprovarPelaCmk(s.id);
  const c = await naData('2026-11-28T00:00:30-03:00', () => chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id } }));
  assert.equal(c.status, 409);
  assert.match(c.json.erro, /prazo para pagar com o preço da Black/);
  assert.equal(mp.prefs.length, 0);
});

// ---------------------------------------------------------------------
// Cupons de desconto na etapa de pagamento (lib/cupons.js, sql/36)
// ---------------------------------------------------------------------
async function solicitacaoAprovada(ref) {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], ref) } });
  aprovarPelaCmk(r.json.solicitacao.id);
  return r.json.solicitacao.id; // Landing Page modelo pronto: R$ 600
}
const checkout = (corpo, token = 'tok-ana') => chamar('checkout', { token, corpo });

test('cupom: resumo, aplicar EJNPODJOVENS (10%), valor do Mercado Pago com desconto e cupom registrado no pagamento', async () => {
  const id = await solicitacaoAprovada('cupomaplicaref123456');
  const r = await checkout({ solicitacao_id: id, acao: 'resumo' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.valor_original, r.json.desconto, r.json.valor_final, r.json.cupom, r.json.aceita_cupom], [600, 0, 600, null, true]);
  assert.equal(mp.prefs.length, 0); // o resumo não abre o Mercado Pago

  // minúsculas e espaços são aceitos; o servidor normaliza
  const a = await checkout({ pagamento_id: r.json.pagamento_id, acao: 'aplicar_cupom', codigo: ' ejnpodjovens ' });
  assert.equal(a.status, 200);
  assert.deepEqual([a.json.valor_original, a.json.desconto, a.json.valor_final], [600, 60, 540]);
  assert.deepEqual(a.json.cupom, { codigo: 'EJNPODJOVENS', percentual: 10 });
  assert.match(a.json.aviso, /aplicado com sucesso/);

  const pag = banco.pagamentos.find((p) => p.id === r.json.pagamento_id);
  assert.deepEqual([pag.cupom_codigo, pag.cupom_percentual, pag.valor_original, pag.desconto_valor, pag.valor], ['EJNPODJOVENS', 10, 600, 60, 540]);

  const c = await checkout({ pagamento_id: pag.id });
  assert.equal(c.status, 200);
  assert.equal(mp.prefs[0].items[0].unit_price, 540);

  const pago = mpPagou(pag.id, 540);
  const v = await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: pag.id, payment_id: String(pago.id) } });
  assert.equal(v.json.resultado, 'pago');
  assert.equal(pag.cupom_codigo, 'EJNPODJOVENS');
});

test('cupom: o valor nunca vem do navegador (valor, desconto ou percentual enviados são ignorados)', async () => {
  const id = await solicitacaoAprovada('cupomfraudeeref12345');
  const r = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'AQUIRP', valor: 1, desconto: 599, percentual: 99, valor_final: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.json.valor_final, 540);
  const c = await checkout({ solicitacao_id: id, valor: 1 });
  assert.equal(mp.prefs.at(-1).items[0].unit_price, 540);
  assert.equal(c.status, 200);
});

test('cupom: só os cadastrados e ativos; código inexistente ou desativado é recusado', async () => {
  const id = await solicitacaoAprovada('cupominvalidoref1234');
  for (const codigo of ['DESCONTO50', 'ANTIGO20', 'PODEJOVENS', 'PODEJOVENS10', 'AQRP10', 'AQUI RP 10', '', '<script>']) {
    const r = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo });
    assert.ok([400, 422].includes(r.status), codigo);
    assert.equal(r.json.ok, false);
  }
  const pag = banco.pagamentos.find((p) => p.solicitacao_id === id);
  assert.equal(pag.cupom_codigo, undefined);
  assert.equal(pag.valor, 600);
});

test('cupom: um por compra; para trocar, remove e aplica o outro', async () => {
  const id = await solicitacaoAprovada('cupomumsoref12345678');
  await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'EJNPODJOVENS' });
  const segundo = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.equal(segundo.status, 409);
  assert.equal(segundo.json.codigo, 'cupom_ja_aplicado');
  const pag = banco.pagamentos.find((p) => p.solicitacao_id === id);
  assert.deepEqual([pag.cupom_codigo, pag.valor], ['EJNPODJOVENS', 540]); // nada somou

  // o mesmo cupom de novo não desconta duas vezes
  const repetido = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'EJNPODJOVENS' });
  assert.equal(repetido.status, 200);
  assert.equal(pag.valor, 540);

  const sem = await checkout({ solicitacao_id: id, acao: 'remover_cupom' });
  assert.equal(sem.status, 200);
  assert.deepEqual([sem.json.valor_final, sem.json.cupom], [600, null]);
  assert.deepEqual([pag.valor, pag.cupom_codigo, pag.valor_original, pag.desconto_valor], [600, null, null, null]);

  const outro = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.equal(outro.status, 200);
  assert.deepEqual([pag.valor, pag.cupom_codigo], [540, 'AQUIRP']);
});

test('cupom: sem limite por cliente — o mesmo cupom em várias compras da mesma pessoa e de outras', async () => {
  for (const [i, token] of [[1, 'tok-ana'], [2, 'tok-ana'], [3, 'tok-ana'], [4, 'tok-bia']]) {
    const r = await chamar('solicitacoes', { token, corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'cupomilimitadoref00' + i) } });
    aprovarPelaCmk(r.json.solicitacao.id);
    const a = await checkout({ solicitacao_id: r.json.solicitacao.id, acao: 'aplicar_cupom', codigo: 'AQUIRP' }, token);
    assert.equal(a.status, 200, 'compra ' + i);
    const pago = mpPagou(a.json.pagamento_id, 540);
    const v = await chamar('verificar-pagamento', { token, corpo: { pagamento_id: a.json.pagamento_id, payment_id: String(pago.id) } });
    assert.equal(v.json.resultado, 'pago');
  }
  assert.equal(banco.pagamentos.filter((p) => p.status === 'pago' && p.cupom_codigo === 'AQUIRP').length, 4);
});

test('cupom desativado ou excluído pelo admin: sai da cobrança em aberto antes do Mercado Pago; cobrança já paga não muda', async () => {
  // cobrança já paga com o cupom
  const idPago = await solicitacaoAprovada('cupompagoantesref123');
  const a = await checkout({ solicitacao_id: idPago, acao: 'aplicar_cupom', codigo: 'EJNPODJOVENS' });
  await checkout({ solicitacao_id: idPago });
  const pago = mpPagou(a.json.pagamento_id, 540);
  await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: a.json.pagamento_id, payment_id: String(pago.id) } });

  // cobrança em aberto com o cupom e link já criado
  const id = await solicitacaoAprovada('cupomdesativaref1234');
  await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'EJNPODJOVENS' });
  await checkout({ solicitacao_id: id });
  const prefs = mp.prefs.length;

  banco.cupons.find((c) => c.codigo === 'EJNPODJOVENS').ativo = false;

  // não aplica mais em compra nova
  const idNovo = await solicitacaoAprovada('cupomdesativaref5678');
  const novo = await checkout({ solicitacao_id: idNovo, acao: 'aplicar_cupom', codigo: 'EJNPODJOVENS' });
  assert.equal(novo.status, 422);

  // na cobrança em aberto: o pagamento é recusado com o valor novo para o cliente conferir
  const c = await checkout({ solicitacao_id: id });
  assert.equal(c.status, 409);
  assert.equal(c.json.codigo, 'cupom_alterado');
  assert.deepEqual([c.json.valor_final, c.json.cupom], [600, null]);
  assert.equal(mp.prefs.length, prefs); // o link antigo (com desconto) não é reaproveitado
  const c2 = await checkout({ solicitacao_id: id });
  assert.equal(c2.status, 200);
  assert.equal(mp.prefs.at(-1).items[0].unit_price, 600);

  // a cobrança paga continua com o cupom e o desconto registrados
  const pagaAntes = banco.pagamentos.find((p) => p.id === a.json.pagamento_id);
  assert.deepEqual([pagaAntes.status, pagaAntes.cupom_codigo, pagaAntes.desconto_valor, pagaAntes.valor], ['pago', 'EJNPODJOVENS', 60, 540]);

  // excluído (cupom_id vira null pelo banco): também sai no resumo
  const id3 = await solicitacaoAprovada('cupomexcluidoref1234');
  await checkout({ solicitacao_id: id3, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  const pag3 = banco.pagamentos.find((p) => p.solicitacao_id === id3);
  banco.cupons = banco.cupons.filter((x) => x.codigo !== 'AQUIRP');
  pag3.cupom_id = null;
  const r3 = await checkout({ solicitacao_id: id3, acao: 'resumo' });
  assert.deepEqual([r3.json.valor_final, r3.json.cupom], [600, null]);
  assert.match(r3.json.aviso, /não está mais disponível/);
});

test('cupom: a equipe muda o valor aprovado depois do cupom aplicado → desconto e faixa recalculados sobre o novo valor', async () => {
  const id = await solicitacaoAprovada('cupomnovovalorref123');
  const a = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.deepEqual([a.json.cupom.percentual, a.json.valor_final], [10, 540]); // R$ 600: abaixo de R$ 1.000
  banco.solicitacoes.find((s) => s.id === id).valor_final = 1490;
  const r = await checkout({ solicitacao_id: id, acao: 'resumo' });
  // R$ 1.490: a partir de R$ 1.000 → 20%
  assert.deepEqual([r.json.valor_original, r.json.cupom.percentual, r.json.desconto, r.json.valor_final], [1490, 20, 298, 1192]);
  banco.solicitacoes.find((s) => s.id === id).valor_final = 900;
  const r2 = await checkout({ solicitacao_id: id, acao: 'resumo' });
  assert.deepEqual([r2.json.cupom.percentual, r2.json.desconto, r2.json.valor_final], [10, 90, 810]);
  const c = await checkout({ solicitacao_id: id });
  assert.equal(c.status, 200);
  assert.equal(mp.prefs.at(-1).items[0].unit_price, 810);
});

test('cupom por faixa: a plataforma identifica o valor do serviço (10% abaixo de R$ 1.000, 20% a partir de R$ 1.000)', async () => {
  const casos = [[999.99, 10, 100, 899.99], [1000, 20, 200, 800], [1080, 20, 216, 864], [1490, 20, 298, 1192], [600, 10, 60, 540]];
  for (const [i, [valor, pct, desconto, final]] of casos.entries()) {
    const id = await solicitacaoAprovada('cupomfaixaref000000' + i);
    banco.solicitacoes.find((s) => s.id === id).valor_final = valor;
    const r = await checkout({ solicitacao_id: id, acao: 'resumo' });
    assert.deepEqual(r.json.regra_cupom, { percentual: 10, valor_faixa: 1000, percentual_faixa: 20 });
    const a = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: i % 2 ? 'EJNPODJOVENS' : 'AQUIRP' });
    assert.equal(a.status, 200, 'R$ ' + valor);
    assert.deepEqual([a.json.cupom.percentual, a.json.desconto, a.json.valor_final], [pct, desconto, final], 'R$ ' + valor);
    const pag = banco.pagamentos.find((p) => p.solicitacao_id === id);
    assert.deepEqual([pag.cupom_percentual, pag.valor_original, pag.desconto_valor, pag.valor], [pct, valor, desconto, final]);
    const c = await checkout({ solicitacao_id: id });
    assert.equal(mp.prefs.at(-1).items[0].unit_price, final, 'Mercado Pago R$ ' + valor);
    assert.equal(c.status, 200);
  }
});

test('cupom por faixa: o admin muda a faixa ou a % → as cobranças em aberto são recalculadas antes do Mercado Pago', async () => {
  const id = await solicitacaoAprovada('cupomfaixaadminref12');
  banco.solicitacoes.find((s) => s.id === id).valor_final = 1490;
  await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  Object.assign(banco.cupons.find((c) => c.codigo === 'AQUIRP'), { valor_faixa: 2000 }); // 1.490 volta para os 10%
  const c = await checkout({ solicitacao_id: id });
  assert.equal(c.status, 409);
  assert.equal(c.json.codigo, 'cupom_alterado');
  assert.deepEqual([c.json.cupom.percentual, c.json.valor_final], [10, 1341]);
  Object.assign(banco.cupons.find((c) => c.codigo === 'AQUIRP'), { valor_faixa: null, percentual_faixa: null, percentual: 15 });
  const r = await checkout({ solicitacao_id: id, acao: 'resumo' });
  assert.deepEqual([r.json.cupom.percentual, r.json.valor_final], [15, 1266.5]);
  // as regras dos cupons ativos ficaram diferentes: a tela não mostra uma regra única
  assert.equal(r.json.regra_cupom, null);
});

test('cupom renomeado pelo admin: só o novo nome vale; cobrança aberta passa a mostrar o novo nome; paga guarda o antigo', async () => {
  // cobrança paga com AQUIRP antes da troca de nome
  const idPago = await solicitacaoAprovada('cupomrenomepagoref12');
  await checkout({ solicitacao_id: idPago, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  await checkout({ solicitacao_id: idPago });
  const pago = banco.pagamentos.find((p) => p.solicitacao_id === idPago);
  mpPagou(pago.id, 540);
  assert.equal((await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: pago.id } })).json.status, 'pago');
  // cobrança em aberto com AQUIRP aplicado
  const idAberto = await solicitacaoAprovada('cupomrenomeabertoref');
  banco.solicitacoes.find((s) => s.id === idAberto).valor_final = 1490;
  await checkout({ solicitacao_id: idAberto, acao: 'aplicar_cupom', codigo: 'AQUIRP' });

  banco.cupons.find((c) => c.codigo === 'AQUIRP').codigo = 'AQUIRP2027'; // admin renomeou

  // o nome antigo não vale mais em compra nova
  const outra = await solicitacaoAprovada('cupomrenomenovaref12');
  const velho = await checkout({ solicitacao_id: outra, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.equal(velho.status, 422);
  assert.equal(velho.json.codigo, 'cupom_invalido');
  const novo = await checkout({ solicitacao_id: outra, acao: 'aplicar_cupom', codigo: 'aquirp2027' });
  assert.equal(novo.status, 200);
  assert.deepEqual([novo.json.cupom.codigo, novo.json.valor_final], ['AQUIRP2027', 540]);

  // a cobrança aberta: mesmo desconto, novo nome, sem aviso
  const r = await checkout({ solicitacao_id: idAberto, acao: 'resumo' });
  assert.deepEqual([r.json.cupom.codigo, r.json.cupom.percentual, r.json.valor_final, r.json.aviso], ['AQUIRP2027', 20, 1192, null]);
  const pagAberto = banco.pagamentos.find((p) => p.solicitacao_id === idAberto);
  assert.equal(pagAberto.cupom_codigo, 'AQUIRP2027');
  // digitar o novo nome numa cobrança que ainda guarda o antigo: é o mesmo cupom (não é "segundo cupom")
  pagAberto.cupom_codigo = 'AQUIRP';
  const mesmo = await checkout({ solicitacao_id: idAberto, acao: 'aplicar_cupom', codigo: 'AQUIRP2027' });
  assert.equal(mesmo.status, 200);
  assert.deepEqual([mesmo.json.cupom.codigo, mesmo.json.valor_final], ['AQUIRP2027', 1192]);
  // o Mercado Pago recebe o valor com desconto
  const c = await checkout({ solicitacao_id: idAberto });
  assert.equal(c.status, 200);
  assert.equal(mp.prefs.at(-1).items[0].unit_price, 1192);

  // a cobrança já paga guarda o nome usado na época
  assert.deepEqual([pago.status, pago.cupom_codigo, Number(pago.valor)], ['pago', 'AQUIRP', 540]);
});

test('cupom: renovação de plano não aceita cupom; cobrança paga não muda; outro cliente não mexe', async () => {
  const ren = { id: uuid(), cliente_id: USUARIOS['tok-ana'].id, assinatura_id: uuid(), descricao: 'Renovação', valor: 99, status: 'pendente' };
  banco.pagamentos.push(ren);
  const r = await checkout({ pagamento_id: ren.id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.equal(r.status, 422);
  assert.equal(ren.valor, 99);
  const resumo = await checkout({ pagamento_id: ren.id, acao: 'resumo' });
  assert.equal(resumo.json.aceita_cupom, false);

  const id = await solicitacaoAprovada('cupomalheioref123456');
  const alheio = await checkout({ solicitacao_id: id, acao: 'aplicar_cupom', codigo: 'AQUIRP' }, 'tok-bia');
  assert.equal(alheio.status, 404);

  const acao = await checkout({ solicitacao_id: id, acao: 'apagar_tudo' });
  assert.equal(acao.status, 400);
});

// ---- cupom digitado no "Monte sua solução" do site (sql/40) ----
test('cupom do site: GET público confere o código (CORS só para o site) e devolve só a regra', async () => {
  const ok = await chamar('solicitacoes', { metodo: 'GET', url: '/api/solicitacoes?cupom=%20aquirp%20', headers: { origin: 'https://www.cmkcogit.com.br' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { ok: true, valido: true, cupom: { codigo: 'AQUIRP', percentual: 10, valor_faixa: 1000, percentual_faixa: 20 } });
  // sem id, sem ativo e sem nada da cobrança
  assert.equal(ok.json.cupom.id, undefined);
  const cab = await (async () => {
    const handler = (await import('../api/solicitacoes.js')).default;
    const res = { cabecalhos: {}, setHeader(k, v) { this.cabecalhos[k.toLowerCase()] = v; }, end() {} };
    await handler({ method: 'GET', url: '/api/solicitacoes?cupom=AQUIRP', headers: { origin: 'https://www.cmkcogit.com.br' } }, res);
    const res2 = { cabecalhos: {}, setHeader(k, v) { this.cabecalhos[k.toLowerCase()] = v; }, end() {} };
    await handler({ method: 'GET', url: '/api/solicitacoes?cupom=AQUIRP', headers: { origin: 'https://malicioso.example' } }, res2);
    return [res.cabecalhos['access-control-allow-origin'], res2.cabecalhos['access-control-allow-origin'], res.cabecalhos['cache-control']];
  })();
  assert.deepEqual(cab, ['https://www.cmkcogit.com.br', undefined, 'no-store']);

  for (const codigo of ['ANTIGO20', 'NAOEXISTE', 'a', '<script>']) {
    const r = await chamar('solicitacoes', { metodo: 'GET', url: '/api/solicitacoes?cupom=' + encodeURIComponent(codigo) });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.valido, r.json.cupom], [false, undefined], codigo);
  }
  const vazio = await chamar('solicitacoes', { metodo: 'GET', url: '/api/solicitacoes' });
  assert.equal(vazio.status, 400);
  // o resto da rota continua exigindo login
  assert.equal((await chamar('solicitacoes', { metodo: 'PUT' })).status, 405);
  assert.equal((await chamar('solicitacoes', { corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }]) } })).status, 401);
});

test('cupom do site: vai no cfg, fica guardado na solicitação e é aplicado sozinho na cobrança (faixa pelo valor aprovado)', async () => {
  banco.profiles.push({ id: uuid(), role: 'admin' });
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: { ...cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'cupomdositeref123456'), cupom: ' aquirp ' } } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.json.cupom, { codigo: 'AQUIRP', guardado: true });
  const s = banco.solicitacoes.find((x) => x.id === r.json.solicitacao.id);
  assert.equal(s.cupom_codigo, 'AQUIRP');
  assert.equal(s.cupom_id, banco.cupons.find((c) => c.codigo === 'AQUIRP').id);
  assert.match(banco.notificacoes.map((n) => n.mensagem).join(' '), /Cupom do site: AQUIRP/);

  // a CMK aprova R$ 1.200 → 20%
  aprovarPelaCmk(s.id);
  s.valor_final = 1200;
  const res = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.equal(res.status, 200);
  assert.deepEqual([res.json.valor_original, res.json.desconto, res.json.valor_final], [1200, 240, 960]);
  assert.deepEqual(res.json.cupom, { codigo: 'AQUIRP', percentual: 20 });
  assert.equal(res.json.aviso_tipo, 'ok');
  assert.match(res.json.aviso, /AQUIRP que você usou no site foi aplicado/);

  // o cliente remove: não volta sozinho
  const rem = await checkout({ pagamento_id: res.json.pagamento_id, acao: 'remover_cupom' });
  assert.equal(rem.json.valor_final, 1200);
  const de2 = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.deepEqual([de2.json.cupom, de2.json.valor_final, de2.json.aviso], [null, 1200, null]);
  assert.equal(banco.pagamentos.filter((p) => p.solicitacao_id === s.id).length, 1);
  assert.ok(s.cupom_removido_em, 'fica registrado que o cliente tirou o cupom do site');
  // nem quando a CMK muda o valor ele volta sozinho; digitado, ainda vale
  s.valor_final = 900;
  const de3 = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.deepEqual([de3.json.cupom, de3.json.valor_final, de3.json.aviso], [null, 900, null]);
  const dig = await checkout({ solicitacao_id: s.id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.deepEqual([dig.status, dig.json.valor_final], [200, 810]);
});

test('cupom do site: desativado antes da cobrança não aplica e avisa; inválido no cfg não é guardado', async () => {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: { ...cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'cupomdesativref12345'), cupom: 'EJNPODJOVENS' } } });
  const s = banco.solicitacoes.find((x) => x.id === r.json.solicitacao.id);
  assert.equal(s.cupom_codigo, 'EJNPODJOVENS');
  banco.cupons.find((c) => c.codigo === 'EJNPODJOVENS').ativo = false;
  aprovarPelaCmk(s.id);
  const res = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.deepEqual([res.json.cupom, res.json.valor_final, res.json.aviso_tipo], [null, 600, 'erro']);
  assert.match(res.json.aviso, /EJNPODJOVENS que você usou no site não está mais disponível/);

  for (const [ref, cupom] of [['cupomruimref12345678', 'ANTIGO20'], ['cupomlixoref12345678', '<b>x</b>'], ['cupomnumref123456789', 123]]) {
    const x = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: { ...cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], ref), cupom } } });
    assert.equal(x.status, 201, String(cupom));
    const sx = banco.solicitacoes.find((y) => y.id === x.json.solicitacao.id);
    assert.deepEqual([sx.cupom_id, sx.cupom_codigo], [undefined, undefined]);
    assert.deepEqual(x.json.cupom, cupom === 'ANTIGO20' ? { codigo: 'ANTIGO20', guardado: false } : undefined);
  }
});

test('cupom: com o desconto o valor não pode ficar abaixo de R$ 1,00 — explica o motivo (não diz "indisponível")', async () => {
  // cupom do site numa compra aprovada por R$ 1,00 (10% → R$ 0,90)
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: { ...cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'cupomminimoref123456'), cupom: 'AQUIRP' } } });
  const s = banco.solicitacoes.find((x) => x.id === r.json.solicitacao.id);
  aprovarPelaCmk(s.id);
  s.valor_final = 1;
  const res = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.equal(res.status, 200);
  assert.deepEqual([res.json.cupom, res.json.valor_final, res.json.aviso_tipo], [null, 1, 'erro']);
  assert.match(res.json.aviso, /AQUIRP que você usou no site não se aplica a esta compra: .*mínimo de R\$ 1,00/);
  assert.doesNotMatch(res.json.aviso, /não está mais disponível/);

  // digitado na etapa de pagamento: 422 com o mesmo motivo
  const a = await checkout({ pagamento_id: res.json.pagamento_id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.equal(a.status, 422);
  assert.match(a.json.erro || a.json.mensagem || JSON.stringify(a.json), /mínimo de R\$ 1,00/);
  assert.equal(banco.pagamentos.find((p) => p.id === res.json.pagamento_id).valor, 1);

  // a CMK muda para R$ 2,00 → ao abrir o pagamento de novo, o cupom do site entra SOZINHO (R$ 1,80)
  s.valor_final = 2;
  const ok = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.deepEqual([ok.json.valor_original, ok.json.desconto, ok.json.valor_final], [2, 0.2, 1.8]);
  assert.deepEqual([ok.json.cupom, ok.json.aviso_tipo], [{ codigo: 'AQUIRP', percentual: 10 }, 'ok']);
  assert.match(ok.json.aviso, /AQUIRP que você usou no site foi aplicado/);
  // digitar de novo o mesmo cupom não muda nada
  const a2 = await checkout({ pagamento_id: res.json.pagamento_id, acao: 'aplicar_cupom', codigo: 'AQUIRP' });
  assert.equal(a2.status, 200);
  assert.deepEqual([a2.json.valor_original, a2.json.desconto, a2.json.valor_final], [2, 0.2, 1.8]);
  assert.equal(banco.pagamentos.filter((p) => p.solicitacao_id === s.id).length, 1);

  // a CMK baixa o valor para R$ 1,00 com o cupom aplicado: o cupom sai e o cliente é avisado
  s.valor_final = 1;
  const baixo = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.deepEqual([baixo.json.cupom, baixo.json.valor_final, baixo.json.aviso_tipo], [null, 1, 'erro']);
  assert.match(baixo.json.aviso, /AQUIRP .*não se aplica .*mínimo de R\$ 1,00/);
  // e volta para R$ 2,00: o cupom do site entra de novo, sozinho
  s.valor_final = 2;
  const volta = await checkout({ solicitacao_id: s.id, acao: 'resumo' });
  assert.deepEqual([volta.json.valor_final, volta.json.aviso_tipo], [1.8, 'ok']);
});

test('cupom do site: a mesma seleção volta do site com cupom → guarda na solicitação existente (sem duplicar)', async () => {
  const cfg = cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], 'cupomdepoisref123456');
  const a = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg } });
  const b = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: { ...cfg, cupom: 'AQUIRP' } } });
  assert.deepEqual([b.status, b.json.nova, b.json.solicitacao.id, b.json.cupom], [200, false, a.json.solicitacao.id, { codigo: 'AQUIRP', guardado: true }]);
  assert.equal(b.json.solicitacao.cupom_id, undefined);
  assert.equal(banco.solicitacoes.length, 1);
  assert.equal(banco.solicitacoes[0].cupom_codigo, 'AQUIRP');
});

// ---------------------------------------------------------------------
// Pagamento na plataforma (pagar.html + Payment Brick) e reembolso (sql/42)
// ---------------------------------------------------------------------
async function cobrancaAprovada(ref = 'refpagarplataforma01') {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], ref) } });
  aprovarPelaCmk(r.json.solicitacao.id);
  const res = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: r.json.solicitacao.id, acao: 'resumo' } });
  return res.json;
}
const pagarNaPlataforma = (pagamento_id, tipo, dados, token = 'tok-ana') =>
  chamar('checkout', { token, corpo: { pagamento_id, acao: 'pagar_plataforma', tipo, dados, chave: crypto.randomUUID() } });
const reembolso = (token, corpo, metodo = 'POST') =>
  chamar('verificar-pagamento', { token, corpo, metodo, url: '/api/verificar-pagamento?rota=reembolso' });

test('pagar na plataforma: sem MP_PUBLIC_KEY fica desligado (o Checkout Pro continua)', async () => {
  delete process.env.MP_PUBLIC_KEY;
  const resumo = await cobrancaAprovada();
  assert.equal(resumo.pagar_na_plataforma, false);
  const r = await pagarNaPlataforma(resumo.pagamento_id, 'bank_transfer', { payment_method_id: 'pix', transaction_amount: 600 });
  assert.equal(r.status, 409);
  assert.equal(mp.criados.length, 0);
});

test('pagar na plataforma: cartão aprovado vira projeto; o valor é o do banco; dados do cartão só como token', async () => {
  process.env.MP_PUBLIC_KEY = 'APP_USR-publica-teste';
  try {
    const resumo = await cobrancaAprovada();
    assert.equal(resumo.pagar_na_plataforma, true);
    // valor adulterado no navegador: recusado antes de ir ao Mercado Pago
    const adulterado = await pagarNaPlataforma(resumo.pagamento_id, 'credit_card', { token: 'tok1234567890abcdef', payment_method_id: 'visa', installments: 1, transaction_amount: 1 });
    assert.equal(adulterado.status, 409);
    assert.equal(adulterado.json.codigo, 'valor_alterado');
    assert.equal(mp.criados.length, 0);
    // outra pessoa não paga a cobrança da Ana
    const alheio = await pagarNaPlataforma(resumo.pagamento_id, 'credit_card', { token: 'tok1234567890abcdef', payment_method_id: 'visa', installments: 1 }, 'tok-bia');
    assert.equal(alheio.status, 404);

    const r = await pagarNaPlataforma(resumo.pagamento_id, 'credit_card', {
      token: 'tok1234567890abcdef', payment_method_id: 'visa', issuer_id: '25', installments: 3, transaction_amount: 600,
      payer: { email: 'ana@ex.com', identification: { type: 'CPF', number: '529.982.247-25' } }
    });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.status, r.json.resultado, r.json.metodo, r.json.parcelas], ['approved', 'pago', 'cartao', 3]);
    const enviado = mp.criados[0];
    assert.equal(enviado.corpo.transaction_amount, 600);
    assert.equal(enviado.corpo.external_reference, resumo.pagamento_id);
    assert.deepEqual(enviado.corpo.payer.identification, { type: 'CPF', number: '52998224725' });
    assert.equal(enviado.corpo.notification_url, 'https://app.cmkcogit.com.br/api/mp-webhook?source_news=webhooks');
    assert.match(enviado.chave, new RegExp('^cmk-pay-' + resumo.pagamento_id + '-'));
    assert.equal(banco.pagamentos[0].status, 'pago');
    assert.equal(banco.projetos.length, 1);
    assert.equal(banco.pagamento_eventos.at(-1).origem, 'plataforma');
  } finally {
    delete process.env.MP_PUBLIC_KEY;
  }
});

test('pagar na plataforma: Pix mostra o QR Code, aparece de novo no resumo e é cancelado ao trocar o cupom', async () => {
  process.env.MP_PUBLIC_KEY = 'APP_USR-publica-teste';
  try {
    const resumo = await cobrancaAprovada();
    const r = await pagarNaPlataforma(resumo.pagamento_id, 'bank_transfer', { payment_method_id: 'pix', transaction_amount: 600, payer: { email: 'ana@ex.com' } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.status, r.json.metodo], ['pending', 'pix']);
    assert.equal(r.json.pix.copia_e_cola, '00020126pixcopiaecola');
    // o Pix vence em 1 hora
    const vence = Date.parse(mp.criados[0].corpo.date_of_expiration) - Date.now();
    assert.ok(vence > 55 * 60_000 && vence <= 60 * 60_000);

    // reabrir a página: o mesmo Pix aparece
    const de_novo = await chamar('checkout', { token: 'tok-ana', corpo: { pagamento_id: resumo.pagamento_id, acao: 'resumo' } });
    assert.equal(de_novo.json.em_andamento.pix.copia_e_cola, '00020126pixcopiaecola');

    // cupom muda o valor: o Pix antigo é cancelado no Mercado Pago
    const cupom = await chamar('checkout', { token: 'tok-ana', corpo: { pagamento_id: resumo.pagamento_id, acao: 'aplicar_cupom', codigo: 'AQUIRP' } });
    assert.equal(cupom.status, 200);
    assert.equal(mp.pagamentos[0].status, 'cancelled');
    const depois = await chamar('checkout', { token: 'tok-ana', corpo: { pagamento_id: resumo.pagamento_id, acao: 'resumo' } });
    assert.equal(depois.json.em_andamento, null);

    // pagou o Pix novo: a verificação (que a página faz sozinha) confirma
    const pix2 = await pagarNaPlataforma(resumo.pagamento_id, 'bank_transfer', { payment_method_id: 'pix', transaction_amount: 540 });
    mp.pagamentos.find((p) => String(p.id) === pix2.json.mp_payment_id).status = 'approved';
    const v = await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: resumo.pagamento_id, payment_id: pix2.json.mp_payment_id } });
    assert.equal(v.json.status, 'pago');
  } finally {
    delete process.env.MP_PUBLIC_KEY;
  }
});

test('pagar na plataforma: cartão recusado não libera nada e o cliente pode tentar de novo', async () => {
  process.env.MP_PUBLIC_KEY = 'APP_USR-publica-teste';
  try {
    const resumo = await cobrancaAprovada();
    const r = await pagarNaPlataforma(resumo.pagamento_id, 'credit_card', { token: 'tokrecusa1234567890', payment_method_id: 'master', installments: 1 });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.status, r.json.status_detalhe], ['rejected', 'cc_rejected_insufficient_amount']);
    assert.equal(banco.pagamentos[0].status, 'pendente');
    const boletoSemEndereco = await pagarNaPlataforma(resumo.pagamento_id, 'ticket', { payment_method_id: 'bolbradesco', payer: { first_name: 'Ana' } });
    assert.equal(boletoSemEndereco.status, 400);
    assert.equal(boletoSemEndereco.json.codigo, 'endereco_incompleto');
  } finally {
    delete process.env.MP_PUBLIC_KEY;
  }
});

test('reembolso: cliente pede (motivo + prazo), não duplica, admin aprova e o Mercado Pago estorna', async () => {
  const resumo = await cobrancaAprovada('refreembolso00000001');
  const pago = mpPagou(resumo.pagamento_id, 600);
  await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: resumo.pagamento_id, payment_id: String(pago.id) } });
  assert.equal(banco.pagamentos[0].status, 'pago');

  const pol = await reembolso('tok-ana', undefined, 'GET');
  assert.equal(pol.status, 200);
  assert.equal(pol.json.politica.prazoRespostaDiasUteis, 5);

  const semMotivo = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id });
  assert.equal(semMotivo.status, 400);
  const outroSemTexto = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'outro', detalhes: 'ok' });
  assert.equal(outroSemTexto.status, 400);
  const alheio = await reembolso('tok-bia', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'desistencia' });
  assert.equal(alheio.status, 404);

  const ped = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'desistencia', detalhes: 'Mudei de ideia.' });
  assert.equal(ped.status, 201);
  assert.equal(ped.json.pedido.status, 'solicitado');
  assert.equal(ped.json.pedido.codigo, 'REE-2026-0001');
  assert.match(ped.json.pedido.responder_ate, /^\d{4}-\d{2}-\d{2}$/);
  const dup = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'atraso' });
  assert.equal(dup.status, 409);

  // cliente não decide; admin sim
  const clienteAprova = await reembolso('tok-ana', { acao: 'aprovar', reembolso_id: ped.json.pedido.id });
  assert.equal(clienteAprova.status, 403);
  banco.profiles.find((p) => p.id === USUARIOS['tok-bia'].id).role = 'admin';
  const analise = await reembolso('tok-bia', { acao: 'analisar', reembolso_id: ped.json.pedido.id });
  assert.equal(analise.json.pedido.status, 'em_analise');
  const ok = await reembolso('tok-bia', { acao: 'aprovar', reembolso_id: ped.json.pedido.id, resposta: 'Tudo certo.' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.pedido.status, 'estornado');
  assert.deepEqual(mp.estornos, [{ id: String(pago.id), chave: 'cmk-ref-' + ped.json.pedido.id }]);
  assert.equal(banco.pagamentos[0].status, 'reembolsado');
  // decidido não decide de novo (e não estorna duas vezes)
  const de_novo = await reembolso('tok-bia', { acao: 'aprovar', reembolso_id: ped.json.pedido.id });
  assert.equal(de_novo.status, 409);
  assert.equal(mp.estornos.length, 1);
});

test('reembolso: recusa exige explicação; cliente cancela o próprio pedido; cobrança não paga não pede', async () => {
  const resumo = await cobrancaAprovada('refreembolso00000002');
  const naoPaga = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'desistencia' });
  assert.equal(naoPaga.status, 409);

  const pago = mpPagou(resumo.pagamento_id, 600);
  await chamar('verificar-pagamento', { token: 'tok-ana', corpo: { pagamento_id: resumo.pagamento_id, payment_id: String(pago.id) } });
  banco.profiles.find((p) => p.id === USUARIOS['tok-bia'].id).role = 'admin';

  const p1 = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'nao_atendeu' });
  const curta = await reembolso('tok-bia', { acao: 'recusar', reembolso_id: p1.json.pedido.id, resposta: 'não' });
  assert.equal(curta.status, 400);
  const rec = await reembolso('tok-bia', { acao: 'recusar', reembolso_id: p1.json.pedido.id, resposta: 'O site já foi entregue e aprovado por você.' });
  assert.equal(rec.json.pedido.status, 'recusado');
  assert.equal(mp.estornos.length, 0);

  // recusado não bloqueia um pedido novo; o cliente pode cancelar enquanto não decidido
  const p2 = await reembolso('tok-ana', { acao: 'solicitar', pagamento_id: resumo.pagamento_id, motivo: 'outro', detalhes: 'Quero rever a decisão.' });
  assert.equal(p2.status, 201);
  const canc = await reembolso('tok-ana', { acao: 'cancelar', reembolso_id: p2.json.pedido.id });
  assert.equal(canc.json.pedido.status, 'cancelado');
  const lista = await reembolso('tok-ana', undefined, 'GET');
  assert.deepEqual(lista.json.pedidos.map((r) => r.status).sort(), ['cancelado', 'recusado']);
  assert.equal(banco.pagamentos[0].status, 'pago');
});

// ---------------------------------------------------------------------
// Auditoria de segurança (sql/43 a 45)
// ---------------------------------------------------------------------
async function aprovadaPor(ref, valor) {
  const r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { cfg: cfgSite([{ id: 'landing-page', modelo: 'modelos-prontos' }], ref) } });
  const s = banco.solicitacoes.find((x) => x.id === r.json.solicitacao.id);
  Object.assign(s, { status: 'aguardando_pagamento', valor_final: valor });
  return s;
}

test('a CMK muda o valor: o link antigo vence e o Pix em aberto é cancelado no Mercado Pago', async () => {
  const s = await aprovadaPor('mudouvalor1234567890', 600);
  const link = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id } });
  assert.equal(link.status, 200);
  process.env.MP_PUBLIC_KEY = 'APP_USR-publica';
  try {
    const pix = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id, acao: 'pagar_plataforma', chave: crypto.randomUUID(), tipo: 'bank_transfer', dados: { payment_method_id: 'pix' } } });
    assert.equal(pix.status, 200);
    s.valor_final = 900;
    const novo = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id, acao: 'resumo' } });
    assert.equal(novo.json.valor_final, 900);
    assert.deepEqual(mp.vencidas, ['pref-1']);
    assert.equal(mp.pagamentos[0].status, 'cancelled');
  } finally { delete process.env.MP_PUBLIC_KEY; }
});

test('valor aprovado muda no meio do checkout: nenhum link é criado com o preço antigo', async () => {
  const s = await aprovadaPor('corridapreco12345678', 600);
  const original = globalThis.fetch;
  globalThis.fetch = async (url, op) => {
    const r = await original(url, op);
    // logo depois de a cobrança nascer com R$ 600, a equipe grava R$ 900
    if (String(url).endsWith('/rest/v1/pagamentos') && op.method === 'POST') s.valor_final = 900;
    return r;
  };
  try {
    const c = await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id } });
    assert.equal(c.status, 409);
    assert.equal(c.json.codigo, 'valor_alterado');
    assert.equal(mp.prefs.length, 0);
  } finally { globalThis.fetch = original; }
  assert.equal((await chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id } })).status, 200);
  assert.equal(mp.prefs[0].items[0].unit_price, 900);
});

test('cupom: código errado demais bloqueia (visitante por endereço, cliente por conta); código certo não conta', async () => {
  const ver = (codigo, ip) => chamar('solicitacoes', { metodo: 'GET', url: '/api/solicitacoes?cupom=' + codigo, headers: { 'x-real-ip': ip } });
  for (let i = 0; i < 30; i++) assert.equal((await ver('AQUIRP', '1.1.1.1')).json.valido, true);
  for (let i = 0; i < 15; i++) assert.equal((await ver('CHUTE' + i, '1.1.1.1')).json.valido, false);
  assert.equal((await ver('AQUIRP', '1.1.1.1')).status, 429);
  assert.equal((await ver('AQUIRP', '2.2.2.2')).json.valido, true);
  assert.ok(banco.tentativas.every((t) => !t.chave.includes('1.1.1.1'))); // o IP nunca é guardado

  const s = await aprovadaPor('limitecupom123456789', 600);
  const tentar = (codigo) => chamar('checkout', { token: 'tok-ana', corpo: { solicitacao_id: s.id, acao: 'aplicar_cupom', codigo } });
  for (let i = 0; i < 15; i++) assert.equal((await tentar('ERRADO' + i)).status, 422);
  assert.equal((await tentar('AQUIRP')).status, 429);
});

test('reenviar tem limite por hora; a criação recusada pelo banco (sql/45) responde 429', async () => {
  const s = await aprovadaPor('limitereenvio1234567', 600);
  let r;
  for (let i = 0; i < 20; i++) { r = await chamar('solicitacoes', { token: 'tok-ana', corpo: { acao: 'reenviar', solicitacao_id: s.id, mensagem: 'oi' } }); if (r.status !== 200) break; }
  assert.equal(r.status, 429);
  assert.equal(banco.solicitacao_versoes.length, 15);

  const original = globalThis.fetch;
  globalThis.fetch = async (url, op = {}) => (String(url).endsWith('/rest/v1/solicitacoes') && op.method === 'POST' ? resposta(429, { code: 'PT429', message: 'limite_solicitacoes_hora' }) : original(url, op));
  try {
    assert.equal((await chamar('solicitacoes', { token: 'tok-bia', corpo: { cfg: cfgSite([{ id: 'portfolio', modelo: 'modelos-prontos' }], 'limitebanco123456789') } })).status, 429);
  } finally { globalThis.fetch = original; }
});
