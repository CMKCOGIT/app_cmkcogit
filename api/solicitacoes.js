// POST /api/solicitacoes   (cliente logado)
//
// Criar:   { cfg }  — a configuração que veio do site no link #cfg=...
//   Valida, recalcula o preço pelo catálogo do banco e grava a solicitação na conta.
//   Repetir a mesma configuração (recarregar a página) devolve a mesma solicitação.
//   TODA solicitação começa em "Aguardando análise da CMK" (em_validacao): o pagamento só é
//   liberado quando um admin aprova (api/admin-solicitacao.js).
//
// Ações do cliente sobre uma solicitação dele: { acao, solicitacao_id, ... }
//   reenviar          { personalizada, mensagem? }  -> nova versão; volta para "Aguardando análise da CMK".
//                     Com personalizada=true, o navegador já enviou o arquivo da versão nova ao Storage
//                     (caminhoPersonalizacao(id, versao_atual + 1)).
//   aprovar_proposta  {}                            -> aceita as alterações da CMK: libera o pagamento
//   recusar_proposta  { mensagem }                  -> pede revisão da proposta: volta para a análise
//
// GET /api/solicitacoes?cupom=CODIGO   (público, chamado pelo "Monte sua solução" do site)
//   Diz se o cupom vale e qual é a regra do desconto ({ valido, cupom: { codigo, percentual,
//   valor_faixa, percentual_faixa } }). O cupom vai no cfg ("cupom") e é conferido de novo ao
//   criar a solicitação (sql/40_cupom_do_site.sql). Fica aqui pelo limite de 12 arquivos em api/.
import { criarDb } from '../lib/supabase.js';
import { json, erro, lerCorpo, exigirUsuario, exigirCadastroCompleto, registrarErro, UUID } from '../lib/http.js';
import { sanitizarCfg, calcular, texto } from '../lib/selecao.js';
import { BLACK, blackAtiva, prazoPagamentoBlack } from '../lib/black-config.js';
import { cupomAtivo, regraPublica } from '../lib/cupons.js';
import { cobrancaAberta, ajustarCobranca } from '../lib/cobrancas.js';
import { chaveDoVisitante, reservarTentativaCupom, MSG_MUITAS_TENTATIVAS } from '../lib/limites.js';
import { CLIENTE_PODE_EDITAR, caminhoPersonalizacao, registrarEvento, avisarAdmins, avisarCliente } from '../lib/fluxo-solicitacao.js';

const LIMITE_POR_HORA = 15;
const MUITAS_SOLICITACOES = 'Muitas solicitações em pouco tempo. Aguarde e tente novamente.';

// Páginas do site que podem conferir o cupom (CORS). Testes locais do site: localhost:4173.
const ORIGENS_SITE = ['https://www.cmkcogit.com.br', 'https://cmkcogit.com.br', 'http://localhost:4173', 'http://127.0.0.1:4173'];

