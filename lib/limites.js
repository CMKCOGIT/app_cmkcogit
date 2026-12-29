// Limite de tentativas de código de cupom (sql/45): só código ERRADO conta.
// Visitante do site: por endereço (guardamos um código embaralhado, nunca o IP). Cliente logado: por conta.
// Sem o sql/45 no banco (ou com falha na contagem) a consulta segue normalmente.
import crypto from 'node:crypto';
import { registrarErro } from './http.js';

export const MAX_ERROS_CUPOM = 15;
const JANELA_MIN = 15;
export const MSG_MUITAS_TENTATIVAS = 'Muitas tentativas de cupom. Aguarde alguns minutos e tente de novo.';

// Na Vercel, x-real-ip e x-forwarded-for são preenchidos pela própria Vercel
export function chaveDoVisitante(req, env = process.env) {
  const ip = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'sem-ip';
  return 'ip:' + crypto.createHmac('sha256', env.SUPABASE_SERVICE_ROLE_KEY || 'cmk').update(ip).digest('hex').slice(0, 32);
}

// Reserva a tentativa antes da consulta (pedidos ao mesmo tempo também contam).
// Devolve { bloqueado, acertou() }: chame acertou() quando o código era válido.
export async function reservarTentativaCupom(db, chave) {
  const livre = { bloqueado: false, acertou: async () => {} };
  let id;
  try {
    id = await db.rpc('cupom_reservar_tentativa', { p_chave: chave, p_max: MAX_ERROS_CUPOM, p_janela_min: JANELA_MIN });
  } catch (e) {
    registrarErro('limite-cupom', e);
    return livre;
  }
  if (id == null) return { ...livre, bloqueado: true };
  return {
    bloqueado: false,
    acertou: () => db.rpc('cupom_tentativa_certa', { p_id: id }).catch((e) => registrarErro('limite-cupom', e))
  };
}
