// Aviso por e-mail quando um CLIENTE acessa a plataforma (sql/39_acessos_clientes.sql).
// O navegador manda um sinal ao abrir uma página protegida (public/js/app.js → avisarAcesso);
// o banco decide se é um acesso NOVO (mais de 30 min sem sinal) e só então sai o e-mail
// para a CMK, com a identidade visual (mesmo padrão dos modelos em emails/).
// Melhor esforço: falha no e-mail nunca atrapalha o cliente.
import { enviarEmail } from './email.js';
import { registrarErro } from './http.js';
import { EMAIL_EQUIPE, APP, esc, brl, dataHora, FONTE, linkWhatsApp, linhaDado, emailComLink, telefoneComLink, layoutEmailEquipe } from './email-equipe.js';

// Para onde vai o aviso (lib/email-equipe.js)
export const EMAIL_AVISO_ACESSO = EMAIL_EQUIPE;
export const JANELA_ACESSO_MIN = 30;

export const NOMES_PAGINAS = {
  'inicio.html': 'Início', 'continuar.html': 'Minhas solicitações', 'pagamentos.html': 'Pagamentos',
  'projetos.html': 'Meus projetos', 'projeto.html': 'Projeto', 'mensagens.html': 'Mensagens',
  'funcionalidades.html': 'Adquirir nova funcionalidade', 'jornada.html': 'Jornada MVP', 'perfil.html': 'Meu perfil',
  'comprovante.html': 'Comprovante'
};