export default async function handler(req, res) {
  if (req.method === 'GET') return conferirCupomDoSite(req, res);
  if (req.method !== 'POST') return erro(res, 405, 'Método não permitido.');

  let db;
  try { db = criarDb(); } catch (e) { registrarErro('solicitacoes:config', e); return erro(res, 500, 'Plataforma em configuração. Tente mais tarde.'); }

  const usuario = await exigirUsuario(req, res, db);
  if (!usuario) return;
  if (!(await exigirCadastroCompleto(usuario, res, db, { somenteCliente: true }))) return;

  let corpo;
  try { corpo = await lerCorpo(req); } catch { return erro(res, 400, 'Requisição inválida.'); }

  if (corpo && corpo.acao) return acaoDoCliente(res, db, usuario, corpo);

  const san = sanitizarCfg(corpo && corpo.cfg);
  if (!san.ok) return erro(res, 400, san.erro);
  const cfg = san.cfg;

  try {
    // mesma configuração já registrada? devolve ela
    const existente = await db.um('solicitacoes', {
      select: 'id,codigo,status,estruturado,cupom_id', cliente_id: 'eq.' + usuario.id, ref_site: 'eq.' + cfg.ref
    });
    if (existente) {
      // a mesma seleção voltou do site agora com cupom: guarda, se ainda não há cobrança paga
      const cupomNovo = cfg.cupom && !existente.cupom_id && !['paga', 'cancelada'].includes(existente.status) ? await cupomAtivo(db, cfg.cupom) : null;
      if (cupomNovo) {
        await db.atualizar('solicitacoes', { id: 'eq.' + existente.id, cupom_id: 'is.null' }, { cupom_id: cupomNovo.id, cupom_codigo: cupomNovo.codigo });
      }
      const { cupom_id: _c, ...sol } = existente;
      return json(res, 200, { ok: true, nova: false, solicitacao: sol, ...(cupomNovo ? { cupom: { codigo: cupomNovo.codigo, guardado: true } } : {}) });
    }

    // limite contra abuso (o banco confere de novo ao gravar, sem brecha para pedidos ao mesmo tempo: sql/45)
    const recentes = await db.select('solicitacoes', {
      select: 'id', cliente_id: 'eq.' + usuario.id, created_at: 'gte.' + umaHoraAtras(), limit: String(LIMITE_POR_HORA)
    });
    if (recentes.length >= LIMITE_POR_HORA) return erro(res, 429, MUITAS_SOLICITACOES);

    const catalogo = await db.select('catalogo_precos', { select: '*' });
    // Black da Cogit: vale pela data DO SERVIDOR no momento do pedido (o "promo" do site é só informativo)
    const agoraPedido = new Date();
    const calc = calcular(cfg, catalogo, { black: blackAtiva(agoraPedido) ? BLACK : null });
    if (!calc.ok) return erro(res, 400, calc.erro);

    // modelo pronto com nível (variante): registra se veio personalizado ou não
    const comModelo = cfg.servicos.some((s) => s.variante);
    const notas = [
      cfg.diagnostico && cfg.diagnostico.objetivo ? 'Objetivo (diagnóstico): ' + cfg.diagnostico.objetivo : '',
      cfg.diagnostico && cfg.diagnostico.direcao ? 'Direção sugerida: ' + cfg.diagnostico.direcao : '',
      comModelo ? (cfg.personalizacao
        ? 'Site personalizado pelo cliente no editor do modelo pronto: revisar, ajustar e enviar o orçamento.'
        : 'Enviada SEM personalização: o cliente escolheu o modelo e não personalizou o site.') : '',
      cfg.notas
    ].filter(Boolean).join('\n');

    const selecao = { objetivos: cfg.objetivos, servicos: cfg.servicos, complementos: cfg.complementos };
    if (comModelo) selecao.personalizacao = cfg.personalizacao === true;

    // cupom do site: confere de novo (pode ter sido desativado depois que o site conferiu)
    const cupom = cfg.cupom ? await cupomAtivo(db, cfg.cupom) : null;

    const linha = {
      cliente_id: usuario.id,
      ref_site: cfg.ref,
      origem: cfg.origem,
      selecao,
      resumo: calc.resumo,
      notas: notas || null,
      estruturado: calc.estruturado,
      tipo_preco: calc.tipo_preco,
      valor_calculado: calc.valor,
      valor_final: null,
      status: 'em_validacao',
      ...(cupom ? { cupom_id: cupom.id, cupom_codigo: cupom.codigo } : {}),
      // pedido da Black: preço e data registrados; o pagamento só vale com esse preço até promo_pagar_ate
      ...(calc.promo ? {
        promo: calc.promo,
        promo_pedido_em: agoraPedido.toISOString(),
        promo_valor: calc.valor,
        promo_pagar_ate: new Date(prazoPagamentoBlack(calc.tipo_preco)).toISOString()
      } : {})
    };

    let nova;
    try {
      nova = await db.inserir('solicitacoes', linha);
    } catch (e) {
      if (e.status === 429 || e.code === 'PT429') return erro(res, 429, MUITAS_SOLICITACOES);
      if (e.status === 409 || e.code === '23505') {
        // duas abas ao mesmo tempo: a outra já gravou
        const outra = await db.um('solicitacoes', {
          select: 'id,codigo,status,estruturado', cliente_id: 'eq.' + usuario.id, ref_site: 'eq.' + cfg.ref
        });
        if (outra) return json(res, 200, { ok: true, nova: false, solicitacao: outra });
      }
      throw e;
    }

    await registrarVersao(db, nova.id, 1, cfg.personalizacao === true, usuario.id);
    await registrarEvento(db, {
      solicitacaoId: nova.id, tipo: 'criada', para: 'em_validacao', papel: 'cliente', autorId: usuario.id, versao: 1,
      mensagem: comModelo ? (cfg.personalizacao ? 'Solicitação enviada com o site personalizado.' : 'Solicitação enviada sem personalização.') : 'Solicitação enviada.'
    });
    await avisarCliente(db, nova, {
      tipo: 'solicitacao_recebida', titulo: 'Recebemos a sua solicitação ' + nova.codigo,
      mensagem: 'A equipe da CMK vai analisar o projeto. O pagamento é liberado aqui depois da aprovação.'
    });
    await avisarAdmins(db, nova, {
      tipo: 'solicitacao_nova', titulo: (calc.promo ? 'Black da Cogit · ' : '') + 'Nova solicitação ' + nova.codigo,
      mensagem: (calc.promo ? 'Preço da Black garantido; pagamento até ' + (calc.tipo_preco === 'fixed' ? '27/11 às 23h59' : '04/12, após validar o escopo') + '. ' : '') + (comModelo ? (cfg.personalizacao ? 'Modelo pronto com site personalizado pelo cliente.' : 'Modelo pronto sem personalização.') : 'Aguardando análise da CMK.')
        + (cupom ? ' Cupom do site: ' + cupom.codigo + ' (aplicado no pagamento).' : '')
    });

    return json(res, 201, {
      ok: true,
      nova: true,
      solicitacao: { id: nova.id, codigo: nova.codigo, status: nova.status, estruturado: nova.estruturado },
      // cupom do site: guardado (aplicado no pagamento) ou não vale mais
      ...(cfg.cupom ? { cupom: cupom ? { codigo: cupom.codigo, guardado: true } : { codigo: cfg.cupom, guardado: false } } : {})
    });
  } catch (e) {
    registrarErro('solicitacoes', e);
    return erro(res, 500, 'Não foi possível salvar sua solicitação agora. Tente novamente.');
  }
}

