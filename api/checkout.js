// POST /api/checkout   (cliente logado)
// Corpo: { solicitacao_id }  ou  { pagamento_id }, mais o opcional acao:
//   (sem acao)      cria (ou reaproveita) a cobrança e a preferência do Mercado Pago e
//                   devolve o link de pagamento
//   'resumo'        etapa de pagamento: valor original, cupom, desconto e valor final
//   'aplicar_cupom' { codigo }: valida o cupom no banco e grava o desconto na cobrança
//   'remover_cupom' tira o cupom da cobrança (volta ao valor original)
//   'pagar_plataforma' { tipo, dados, chave }: pagamento DENTRO da plataforma (pagar.html). O
//                   formulário do Mercado Pago (Payment Brick) devolve os dados (cartão vira token
//                   no navegador) e aqui o pagamento é criado em POST /v1/payments. Devolve o status
//                   e, para Pix/boleto, o QR Code ou o boleto para a tela da CMK mostrar.
// O 'resumo' também devolve em_andamento: Pix/boleto já gerado e ainda não pago (a tela mostra de novo).
// Solicitação que veio do site com cupom (sql/40): o cupom é aplicado sozinho na cobrança (na criação e,
// enquanto ela estiver sem cupom, a cada abertura), até o cliente remover (sql/41).
// O VALOR SEMPRE vem do banco, nunca do navegador. Cupons: lib/cupons.js (sql/36).
// (As ações de cupom ficam aqui porque o plano Hobby da Vercel aceita só 12 arquivos em api/.)
import { criarDb } from '../lib/supabase.js';
import { json, erro, lerCorpo, exigirUsuario, exigirCadastroCompleto, registrarErro, UUID, urlApp, urlPublica } from '../lib/http.js';
import { criarPreferencia, linkDaPreferencia, ErroPagamento, montarPagamento, criarPagamento, cancelarPagamentoMp, dadosParaCliente, buscarPagamento, aplicarNoBanco, buscarPorReferencia, invalidarNoMp, PENDENTES_MP } from '../lib/mercadopago.js';
import { texto } from '../lib/selecao.js';
import { blackVencida } from '../lib/black-config.js';
import { ErroCupom, aplicarCupom, removerCupom, conferirCupom, resumoCobranca, trocarBase, baseDaCobranca, regraDosCupons, aplicarCupomDoSite } from '../lib/cupons.js';
import { reservarTentativaCupom, MSG_MUITAS_TENTATIVAS } from '../lib/limites.js';

const ACOES = ['pagar', 'resumo', 'aplicar_cupom', 'remover_cupom', 'pagar_plataforma'];

const PRAZO_BLACK = 'O prazo para pagar com o preço da Black da Cogit terminou. Fale com a equipe pela plataforma para refazer o orçamento.';

// Validade do link do Mercado Pago e por quanto tempo ele é reaproveitado (com folga antes de vencer)
const VALIDADE_LINK_MS = 72 * 3600_000;
const REUSO_LINK_MS = 48 * 3600_000;