export function nomePagina(pagina) {
  const p = String(pagina || '').replace(/^\/+/, '').split(/[?#]/)[0] || 'inicio.html';
  return NOMES_PAGINAS[p] || null;
}

// "Celular · Android · Chrome" (só para leitura humana; não é usado para nada mais)
export function descreverDispositivo(ua) {
  const u = String(ua || '');
  if (!u) return 'Não identificado';
  const tipo = /iPad|Tablet/i.test(u) ? 'Tablet' : /Mobi|iPhone|Android.*Mobile/i.test(u) ? 'Celular' : /Android/i.test(u) ? 'Tablet' : 'Computador';
  const so = /iPhone|iPad|iPod/i.test(u) ? 'iOS' : /Android/i.test(u) ? 'Android' : /Windows/i.test(u) ? 'Windows'
    : /Mac OS X|Macintosh/i.test(u) ? 'macOS' : /CrOS/i.test(u) ? 'ChromeOS' : /Linux/i.test(u) ? 'Linux' : null;
  const nav = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /SamsungBrowser/.test(u) ? 'Samsung Internet'
    : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : null;
  return [tipo, so, nav].filter(Boolean).join(' · ');
}

/**
 * Monta o e-mail de aviso de acesso (assunto, texto puro e HTML com a identidade visual).
 * @param {{ cliente: {nome?:string,email?:string,telefone?:string,created_at?:string},
 *           quando: string|Date, pagina?: string, dispositivo?: string,
 *           anterior?: string|null, totalAcessos?: number,
 *           resumo?: { analise:number, aguardandoPagamento:number, pagas:number, aberto:number, projetosAtivos:number } }} d
 */
export function emailAcessoCliente(d) {
  const c = d.cliente || {};
  const nome = String(c.nome || '').trim() || 'Cliente sem nome';
  const quando = dataHora(d.quando || Date.now());
  const pagina = nomePagina(d.pagina) || 'Início';
  const dispositivo = d.dispositivo || 'Não identificado';
  const anterior = d.anterior ? dataHora(d.anterior) : null;
  const wpp = linkWhatsApp(c.telefone);
  const r = d.resumo || null;

  const assunto = `Acesso à plataforma: ${nome} — ${quando}`;
  const linhasResumo = r ? [
    ['Em análise da CMK', r.analise],
    ['Aprovadas aguardando pagamento', r.aguardandoPagamento],
    ['Pagas', r.pagas],
    ['Projetos ativos', r.projetosAtivos]
  ] : [];

  const texto = [
    `${nome} acessou a plataforma CMKCOGIT.`,
    '',
    `Quando: ${quando} (horário de Brasília)`,
    `E-mail: ${c.email || '-'}`,
    `Telefone: ${c.telefone || '-'}`,
    `Entrou por: ${pagina}`,
    `Dispositivo: ${dispositivo}`,
    `Acesso anterior: ${anterior || 'este é o primeiro acesso registrado'}`,
    ...(r ? ['', 'Situação do cliente:', ...linhasResumo.map(([k, v]) => `- ${k}: ${v}`), `- Em aberto para pagar: ${brl(r.aberto)}`] : []),
    '',
    `Ver clientes no painel: ${APP}/admin-clientes.html`,
    ...(wpp ? [`WhatsApp do cliente: ${wpp}`] : []),
    '',
    'CMKCOGIT · Pensamos antes de construir.'
  ].join('\n');

  const resumoHtml = r ? `
              <p style="margin:28px 0 8px;${FONTE}font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#1A2C52;">Situação do cliente</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>${linhasResumo.map(([k, v]) => `
                  <td width="25%" valign="top" style="padding:14px 10px;background:#F8F8F6;border:1px solid #ECECE9;${FONTE}">
                    <span style="display:block;font-size:24px;font-weight:700;line-height:1.1;color:#121314;">${esc(v)}</span>
                    <span style="display:block;margin-top:4px;font-size:12px;line-height:1.35;color:#55595E;">${esc(k)}</span></td>`).join('')}
                </tr>
              </table>
              <p style="margin:10px 0 0;${FONTE}font-size:13px;line-height:1.6;color:#55595E;">Em aberto para pagar: <strong style="color:#121314;">${esc(brl(r.aberto))}</strong></p>` : '';

  const html = layoutEmailEquipe({
    assunto, previa: `${nome} entrou na plataforma em ${quando}.`,
    sobretitulo: 'Acesso à plataforma', titulo: `${nome} entrou na plataforma`, subtitulo: quando,
    dadosHtml: [
      linhaDado('E-mail', emailComLink(c.email)),
      linhaDado('Telefone', telefoneComLink(c.telefone)),
      linhaDado('Entrou por', esc(pagina)),
      linhaDado('Dispositivo', esc(dispositivo)),
      linhaDado('Acesso anterior', anterior ? esc(anterior) : '<strong style="color:#1A2C52;">Primeiro acesso registrado</strong>'),
      d.totalAcessos ? linhaDado('Acessos registrados', esc(d.totalAcessos >= 500 ? '500+' : String(d.totalAcessos))) : ''
    ].join(''),
    extraHtml: resumoHtml,
    botoes: [{ href: APP + '/admin-clientes.html', texto: 'Ver no painel &rarr;' }, wpp && { href: wpp, texto: 'Chamar no WhatsApp', cor: '#1E7F4F' }],
    nota: 'Responder este e-mail escreve direto para o cliente.',
    rodape: `Aviso automático da plataforma para a equipe: um por acesso de cliente (repetições em até ${JANELA_ACESSO_MIN} minutos contam como o mesmo acesso).`
  });
  return { assunto, texto, html };
}

async function resumoDoCliente(db, clienteId) {
  const [sols, pags, projs] = await Promise.all([
    db.select('solicitacoes', { select: 'status', cliente_id: 'eq.' + clienteId, limit: '500' }),
    db.select('pagamentos', { select: 'valor', cliente_id: 'eq.' + clienteId, status: 'eq.pendente', limit: '500' }),
    db.select('projetos', { select: 'status_projeto', cliente_id: 'eq.' + clienteId, limit: '500' })
  ]);
  const conta = (lista, f) => (lista || []).filter(f).length;
  return {
    analise: conta(sols, (s) => ['em_validacao', 'em_analise', 'ajustes_solicitados', 'aguardando_cliente'].includes(s.status)),
    aguardandoPagamento: conta(sols, (s) => s.status === 'aguardando_pagamento'),
    pagas: conta(sols, (s) => s.status === 'paga'),
    aberto: (pags || []).reduce((t, p) => t + Number(p.valor || 0), 0),
    projetosAtivos: conta(projs, (p) => !['concluido', 'cancelado'].includes(p.status_projeto))
  };
}

/**
 * Sinal de acesso de um cliente. Devolve { novo, email } — email: enviado | sem_configuracao | erro | null.
 * @param db cliente de lib/supabase.js (service_role)
 */
export async function registrarAcesso(db, clienteId, { pagina, userAgent } = {}, env = process.env) {
  const paginaOk = nomePagina(pagina) ? String(pagina).replace(/^\/+/, '').split(/[?#]/)[0] || 'inicio.html' : null;
  const dispositivo = descreverDispositivo(userAgent);
  const id = await db.rpc('registrar_acesso_cliente', {
    p_cliente: clienteId, p_pagina: paginaOk, p_dispositivo: dispositivo, p_janela_min: JANELA_ACESSO_MIN
  });
  if (id == null) return { novo: false, email: null };

  let status = 'erro';
  try {
    const [cliente, ultimos, resumo] = await Promise.all([
      db.um('profiles', { select: 'nome,email,telefone,created_at', id: 'eq.' + clienteId }),
      db.select('acessos_clientes', { select: 'id,created_at', cliente_id: 'eq.' + clienteId, order: 'created_at.desc', limit: '500' }),
      resumoDoCliente(db, clienteId).catch((e) => { registrarErro('acesso:resumo', e); return null; })
    ]);
    const atual = (ultimos || []).find((a) => String(a.id) === String(id));
    const anterior = (ultimos || []).find((a) => String(a.id) !== String(id));
    const msg = emailAcessoCliente({
      cliente: cliente || {}, quando: atual ? atual.created_at : new Date(), pagina: paginaOk, dispositivo,
      anterior: anterior ? anterior.created_at : null, totalAcessos: (ultimos || []).length, resumo
    });
    const envio = await enviarEmail({ para: EMAIL_AVISO_ACESSO, assunto: msg.assunto, texto: msg.texto, html: msg.html, responderPara: cliente && cliente.email }, env);
    status = envio.enviado ? 'enviado' : (envio.motivo === 'sem_configuracao' ? 'sem_configuracao' : 'erro');
    if (!envio.enviado) registrarErro('acesso:email', 'não enviado: ' + envio.motivo);
  } catch (e) {
    registrarErro('acesso:email', e);
  }
  try { await db.atualizar('acessos_clientes', { id: 'eq.' + id }, { email_status: status }); } catch (e) { registrarErro('acesso:status', e); }
  return { novo: true, email: status };
}
