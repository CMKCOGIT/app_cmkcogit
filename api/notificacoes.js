// /api/notificacoes   (cliente ou admin logado) — usado pelo sino do topo
//   GET                                   -> { ok, nao_lidas, notificacoes: [...] } (mais recentes primeiro)
//   POST { acao: 'marcar_lida', ids: [] } -> { ok, nao_lidas }
//   POST { acao: 'marcar_todas' }         -> { ok, nao_lidas }
//   POST { acao: 'registrar_acesso', pagina } -> { ok, novo } (cliente abriu a plataforma:
//        acesso novo = e-mail para contato@cmkcogit.com.br; lib/acessos.js, sql/39)
// Cada um só vê e altera as próprias notificações (filtro por usuario_id no servidor).
//   ?rota=jornada -> Jornada MVP (lib/jornada-rota.js). Fica aqui para não passar do limite de
//   12 funções do plano Hobby da Vercel: cada arquivo de /api conta como uma função.
import { criarDb } from '../lib/supabase.js';
import { json, erro, lerCorpo, exigirUsuario, exigirCadastroCompleto, registrarErro } from '../lib/http.js';
import { listarNotificacoes, marcarComoLidas, LIMITE_LISTA } from '../lib/notificacoes.js';
import jornada from '../lib/jornada-rota.js';
import { registrarAcesso } from '../lib/acessos.js';

export default async function handler(req, res) {
  const rota = (req.query && req.query.rota) || new URL(req.url || '/', 'http://x').searchParams.get('rota');
  if (rota === 'jornada') return jornada(req, res);
  if (req.method !== 'GET' && req.method !== 'POST') return erro(res, 405, 'Método não permitido.');

  let db;
  try { db = criarDb(); } catch (e) { registrarErro('notificacoes:config', e); return erro(res, 500, 'Indisponível no momento.'); }

  const usuario = await exigirUsuario(req, res, db);
  if (!usuario) return;
  const perfil = await exigirCadastroCompleto(usuario, res, db);
  if (!perfil) return;

  try {
    if (req.method === 'GET') {
      const limite = Math.min(Math.max(Number(req.query && req.query.limite) || 20, 1), LIMITE_LISTA);
      const r = await listarNotificacoes(db, usuario.id, limite);
      return json(res, 200, { ok: true, nao_lidas: r.naoLidas, notificacoes: r.notificacoes });
    }

    let corpo;
    try { corpo = await lerCorpo(req, 6000); } catch { return erro(res, 400, 'Requisição inválida.'); }
    if (corpo.acao === 'registrar_acesso') {
      if (perfil.role === 'admin') return json(res, 200, { ok: true, novo: false }); // só acesso de cliente avisa
      try {
        const r = await registrarAcesso(db, usuario.id, { pagina: corpo.pagina, userAgent: req.headers['user-agent'] });
        return json(res, 200, { ok: true, novo: r.novo });
      } catch (e) {
        // ex.: sql/39 ainda não rodou. O cliente não percebe nada.
        registrarErro('acesso', e);
        return json(res, 200, { ok: true, novo: false });
      }
    }
    if (corpo.acao === 'marcar_todas') {
      return json(res, 200, { ok: true, nao_lidas: await marcarComoLidas(db, usuario.id, null) });
    }
    if (corpo.acao === 'marcar_lida' && Array.isArray(corpo.ids)) {
      return json(res, 200, { ok: true, nao_lidas: await marcarComoLidas(db, usuario.id, corpo.ids) });
    }
    return erro(res, 400, 'Ação inválida.');
  } catch (e) {
    registrarErro('notificacoes', e);
    return erro(res, 500, 'Não foi possível carregar as notificações agora.');
  }
}
