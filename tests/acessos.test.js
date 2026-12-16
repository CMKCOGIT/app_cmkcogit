// Aviso por e-mail quando um cliente acessa a plataforma (lib/acessos.js, sql/39).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { emailAcessoCliente, descreverDispositivo, nomePagina, EMAIL_AVISO_ACESSO } from '../lib/acessos.js';

const SUPA = 'https://teste.supabase.co';
Object.assign(process.env, { SUPABASE_URL: SUPA, SUPABASE_SERVICE_ROLE_KEY: 'service', APP_URL: 'https://app.cmkcogit.com.br' });
const { default: handler } = await import('../api/notificacoes.js');

const CLIENTE = { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'ana@ex.com' };
const ADMIN = { id: 'dddddddd-0000-4000-8000-000000000009', email: 'equipe@ex.com' };
const TOKENS = { 'tok-ana': CLIENTE, 'tok-adm': ADMIN };
const UA_CELULAR = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
let banco, emails, relogio, resendFalha;

beforeEach(() => {
  delete process.env.RESEND_API_KEY; delete process.env.EMAIL_FROM;
  relogio = Date.parse('2026-12-16T13:00:00Z');
  resendFalha = false;
  emails = [];
  banco = {
    profiles: [
      { id: CLIENTE.id, nome: 'Ana <Souza>', email: CLIENTE.email, telefone: '(17) 99123-4567', role: 'cliente', cadastro_concluido_em: '2026-01-01' },
      { id: ADMIN.id, nome: 'Equipe', email: ADMIN.email, role: 'admin', cadastro_concluido_em: '2026-01-01' }
    ],
    acessos_clientes: [],
    solicitacoes: [{ cliente_id: CLIENTE.id, status: 'aguardando_pagamento' }, { cliente_id: CLIENTE.id, status: 'em_validacao' }, { cliente_id: CLIENTE.id, status: 'paga' }],
    pagamentos: [{ cliente_id: CLIENTE.id, status: 'pendente', valor: 1192 }],
    projetos: [{ cliente_id: CLIENTE.id, status_projeto: 'em_andamento' }, { cliente_id: CLIENTE.id, status_projeto: 'concluido' }]
  };
});

const ok = (d, s = 200) => new Response(d === undefined ? '' : JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });
function filtrar(linhas, params) {
  return linhas.filter((l) => [...params].every(([k, v]) => {
    if (['select', 'limit', 'order'].includes(k)) return true;
    const [op, ...r] = v.split('.'); const val = r.join('.');
    if (op === 'eq') return String(l[k]) === val;
    throw new Error('operador não simulado ' + op);
  }));
}
// imita registrar_acesso_cliente (sql/39): acesso novo só depois de 30 min sem sinal
function registrarNoBanco({ p_cliente, p_pagina, p_dispositivo, p_janela_min }) {
  const atual = banco.acessos_clientes.filter((a) => a.cliente_id === p_cliente && relogio - a.ultimo_sinal_em < p_janela_min * 60000).at(-1);
  if (atual) { atual.ultimo_sinal_em = relogio; return null; }
  const novo = { id: banco.acessos_clientes.length + 1, cliente_id: p_cliente, created_at: new Date(relogio).toISOString(), ultimo_sinal_em: relogio, pagina: p_pagina, dispositivo: p_dispositivo, email_status: 'pendente' };
  banco.acessos_clientes.push(novo);
  return novo.id;
}
globalThis.fetch = async (url, op = {}) => {
  const u = new URL(url);
  const corpo = op.body ? JSON.parse(op.body) : undefined;
  if (u.origin === 'https://api.resend.com') {
    if (resendFalha) return ok({ message: 'falhou' }, 500);
    emails.push(corpo); return ok({ id: 'e' + emails.length });
  }
  if (u.origin !== SUPA) throw new Error('fetch não simulado ' + url);
  if (u.pathname === '/auth/v1/user') {
    const t = TOKENS[(op.headers.Authorization || '').replace('Bearer ', '')];
    return t ? ok(t) : ok({ msg: 'x' }, 401);
  }
  if (u.pathname === '/rest/v1/rpc/registrar_acesso_cliente') return ok(registrarNoBanco(corpo));
  const tabela = u.pathname.replace('/rest/v1/', '');
  const linhas = banco[tabela];
  if (!linhas) throw new Error('tabela não simulada ' + tabela);
  const sel = filtrar(linhas, u.searchParams);
  if ((op.method || 'GET') === 'GET') {
    const ord = u.searchParams.get('order');
    return ok(ord && ord.endsWith('.desc') ? [...sel].reverse() : sel);
  }
  if (op.method === 'PATCH') { sel.forEach((l) => Object.assign(l, corpo)); return ok(sel); }
  throw new Error('método não simulado ' + op.method);
};

async function acessar(token, corpo = { acao: 'registrar_acesso', pagina: 'inicio.html' }, ua = UA_CELULAR) {
  const res = { statusCode: 0, corpo: null, setHeader() {}, end(b) { this.corpo = b ? JSON.parse(b) : null; } };
  await handler({ method: 'POST', url: '/api/notificacoes', headers: { authorization: 'Bearer ' + token, 'user-agent': ua }, body: corpo }, res);
  return res;
}
const minutos = (n) => { relogio += n * 60000; };
const configurarResend = () => Object.assign(process.env, { RESEND_API_KEY: 're_teste', EMAIL_FROM: 'CMKCOGIT <avisos@cmkcogit.com.br>' });