export default async function handler(req, res) {
  if (req.method !== 'POST') return erro(res, 405, 'Método não permitido.');

  let db;
  try { db = criarDb(); } catch (e) { registrarErro('checkout:config', e); return erro(res, 500, 'Pagamento indisponível no momento.'); }
  if (!process.env.MP_ACCESS_TOKEN) { registrarErro('checkout', 'MP_ACCESS_TOKEN ausente'); return erro(res, 500, 'Pagamento indisponível no momento.'); }

  const usuario = await exigirUsuario(req, res, db);
  if (!usuario) return;
  const perfil = await exigirCadastroCompleto(usuario, res, db, { somenteCliente: true });
  if (!perfil) return;
  // CPF/CNPJ do contratante é obrigatório para pagar (contas antigas informam em Meu perfil)
  const documento = String(perfil.documento || '').replace(/\D/g, '');
  if (!/^(\d{11}|\d{14})$/.test(documento)) {
    return json(res, 409, { ok: false, codigo: 'documento_pendente', erro: 'Informe seu CPF ou o CNPJ da empresa em Meu perfil para continuar com o pagamento.' });
  }

  let corpo;
  try { corpo = await lerCorpo(req, 8000); } catch { return erro(res, 400, 'Requisição inválida.'); }
  const acao = corpo.acao == null ? 'pagar' : corpo.acao;
  if (!ACOES.includes(acao)) return erro(res, 400, 'Ação inválida.');

  try {
    let pag = null;
    let sol = null;
    let doSite = { aviso: null };

    if (typeof corpo.solicitacao_id === 'string' && UUID.test(corpo.solicitacao_id)) {
      const s = await db.um('solicitacoes', { select: '*', id: 'eq.' + corpo.solicitacao_id, cliente_id: 'eq.' + usuario.id });
      if (!s) return erro(res, 404, 'Solicitação não encontrada.');
      if (s.status !== 'aguardando_pagamento' || !(Number(s.valor_final) > 0)) {
        return erro(res, 409, 'Esta solicitação ainda não está liberada para pagamento.');
      }
      if (blackVencida(s)) return erro(res, 409, PRAZO_BLACK);
      sol = s;
      doSite = await cobrancaDaSolicitacao(db, s, usuario.id);
      pag = doSite.pag;
    } else if (typeof corpo.pagamento_id === 'string' && UUID.test(corpo.pagamento_id)) {
      pag = await db.um('pagamentos', { select: '*', id: 'eq.' + corpo.pagamento_id, cliente_id: 'eq.' + usuario.id });
      if (!pag || pag.status !== 'pendente') return erro(res, 404, 'Cobrança não encontrada ou já paga.');
      if (pag.solicitacao_id) {
        // cobrança de solicitação: mesma regra do pagamento pela solicitação (só depois da aprovação da CMK)
        const s = await db.um('solicitacoes', { select: '*', id: 'eq.' + pag.solicitacao_id, cliente_id: 'eq.' + usuario.id });
        if (!s || s.status !== 'aguardando_pagamento' || !(Number(s.valor_final) > 0)) {
          return erro(res, 409, 'Esta solicitação ainda não está liberada para pagamento. A CMK avisa quando aprovar.');
        }
        if (blackVencida(s)) return erro(res, 409, PRAZO_BLACK);
        sol = s;
        doSite = await cobrancaDaSolicitacao(db, s, usuario.id);
        pag = doSite.pag;
      }
    } else {
      return erro(res, 400, 'Informe a solicitação ou a cobrança.');
    }

    // ---- cupom de desconto (etapa de pagamento) ----
    if (acao === 'aplicar_cupom') {
      const tentativa = await reservarTentativaCupom(db, 'usuario:' + usuario.id);
      if (tentativa.bloqueado) return json(res, 429, { ok: false, codigo: 'muitas_tentativas', erro: MSG_MUITAS_TENTATIVAS });
      const antes = pag;
      try {
        pag = await aplicarCupom(db, pag, corpo.codigo);
        await tentativa.acertou();
      } catch (e) {
        if (!(e instanceof ErroCupom && e.codigo === 'cupom_invalido')) await tentativa.acertou(); // só código errado conta
        throw e;
      }
      if (Number(pag.valor) !== Number(antes.valor)) await invalidarNoMp(antes); // link e Pix/boleto com o valor antigo deixam de valer
      return json(res, 200, { ok: true, ...resumoCobranca(pag), aviso: 'Cupom ' + pag.cupom_codigo + ' aplicado com sucesso!' });
    }
    if (acao === 'remover_cupom') {
      const antes = pag;
      const removido = pag.cupom_id;
      pag = await removerCupom(db, pag);
      if (Number(pag.valor) !== Number(antes.valor)) await invalidarNoMp(antes);
      // o cliente tirou o cupom que veio do site: ele não volta sozinho (sql/41)
      if (sol && sol.cupom_codigo && !sol.cupom_removido_em && removido && removido === sol.cupom_id) {
        await db.atualizar('solicitacoes', { id: 'eq.' + sol.id }, { cupom_removido_em: new Date().toISOString() });
      }
      return json(res, 200, { ok: true, ...resumoCobranca(pag), aviso: 'Cupom removido.' });
    }
    // o cupom aplicado ainda vale? (o admin pode ter desativado, excluído ou mudado o %)
    const antesDeConferir = pag;
    const conferido = await conferirCupom(db, pag);
    pag = conferido.pag;
    if (conferido.aviso) await invalidarNoMp(antesDeConferir);
    if (acao === 'resumo') {
      // regra dos cupons (10% / 20% pela faixa de valor) para a tela explicar antes de o cliente digitar
      const aviso = conferido.aviso || doSite.aviso;
      const emAndamento = await pendenteNoMp(db, pag);
      return json(res, 200, {
        ok: true, ...resumoCobranca(pag), aviso, aviso_tipo: conferido.aviso ? 'erro' : doSite.tipo || null, regra_cupom: await regraDosCupons(db),
        em_andamento: emAndamento ? dadosParaCliente(emAndamento) : null,
        pagar_na_plataforma: Boolean(process.env.MP_PUBLIC_KEY)
      });
    }
    if (conferido.aviso) {
      // o valor mudou: o cliente confere antes de ir para o Mercado Pago
      return json(res, 409, { ok: false, codigo: 'cupom_alterado', erro: conferido.aviso, ...resumoCobranca(pag) });
    }

    // a CMK pode ter mudado o valor ou reaberto a análise enquanto esta chamada rodava: confere de novo
    // antes de criar o link ou o pagamento (o banco confere mais uma vez ao confirmar: sql/43)
    if (sol) {
      const agora = await db.um('solicitacoes', { select: 'status,valor_final', id: 'eq.' + sol.id });
      if (!agora || agora.status !== 'aguardando_pagamento' || Number(agora.valor_final) !== baseDaCobranca(pag)) {
        return json(res, 409, { ok: false, codigo: 'valor_alterado', erro: 'A CMK acabou de atualizar esta solicitação. Recarregue a página para ver o valor atual.' });
      }
    }

    // Black: o link vence junto com o prazo de pagamento do pedido (e nunca depois das 72 h de sempre)
    const prazoBlack = sol && sol.promo && sol.promo_aplicada !== false && sol.promo_pagar_ate ? Date.parse(sol.promo_pagar_ate) : null;

    if (acao === 'pagar_plataforma') return await pagarNaPlataforma(res, db, { pag, corpo, usuario, perfil, documento, prazoBlack });
    const venceEm = Math.min(Date.now() + VALIDADE_LINK_MS, prazoBlack || Infinity);

    // link já criado para este valor e ainda dentro da validade: reaproveita
    const criadoEm = Date.parse(pag.link_criado_em || '');
    if (pag.link_pagamento && pag.mp_preference_id && criadoEm && Date.now() - criadoEm < REUSO_LINK_MS) {
      return json(res, 200, { ok: true, url: pag.link_pagamento, pagamento_id: pag.id });
    }

    const app = urlApp();
    const https = /^https:\/\//i.test(app);
    const publica = urlPublica();
    const preferencia = {
      items: [{
        id: pag.id,
        title: texto(pag.descricao, 120) || 'Projeto CMKCOGIT',
        quantity: 1,
        unit_price: Number(pag.valor),
        currency_id: 'BRL'
      }],
      payer: { email: usuario.email, identification: { type: documento.length === 11 ? 'CPF' : 'CNPJ', number: documento } },
      external_reference: pag.id,
      metadata: { pagamento_id: pag.id },
      back_urls: {
        success: app + '/pagamentos.html?mp=sucesso',
        pending: app + '/pagamentos.html?mp=pendente',
        failure: app + '/pagamentos.html?mp=falha'
      },
      statement_descriptor: 'CMKCOGIT',
      // o link vence: um link antigo guardado não pode ser pago depois que a solicitação mudar
      expires: true,
      expiration_date_from: new Date(Date.now() - 60_000).toISOString(),
      expiration_date_to: new Date(venceEm).toISOString(),
      // Pix/boleto: o pagamento em si também vence no prazo (não pode ser aprovado depois dele)
      ...(prazoBlack ? { date_of_expiration: new Date(venceEm).toISOString() } : {})
    };
    // o Mercado Pago só volta sozinho para endereços https (em localhost use o botão "Voltar")
    if (https) preferencia.auto_return = 'approved';
    // webhook: só funciona com endereço público https (produção ou túnel)
    if (publica) preferencia.notification_url = publica + '/api/mp-webhook?source_news=webhooks';

    const pref = await criarPreferencia(preferencia);
    const link = linkDaPreferencia(pref);
    if (!/^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.[a-z]{2})?\//i.test(link || '')) {
      throw new Error('Link de pagamento inesperado');
    }

    await db.atualizar('pagamentos', { id: 'eq.' + pag.id }, { link_pagamento: link, mp_preference_id: String(pref.id), link_criado_em: new Date().toISOString() });
    return json(res, 200, { ok: true, url: link, pagamento_id: pag.id });
  } catch (e) {
    if (e instanceof ErroCupom || e instanceof ErroPagamento) {
      if (e.detalhe) registrarErro('checkout:mp', e.detalhe);
      return json(res, e.status, { ok: false, codigo: e.codigo, erro: e.message });
    }
    registrarErro('checkout', e);
    return erro(res, 502, 'Não foi possível abrir o pagamento agora. Tente novamente em instantes.');
  }
}