const umaHoraAtras = () => new Date(Date.now() - 3600_000).toISOString();

async function registrarVersao(db, solicitacaoId, numero, personalizada, autorId) {
  try {
    await db.inserir('solicitacao_versoes', {
      solicitacao_id: solicitacaoId, numero, personalizada,
      storage_path: personalizada ? caminhoPersonalizacao(solicitacaoId, numero) : null, criado_por: autorId
    });
  } catch (e) {
    registrarErro('solicitacoes:versao', e); // banco sem o sql/32: segue sem o histórico de versões
  }
}

async function acaoDoCliente(res, db, usuario, corpo) {
  const { acao, solicitacao_id: solId } = corpo;
  if (!['reenviar', 'aprovar_proposta', 'recusar_proposta'].includes(acao)) return erro(res, 400, 'Ação inválida.');
  if (typeof solId !== 'string' || !UUID.test(solId)) return erro(res, 400, 'Solicitação inválida.');
  try {
    const s = await db.um('solicitacoes', { select: '*', id: 'eq.' + solId, cliente_id: 'eq.' + usuario.id });
    if (!s) return erro(res, 404, 'Solicitação não encontrada.');
    const perfil = (await db.um('profiles', { select: 'nome,email', id: 'eq.' + usuario.id })) || {};
    const quem = perfil.nome || perfil.email || 'O cliente';
    const gravar = (campos) => db.atualizar('solicitacoes', { id: 'eq.' + s.id, status: 'eq.' + s.status, updated_at: 'eq.' + s.updated_at }, campos);
    const mensagem = texto(corpo.mensagem, 1000) || null;
    const aberta = await cobrancaAberta(db, s.id); // antes de gravar: o banco apaga o link ao mudar o status

    if (acao === 'reenviar') {
      if (s.status === 'em_analise') return erro(res, 409, 'A equipe está analisando o projeto agora. Aguarde o retorno para editar.');
      if (!CLIENTE_PODE_EDITAR.includes(s.status)) return erro(res, 409, 'Esta solicitação não pode mais ser alterada.');
      // cada reenvio cria uma versão e avisa toda a equipe: mesmo limite por hora da criação
      const reenvios = await db.select('solicitacao_versoes', {
        select: 'id', criado_por: 'eq.' + usuario.id, created_at: 'gte.' + umaHoraAtras(), limit: String(LIMITE_POR_HORA)
      }).catch(() => []); // banco sem o sql/32
      if (reenvios.length >= LIMITE_POR_HORA) return erro(res, 429, 'Muitos envios em pouco tempo. Aguarde e tente novamente.');
      const versao = (Number(s.versao_atual) || 1) + 1;
      const personalizada = corpo.personalizada === true;
      const selecao = { ...(s.selecao || {}) };
      if ('personalizacao' in selecao || personalizada) selecao.personalizacao = personalizada || selecao.personalizacao === true;
      const nova = await gravar({ status: 'em_validacao', versao_atual: versao, valor_final: null, selecao });
      if (!nova) return erro(res, 409, 'A solicitação mudou enquanto você editava. Recarregue a página e tente de novo.');
      // alteração depois da aprovação: a cobrança liberada deixa de valer até a nova análise
      await ajustarCobranca(db, s.id, null, aberta);
      await registrarVersao(db, s.id, versao, personalizada, usuario.id);
      await registrarEvento(db, {
        solicitacaoId: s.id, tipo: 'reenviada', de: s.status, para: 'em_validacao', papel: 'cliente', autorId: usuario.id, autorNome: quem, versao,
        mensagem: mensagem || (personalizada ? 'Site personalizado atualizado e reenviado para análise.' : 'Solicitação reenviada para análise.')
      });
      await avisarAdmins(db, s, {
        tipo: 'solicitacao_reenviada', titulo: s.codigo + ': cliente reenviou com alterações',
        mensagem: quem + ' atualizou o projeto (versão ' + versao + ').' + (mensagem ? ' Mensagem: ' + mensagem : '')
      });
      await avisarCliente(db, s, {
        tipo: 'solicitacao_recebida', titulo: 'Alterações recebidas: ' + s.codigo,
        mensagem: 'O projeto voltou para a análise da CMK. Avisaremos quando for aprovado.'
      });
      return json(res, 200, { ok: true, solicitacao: { id: nova.id, codigo: nova.codigo, status: nova.status, versao_atual: versao } });
    }

    if (s.status !== 'aguardando_cliente') return erro(res, 409, 'Não há proposta da equipe esperando a sua resposta.');

    if (acao === 'aprovar_proposta') {
      if (!(Number(s.valor_final) > 0)) return erro(res, 409, 'A proposta ainda não tem valor definido. Fale com a equipe.');
      const nova = await gravar({ status: 'aguardando_pagamento' });
      if (!nova) return erro(res, 409, 'A solicitação mudou. Recarregue a página e tente de novo.');
      await registrarEvento(db, { solicitacaoId: s.id, tipo: 'cliente_aprovou', de: s.status, para: 'aguardando_pagamento', papel: 'cliente', autorId: usuario.id, autorNome: quem, versao: s.versao_atual, mensagem: 'Cliente aprovou as alterações da CMK.' });
      await avisarAdmins(db, s, { tipo: 'proposta_aprovada', titulo: s.codigo + ': cliente aprovou a proposta', mensagem: quem + ' aprovou as alterações. Pagamento liberado.' });
      await avisarCliente(db, s, { tipo: 'pagamento_liberado', titulo: 'Pagamento liberado: ' + s.codigo, mensagem: 'Você já pode pagar em Minhas solicitações.' });
      return json(res, 200, { ok: true, solicitacao: { id: nova.id, status: nova.status } });
    }

    // recusar_proposta
    if (!mensagem) return erro(res, 400, 'Conte para a equipe o que precisa mudar na proposta.');
    const nova = await gravar({ status: 'em_validacao', valor_final: null });
    if (!nova) return erro(res, 409, 'A solicitação mudou. Recarregue a página e tente de novo.');
    await ajustarCobranca(db, s.id, null, aberta);
    await registrarEvento(db, { solicitacaoId: s.id, tipo: 'cliente_pediu_revisao', de: s.status, para: 'em_validacao', papel: 'cliente', autorId: usuario.id, autorNome: quem, versao: s.versao_atual, mensagem });
    await avisarAdmins(db, s, { tipo: 'proposta_recusada', titulo: s.codigo + ': cliente pediu revisão da proposta', mensagem: quem + ': ' + mensagem });
    return json(res, 200, { ok: true, solicitacao: { id: nova.id, status: nova.status } });
  } catch (e) {
    registrarErro('solicitacoes:' + acao, e);
    if (e && (e.code === 'PGRST204' || e.code === '42703' || e.code === '23514')) {
      return erro(res, 500, 'Falta atualizar o banco: rode o sql/32_analise_aprovacao.sql no Supabase.');
    }
    return erro(res, 500, 'Não foi possível concluir agora. Tente novamente.');
  }
}

