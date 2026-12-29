// Cupons de desconto na etapa de pagamento (sql/36_cupons.sql).
// Tudo é decidido AQUI, no servidor: o navegador só manda o código digitado.
//   · só vale cupom cadastrado e ativo na tabela cupons;
//   · um cupom por cobrança (aplicar outro exige remover o atual);
//   · sem limite de uso por cliente: não há nenhuma checagem de "já usou";
//   · o desconto é calculado sobre o valor da cobrança e gravado nela
//     (cupom_codigo, cupom_percentual, valor_original, desconto_valor, valor);
//   · a porcentagem depende do valor do serviço (sql/38): abaixo de valor_faixa vale
//     "percentual"; a partir dele, "percentual_faixa" (parcerias: 10% e 20%, faixa R$ 1.000).
//   · o admin pode renomear o cupom: só o NOVO nome vale (o antigo passa a ser "inválido").
//     Cobrança em aberto com o cupom passa a mostrar o novo nome (pelo cupom_id); cobrança
//     paga guarda o nome usado na época.
// As gravações são condicionais (status=pendente, com/sem cupom): dois cliques
// ao mesmo tempo não aplicam dois cupons nem descontam duas vezes.

const FORMATO = /^[A-Z0-9_-]{3,40}$/;
const CAMPOS_CUPOM = 'id,codigo,percentual,valor_faixa,percentual_faixa,ativo';
const SEM_CUPOM = { cupom_id: null, cupom_codigo: null, cupom_percentual: null, valor_original: null, desconto_valor: null };
// valor mudou: o link do Mercado Pago com o valor antigo não serve mais
const SEM_LINK = { link_pagamento: null, mp_preference_id: null, link_criado_em: null };

