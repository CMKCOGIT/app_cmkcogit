// Cobrança em aberto de uma solicitação quando o preço ou o status muda.
// Um lugar só para: recalcular valor + cupom juntos (trocarBase), cancelar quando não há mais o que
// pagar e invalidar no Mercado Pago o link e o Pix/boleto gerados com o valor antigo.
// Se o link antigo ainda assim for pago, o banco não libera nada (aplicar_pagamento_mp, sql/43).
import { trocarBase, baseDaCobranca } from './cupons.js';
import { invalidarNoMp } from './mercadopago.js';

const filtroAberta = (solicitacaoId) => ({ select: '*', solicitacao_id: 'eq.' + solicitacaoId, status: 'eq.pendente' });

// Leia ANTES de gravar a solicitação: ao mudar o status, o banco cancela a cobrança e apaga o link (sql/33)
export function cobrancaAberta(db, solicitacaoId) {
  return db.um('pagamentos', filtroAberta(solicitacaoId));
}

// valor: novo valor aprovado (antes do cupom) ou null (não há mais o que pagar).
// antes: a cobrança lida por cobrancaAberta() antes da mudança.
export async function ajustarCobranca(db, solicitacaoId, valor, antes) {
  if (valor == null) {
    const { select: _s, ...filtro } = filtroAberta(solicitacaoId);
    await db.atualizar('pagamentos', filtro, { status: 'cancelado', link_pagamento: null, mp_preference_id: null });
  } else {
    if (antes && baseDaCobranca(antes) === Number(valor)) return; // mesmo valor: o link e o Pix em aberto continuam valendo
    // duas tentativas: o cliente pode ter mexido no cupom entre a leitura e a gravação
    for (let i = 0; i < 2; i++) {
      const pag = await cobrancaAberta(db, solicitacaoId);
      if (!pag || await trocarBase(db, pag, valor)) break;
    }
  }
  await invalidarNoMp(antes);
}