// GET ?cupom=CODIGO — o "Monte sua solução" confere o cupom antes de levar à plataforma.
// Público (o visitante ainda não tem conta): devolve só se vale e a regra do desconto.
async function conferirCupomDoSite(req, res) {
  const origem = req.headers.origin;
  if (origem && ORIGENS_SITE.includes(origem)) {
    res.setHeader('Access-Control-Allow-Origin', origem);
    res.setHeader('Vary', 'Origin');
  }
  let codigo = '';
  try { codigo = new URL(req.url, 'http://x').searchParams.get('cupom') || ''; } catch { /* sem código */ }
  if (!codigo.trim()) return erro(res, 400, 'Digite o código do cupom.');
  let db;
  try { db = criarDb(); } catch (e) { registrarErro('solicitacoes:cupom:config', e); return erro(res, 500, 'Não foi possível conferir o cupom agora.'); }
  try {
    const tentativa = await reservarTentativaCupom(db, chaveDoVisitante(req));
    if (tentativa.bloqueado) return erro(res, 429, MSG_MUITAS_TENTATIVAS);
    const cupom = await cupomAtivo(db, codigo);
    if (cupom) await tentativa.acertou();
    if (!cupom) return json(res, 200, { ok: true, valido: false, erro: 'Cupom inválido ou indisponível. Confira o código.' });
    return json(res, 200, { ok: true, valido: true, cupom: regraPublica(cupom) });
  } catch (e) {
    registrarErro('solicitacoes:cupom', e);
    return erro(res, 502, 'Não foi possível conferir o cupom agora. Tente de novo em instantes.');
  }
}