async function cobrancaDaSolicitacao(db, s, clienteId) {
  const filtro = { select: '*', solicitacao_id: 'eq.' + s.id, status: 'eq.pendente' };
  let pag = await db.um('pagamentos', filtro);

  if (pag) {
    let saiu = null;
    if (baseDaCobranca(pag) !== Number(s.valor_final)) {
      // admin mudou o valor: atualiza (recalculando o cupom, se houver) e descarta o link antigo
      const antes = pag;
      const cupomAntes = pag.cupom_codigo;
      pag = await trocarBase(db, pag, s.valor_final);
      if (!pag) throw new ErroCupom(409, 'A cobrança mudou. Atualize a página e tente de novo.', 'cobranca_mudou');
      await invalidarNoMp(antes);
      if (cupomAntes && !pag.cupom_codigo) {
        saiu = { pag, aviso: `O cupom ${cupomAntes} não se aplica ao novo valor: com o desconto, ficaria abaixo do mínimo de R$ 1,00 para pagamento.`, tipo: 'erro' };
      }
    }
    // cobrança sem cupom e a solicitação veio do site com cupom (que o cliente não removeu):
    // tenta de novo (ex.: não cabia em R$ 1,00 e a CMK mudou para R$ 2,00)
    const doSite = await aplicarCupomDoSite(db, pag, s);
    return doSite.aviso ? doSite : saiu || { pag, aviso: null };
  }

  const titulo = (s.resumo && s.resumo.itens && s.resumo.itens[0] && s.resumo.itens[0].nome) || 'Projeto';
  const vencimento = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  let novo;
  try {
    novo = await db.inserir('pagamentos', {
      cliente_id: clienteId,
      solicitacao_id: s.id,
      descricao: texto(s.codigo + ' — ' + titulo, 160),
      valor: s.valor_final,
      vencimento
    });
  } catch (e) {
    // dois cliques ao mesmo tempo: o índice único deixou só um passar
    if (e.status === 409 || e.code === '23505') return { pag: await db.um('pagamentos', filtro), aviso: null };
    throw e;
  }
  // cupom digitado no "Monte sua solução" do site: aplica só agora, na criação da cobrança
  // (se o cliente remover na etapa de pagamento, não volta sozinho)
  return aplicarCupomDoSite(db, novo, s);
}