test('cliente acessa: e-mail para contato@cmkcogit.com.br com dados do cliente, responder vai para o cliente', async () => {
  configurarResend();
  const r = await acessar('tok-ana');
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.corpo, { ok: true, novo: true });
  assert.equal(emails.length, 1);
  const e = emails[0];
  assert.deepEqual(e.to, [EMAIL_AVISO_ACESSO]);
  assert.equal(EMAIL_AVISO_ACESSO, 'contato@cmkcogit.com.br');
  assert.equal(e.reply_to, 'ana@ex.com');
  assert.equal(e.from, 'CMKCOGIT <avisos@cmkcogit.com.br>');
  assert.match(e.subject, /^Acesso à plataforma: Ana <Souza> — 16\/12\/2026 às 10:00$/);
  assert.match(e.text, /Celular · Android · Chrome/);
  assert.match(e.text, /Entrou por: Início/);
  assert.match(e.text, /primeiro acesso registrado/);
  assert.match(e.text, /Aprovadas aguardando pagamento: 1/);
  assert.match(e.text, /Em aberto para pagar: R\$\s1\.192,00/);
  // identidade visual e segurança do HTML
  assert.match(e.html, /cogit-logo-email-escuro\.png/);
  assert.match(e.html, /#1A2C52/);
  assert.match(e.html, /Ana &lt;Souza&gt; entrou na plataforma/);
  assert.doesNotMatch(e.html, /<Souza>/);
  assert.match(e.html, /https:\/\/wa\.me\/5517991234567/);
  assert.equal(banco.acessos_clientes[0].email_status, 'enviado');
  assert.equal(banco.acessos_clientes[0].dispositivo, 'Celular · Android · Chrome');
});

test('mesmo acesso: navegar e recarregar em até 30 min não repete o e-mail; depois de 30 min sem sinal, novo acesso avisa de novo', async () => {
  configurarResend();
  await acessar('tok-ana');
  minutos(10); await acessar('tok-ana', { acao: 'registrar_acesso', pagina: 'pagamentos.html' });
  minutos(25); await acessar('tok-ana'); // 35 min do início, mas só 25 do último sinal: mesmo acesso
  assert.equal(emails.length, 1);
  minutos(31);
  const r = await acessar('tok-ana', { acao: 'registrar_acesso', pagina: 'continuar.html' });
  assert.equal(r.corpo.novo, true);
  assert.equal(emails.length, 2);
  assert.match(emails[1].text, /Entrou por: Minhas solicitações/);
  assert.match(emails[1].text, /Acesso anterior: 16\/12\/2026 às 10:00/);
  assert.equal(banco.acessos_clientes.length, 2);
});

test('administrador acessando não gera aviso', async () => {
  configurarResend();
  const r = await acessar('tok-adm');
  assert.deepEqual(r.corpo, { ok: true, novo: false });
  assert.equal(emails.length, 0);
  assert.equal(banco.acessos_clientes.length, 0);
});

test('sem login: 401; cadastro incompleto: 403; nada é registrado', async () => {
  configurarResend();
  assert.equal((await acessar('tok-falso')).statusCode, 401);
  banco.profiles[0].cadastro_concluido_em = null;
  assert.equal((await acessar('tok-ana')).statusCode, 403);
  assert.equal(emails.length, 0);
  assert.equal(banco.acessos_clientes.length, 0);
});

test('sem Resend configurado ou com falha no envio: o cliente não percebe (200) e o status fica registrado', async () => {
  const r = await acessar('tok-ana');
  assert.deepEqual([r.statusCode, r.corpo.novo], [200, true]);
  assert.equal(banco.acessos_clientes[0].email_status, 'sem_configuracao');
  configurarResend(); resendFalha = true; minutos(40);
  const r2 = await acessar('tok-ana');
  assert.deepEqual([r2.statusCode, r2.corpo.novo], [200, true]);
  assert.equal(banco.acessos_clientes[1].email_status, 'erro');
});

test('página desconhecida não é gravada como veio do navegador', async () => {
  configurarResend();
  await acessar('tok-ana', { acao: 'registrar_acesso', pagina: '<script>x</script>' });
  assert.equal(banco.acessos_clientes[0].pagina, null);
  assert.match(emails[0].text, /Entrou por: Início/);
});

test('descrição do dispositivo e nomes das páginas', () => {
  assert.equal(descreverDispositivo('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'), 'Celular · iOS · Safari');
  assert.equal(descreverDispositivo('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), 'Computador · Windows · Edge');
  assert.equal(descreverDispositivo(''), 'Não identificado');
  assert.equal(nomePagina('/pagamentos.html?mp=sucesso'), 'Pagamentos');
  assert.equal(nomePagina('admin.html'), null);
  const m = emailAcessoCliente({ cliente: { nome: '', email: 'x@y.com' }, quando: '2026-12-16T13:00:00Z' });
  assert.match(m.assunto, /Cliente sem nome/);
  assert.doesNotMatch(m.html, /Chamar no WhatsApp/); // sem telefone, sem botão
});