export class ErroCupom extends Error {
  constructor(status, mensagem, codigo) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

export function normalizarCodigo(codigo) {
  return String(codigo == null ? '' : codigo).replace(/\s+/g, '').toUpperCase().slice(0, 60);
}

const centavos = (v) => Math.round(Number(v) * 100);

// Com o desconto, a cobrança precisa continuar com pelo menos R$ 1,00 (mínimo para pagar)
export const VALOR_MINIMO = 1;
const msgMinimo = (codigo) => `O cupom ${codigo} não pode ser aplicado nesta compra: com o desconto, o valor ficaria abaixo do mínimo de R$ 1,00 para pagamento.`;

// Desconto em centavos inteiros (sem erro de arredondamento do ponto flutuante)
export function calcularDesconto(base, percentual) {
  const b = centavos(base);
  const p = Number(percentual);
  if (!(b > 0) || !(p > 0) || !(p < 100)) throw new Error('Base ou percentual inválido');
  const d = Math.round((b * p) / 100);
  return { valor_original: b / 100, desconto_valor: d / 100, valor: (b - d) / 100 };
}

// Cobranças que aceitam cupom: compras (solicitação e funcionalidade).
// Renovação de plano mensal/anual não é compra nova: fica fora.
export function aceitaCupom(pag) {
  return Boolean(pag) && !pag.assinatura_id;
}

// Porcentagem do cupom para um serviço deste valor (a plataforma identifica a faixa)
export function percentualPara(cupom, base) {
  const temFaixa = cupom.valor_faixa != null && cupom.percentual_faixa != null;
  return Number(temFaixa && centavos(base) >= centavos(cupom.valor_faixa) ? cupom.percentual_faixa : cupom.percentual);
}

// Regra dos cupons ativos para explicar na tela (só se todos seguem a mesma regra)
export async function regraDosCupons(db) {
  let ativos;
  try { ativos = await db.select('cupons', { select: 'percentual,valor_faixa,percentual_faixa', ativo: 'eq.true' }); } catch { return null; }
  if (!Array.isArray(ativos) || !ativos.length) return null;
  const chave = (c) => [Number(c.percentual), c.valor_faixa == null ? '' : Number(c.valor_faixa), c.percentual_faixa == null ? '' : Number(c.percentual_faixa)].join('|');
  if (new Set(ativos.map(chave)).size !== 1) return null;
  const c = ativos[0];
  return {
    percentual: Number(c.percentual),
    valor_faixa: c.valor_faixa == null ? null : Number(c.valor_faixa),
    percentual_faixa: c.percentual_faixa == null ? null : Number(c.percentual_faixa)
  };
}

export function baseDaCobranca(pag) {
  return Number(pag.cupom_codigo ? pag.valor_original : pag.valor);
}

// O que a tela de pagamento mostra
export function resumoCobranca(pag) {
  const comCupom = Boolean(pag.cupom_codigo);
  return {
    pagamento_id: pag.id,
    descricao: pag.descricao,
    valor_original: baseDaCobranca(pag),
    desconto: comCupom ? Number(pag.desconto_valor) : 0,
    valor_final: Number(pag.valor),
    cupom: comCupom ? { codigo: pag.cupom_codigo, percentual: Number(pag.cupom_percentual) } : null,
    aceita_cupom: aceitaCupom(pag)
  };
}

async function cupomPorCodigo(db, codigo) {
  return db.um('cupons', { select: CAMPOS_CUPOM, codigo: 'eq.' + codigo });
}

async function lerCobranca(db, id) {
  return db.um('pagamentos', { select: '*', id: 'eq.' + id });
}

export async function aplicarCupom(db, pag, codigoDigitado) {
  const codigo = normalizarCodigo(codigoDigitado);
  if (!codigo) throw new ErroCupom(400, 'Digite o código do cupom.', 'cupom_vazio');
  if (pag.status !== 'pendente') throw new ErroCupom(409, 'Esta cobrança não está mais em aberto.', 'cobranca_fechada');
  if (!aceitaCupom(pag)) throw new ErroCupom(422, 'Cupons valem para compras de soluções e funcionalidades. Não se aplicam à renovação de planos.', 'cupom_nao_aceito');

  if (pag.cupom_codigo) {
    if (pag.cupom_codigo === codigo) return pag; // o mesmo cupom de novo: nada muda
    // o admin renomeou o cupom aplicado e o cliente digitou o novo nome: é o mesmo cupom
    const mesmo = pag.cupom_id && FORMATO.test(codigo) ? await cupomPorCodigo(db, codigo) : null;
    if (mesmo && mesmo.id === pag.cupom_id && mesmo.ativo) return sincronizarNome(db, pag, mesmo);
    throw new ErroCupom(409, `Já existe um cupom aplicado nesta compra (${pag.cupom_codigo}). Só é permitido um cupom por compra: remova-o para usar outro.`, 'cupom_ja_aplicado');
  }

  const cupom = FORMATO.test(codigo) ? await cupomPorCodigo(db, codigo) : null;
  if (!cupom || !cupom.ativo) throw new ErroCupom(422, 'Cupom inválido ou indisponível. Confira o código.', 'cupom_invalido');

  let calculo;
  const percentual = percentualPara(cupom, pag.valor);
  try { calculo = calcularDesconto(pag.valor, percentual); } catch { throw new ErroCupom(422, 'Não é possível aplicar cupom nesta cobrança.', 'cupom_nao_aceito'); }
  if (!(calculo.valor >= VALOR_MINIMO)) throw new ErroCupom(422, msgMinimo(cupom.codigo), 'valor_minimo');

  // só grava se a cobrança continua em aberto, sem cupom e com o mesmo valor que foi lido
  const atualizado = await db.atualizar('pagamentos', {
    id: 'eq.' + pag.id, status: 'eq.pendente', cupom_codigo: 'is.null', valor: 'eq.' + calculo.valor_original
  }, { ...calculo, cupom_id: cupom.id, cupom_codigo: cupom.codigo, cupom_percentual: percentual, ...SEM_LINK });
  if (atualizado) return atualizado;

  // outro clique chegou antes: responde pelo que ficou gravado
  const atual = await lerCobranca(db, pag.id);
  if (atual && atual.status === 'pendente' && atual.cupom_codigo === cupom.codigo) return atual;
  if (atual && atual.status === 'pendente' && atual.cupom_codigo) {
    throw new ErroCupom(409, `Já existe um cupom aplicado nesta compra (${atual.cupom_codigo}). Só é permitido um cupom por compra: remova-o para usar outro.`, 'cupom_ja_aplicado');
  }
  throw new ErroCupom(409, 'A cobrança mudou enquanto o cupom era aplicado. Tente de novo.', 'cobranca_mudou');
}

export async function removerCupom(db, pag) {
  if (!pag.cupom_codigo) return pag;
  if (pag.status !== 'pendente') throw new ErroCupom(409, 'Esta cobrança não está mais em aberto.', 'cobranca_fechada');
  const atualizado = await db.atualizar('pagamentos', {
    id: 'eq.' + pag.id, status: 'eq.pendente', cupom_codigo: 'eq.' + pag.cupom_codigo
  }, { valor: Number(pag.valor_original), ...SEM_CUPOM, ...SEM_LINK });
  if (atualizado) return atualizado;
  const atual = await lerCobranca(db, pag.id);
  if (atual && atual.status === 'pendente' && !atual.cupom_codigo) return atual;
  throw new ErroCupom(409, 'A cobrança mudou. Atualize a página e tente de novo.', 'cobranca_mudou');
}

// Cupom renomeado pelo admin: a cobrança em aberto passa a mostrar o nome atual
async function sincronizarNome(db, pag, cupom) {
  if (pag.cupom_codigo === cupom.codigo) return pag;
  const novo = await db.atualizar('pagamentos', { id: 'eq.' + pag.id, status: 'eq.pendente', cupom_codigo: 'eq.' + pag.cupom_codigo },
    { cupom_codigo: cupom.codigo });
  if (novo) return novo;
  const atual = await lerCobranca(db, pag.id);
  if (atual && atual.status === 'pendente' && atual.cupom_codigo === cupom.codigo) return atual;
  throw new ErroCupom(409, 'A cobrança mudou. Atualize a página e tente de novo.', 'cobranca_mudou');
}

// A equipe mudou o valor da solicitação: troca a base e, se houver cupom, recalcula o desconto
// (a faixa pode mudar: ex.: de R$ 900 para R$ 1.200, o cupom passa de 10% para 20%).
// Só grava se a cobrança continua em aberto e igual à que foi lida; senão devolve null.
export async function trocarBase(db, pag, novaBase) {
  let campos = { valor: Number(novaBase) };
  if (pag.cupom_codigo) {
    const cupom = pag.cupom_id ? await db.um('cupons', { select: CAMPOS_CUPOM, id: 'eq.' + pag.cupom_id }) : null;
    const percentual = cupom ? percentualPara(cupom, novaBase) : Number(pag.cupom_percentual);
    const calculo = calcularDesconto(novaBase, percentual);
    // com o novo valor o desconto deixaria a cobrança abaixo do mínimo: o cupom sai
    campos = calculo.valor >= VALOR_MINIMO ? { ...calculo, cupom_percentual: percentual } : { valor: Number(novaBase), ...SEM_CUPOM };
  }
  return db.atualizar('pagamentos', {
    id: 'eq.' + pag.id, status: 'eq.pendente', valor: 'eq.' + Number(pag.valor), cupom_codigo: pag.cupom_codigo ? 'eq.' + pag.cupom_codigo : 'is.null'
  }, { ...campos, ...SEM_LINK });
}

// Antes de mostrar o resumo e antes de abrir o Mercado Pago: o cupom aplicado continua valendo?
// Desativado ou excluído pelo admin → sai da cobrança. Renomeado → passa a ter o novo nome.
// % (ou faixa) mudou → recalcula.
// Devolve { pag, aviso } (aviso só quando algo mudou).
export async function conferirCupom(db, pag) {
  if (!pag.cupom_codigo || pag.status !== 'pendente') return { pag, aviso: null };
  const cupom = pag.cupom_id ? await db.um('cupons', { select: CAMPOS_CUPOM, id: 'eq.' + pag.cupom_id }) : null;

  if (!cupom || !cupom.ativo || !aceitaCupom(pag)) {
    const novo = await removerCupom(db, pag);
    return { pag: novo, aviso: `O cupom ${pag.cupom_codigo} não está mais disponível e foi removido. Confira o novo valor.` };
  }
  pag = await sincronizarNome(db, pag, cupom); // o valor não muda: sem aviso
  const percentual = percentualPara(cupom, pag.valor_original);
  if (percentual !== Number(pag.cupom_percentual)) {
    const calculo = calcularDesconto(pag.valor_original, percentual);
    if (!(calculo.valor >= VALOR_MINIMO)) {
      const novo = await removerCupom(db, pag);
      return { pag: novo, aviso: msgMinimo(pag.cupom_codigo) + ' O cupom foi removido. Confira o novo valor.' };
    }
    const novo = await db.atualizar('pagamentos', { id: 'eq.' + pag.id, status: 'eq.pendente', cupom_codigo: 'eq.' + pag.cupom_codigo },
      { ...calculo, cupom_percentual: percentual, ...SEM_LINK });
    if (!novo) throw new ErroCupom(409, 'A cobrança mudou. Atualize a página e tente de novo.', 'cobranca_mudou');
    return { pag: novo, aviso: `O desconto do cupom ${pag.cupom_codigo} mudou para ${percentual.toLocaleString('pt-BR')}%. Confira o novo valor.` };
  }
  return { pag, aviso: null };
}

// ---------------------------------------------------------------------
// Cupom digitado no "Monte sua solução" do site (sql/40_cupom_do_site.sql)
//   · o site confere o código em GET /api/solicitacoes?cupom=CODIGO (público: só diz se
//     vale e qual é a regra; nada da cobrança nem do cliente);
//   · ao criar a solicitação, o servidor confere de novo e guarda cupom_id/cupom_codigo;
//   · a cobrança da solicitação recebe o cupom sozinha (api/checkout.js), com as regras de
//     sempre (aplicarCupom): na criação e, enquanto estiver sem cupom, toda vez que o
//     cliente abre o pagamento (ex.: não cabia em R$ 1,00 e a CMK mudou para R$ 2,00).
//     Desativado/excluído: não aplica e avisa. O cliente pode remover na etapa de
//     pagamento; aí fica registrado (sql/41: cupom_removido_em) e não volta sozinho.
// ---------------------------------------------------------------------

// Cupom ativo com este código (ou null). Formato inválido nem consulta o banco.
export async function cupomAtivo(db, codigoDigitado) {
  const codigo = normalizarCodigo(codigoDigitado);
  if (!FORMATO.test(codigo)) return null;
  const cupom = await cupomPorCodigo(db, codigo);
  return cupom && cupom.ativo ? cupom : null;
}

// O que o site pode saber de um cupom válido: o nome e a regra do desconto
export function regraPublica(cupom) {
  const temFaixa = cupom.valor_faixa != null && cupom.percentual_faixa != null;
  return {
    codigo: cupom.codigo,
    percentual: Number(cupom.percentual),
    valor_faixa: temFaixa ? Number(cupom.valor_faixa) : null,
    percentual_faixa: temFaixa ? Number(cupom.percentual_faixa) : null
  };
}

// Cobrança (em aberto, sem cupom) de uma solicitação que veio do site com cupom: aplica o cupom.
// Devolve { pag, aviso, tipo } (aviso só quando havia cupom do site). Nunca lança ErroCupom.
export async function aplicarCupomDoSite(db, pag, sol) {
  if (!sol || !sol.cupom_codigo || sol.cupom_removido_em || !pag || pag.cupom_codigo || pag.status !== 'pendente') return { pag, aviso: null };
  const cupom = sol.cupom_id ? await db.um('cupons', { select: CAMPOS_CUPOM, id: 'eq.' + sol.cupom_id }) : null;
  const indisponivel = { pag, aviso: `O cupom ${sol.cupom_codigo} que você usou no site não está mais disponível. Se tiver outro cupom, digite abaixo.`, tipo: 'erro' };
  if (!cupom || !cupom.ativo) return indisponivel;
  try {
    const novo = await aplicarCupom(db, pag, cupom.codigo);
    return { pag: novo, aviso: `O cupom ${novo.cupom_codigo} que você usou no site foi aplicado.`, tipo: 'ok' };
  } catch (e) {
    if (!(e instanceof ErroCupom)) throw e;
    // o cupom vale, mas não se aplica a este valor: diz o motivo (não é "indisponível")
    if (e.codigo === 'valor_minimo') {
      return { pag, aviso: `O cupom ${cupom.codigo} que você usou no site não se aplica a esta compra: com o desconto, o valor ficaria abaixo do mínimo de R$ 1,00 para pagamento.`, tipo: 'erro' };
    }
    if (e.codigo === 'cupom_invalido') return indisponivel;
    return { pag, aviso: `O cupom ${cupom.codigo} que você usou no site não pôde ser aplicado. ${e.message}`, tipo: 'erro' };
  }
}