// ---------------------------------------------------------------------
// Pagamento dentro da plataforma (pagar.html + Payment Brick do Mercado Pago)
// ---------------------------------------------------------------------
// Pix/boleto/cartão em análise já criado para esta cobrança e ainda não pago (ou null)
async function pendenteNoMp(db, pag) {
  if (!pag || pag.status !== 'pendente' || !PENDENTES_MP.includes(pag.mp_ultimo_status) || !pag.mp_ultimo_payment_id) return null;
  let mp;
  try { mp = await buscarPagamento(pag.mp_ultimo_payment_id); } catch (e) { registrarErro('checkout:pendente', e); return null; }
  if (!mp || String(mp.external_reference) !== pag.id || !PENDENTES_MP.includes(mp.status)) return null;
  const vencido = mp.date_of_expiration && Date.parse(mp.date_of_expiration) < Date.now();
  // gerado com outro valor (cupom, valor mudou) ou vencido: não vale mais
  if (vencido || Math.round(Number(mp.transaction_amount) * 100) !== Math.round(Number(pag.valor) * 100)) {
    if (!vencido) await cancelarPagamentoMp(mp.id).catch(() => null);
    return null;
  }
  return mp;
}

async function pagarNaPlataforma(res, db, { pag, corpo, usuario, perfil, documento, prazoBlack }) {
  if (!process.env.MP_PUBLIC_KEY) return erro(res, 409, 'O pagamento na plataforma não está disponível. Use "Pagar pelo site do Mercado Pago".');
  if (typeof corpo.chave !== 'string' || !UUID.test(corpo.chave)) return erro(res, 400, 'Requisição inválida.');
  if (prazoBlack && prazoBlack <= Date.now()) return erro(res, 409, PRAZO_BLACK);

  // já existe um pagamento aprovado (ex.: aba antiga): confirma em vez de cobrar de novo
  const aprovado = (await buscarPorReferencia(pag.id)).find((p) => p.status === 'approved');
  if (aprovado) {
    const resultado = await aplicarNoBanco(db, pag.id, aprovado, 'verificacao');
    return json(res, 200, { ok: true, ...dadosParaCliente(aprovado), resultado, pagamento_id: pag.id });
  }
  // cartão em análise: espera a resposta do Mercado Pago antes de outra tentativa
  const anterior = await pendenteNoMp(db, pag);
  if (anterior && anterior.status === 'in_process') {
    return json(res, 409, { ok: false, codigo: 'pagamento_em_analise', erro: 'Já existe um pagamento desta cobrança em análise no Mercado Pago. Aguarde a resposta antes de tentar de novo.' });
  }
  if (anterior) await cancelarPagamentoMp(anterior.id).catch(() => null); // trocou de forma: o Pix/boleto anterior deixa de valer

  const publica = urlPublica();
  const corpoMp = montarPagamento({
    pag, tipo: corpo.tipo, dados: corpo.dados, email: usuario.email, nome: perfil.nome, documento,
    notificacao: publica ? publica + '/api/mp-webhook?source_news=webhooks' : null,
    venceEm: prazoBlack
  });
  const mp = await criarPagamento(corpoMp, 'cmk-pay-' + pag.id + '-' + corpo.chave);
  // mesmo caminho do webhook: o banco decide (valor, aprovação da CMK, duplicidade)
  const resultado = await aplicarNoBanco(db, pag.id, mp, 'plataforma');
  return json(res, 200, { ok: true, ...dadosParaCliente(mp), resultado, pagamento_id: pag.id });
}
