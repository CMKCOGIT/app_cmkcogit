// =====================================================================
// app.js — base de todas as páginas: conexão com o Supabase, sessão,
// menu, chamadas à /api, solução "pendente" vinda do site e formatação.
// Ordem dos scripts em cada página:
//   supabase-js (CDN)  ->  /config.js  ->  js/app.js  ->  js/<página>.js
// =====================================================================

const CFG = window.COGIT_CONFIG || {};

(function diagnosticarConfig() {
  let problema = null;
  if (!window.COGIT_CONFIG) {
    problema = 'O arquivo /config.js não carregou. Abra a plataforma pelo servidor (<code>npm run dev</code> e depois ' +
      '<code>http://localhost:3000</code>), não com duplo clique no HTML nem com o Live Server do VS Code.';
  } else if (!CFG.supabaseUrl || !CFG.supabaseAnonKey) {
    problema = 'O servidor está rodando, mas não encontrou ' +
      [!CFG.supabaseUrl && 'SUPABASE_URL', !CFG.supabaseAnonKey && 'SUPABASE_ANON_KEY'].filter(Boolean).join(' e ') +
      '. No computador: confira o arquivo <code>.env.local</code> na MESMA pasta do <code>package.json</code> e reinicie o ' +
      '<code>npm run dev</code>. Na Vercel: Settings → Environment Variables e faça um novo deploy.';
  } else if (!window.supabase) {
    problema = 'A biblioteca do Supabase não carregou. Recarregue a página; se continuar, verifique a internet.';
  }
  if (!problema) return;
  const mostrar = () => document.body.insertAdjacentHTML('afterbegin',
    '<p role="alert"><strong>Plataforma não configurada.</strong> ' + problema + '</p>');
  if (document.body) mostrar(); else document.addEventListener('DOMContentLoaded', mostrar);
  throw new Error('Configuração incompleta');
})();

// Erro devolvido pelo login social (ex.: cancelou no Google). Lido ANTES de criar o
// cliente do Supabase, que também lê a URL ao iniciar.
const ERRO_RETORNO_AUTH = (function () {
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const codigo = params.get('error') || hash.get('error');
  if (!codigo) return null;
  return {
    codigo,
    detalhe: params.get('error_code') || hash.get('error_code') || '',
    descricao: params.get('error_description') || hash.get('error_description') || ''
  };
})();

// Aviso (não é erro) que o Supabase devolve na volta de um link de e-mail, lido antes de o
// cliente do Supabase limpar a URL. Troca de e-mail com "Secure email change" (ligado no
// projeto): o Supabase manda um link para o e-mail ATUAL e outro para o NOVO. O primeiro
// clicado volta com #message=Confirmation link accepted. Please proceed to confirm link
// sent to the other email; o segundo conclui a troca e volta com type=email_change.
const AVISO_RETORNO_AUTH = (function () {
  const params = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const mensagem = hash.get('message') || params.get('message') || '';
  const tipo = hash.get('type') || params.get('type') || '';
  if (!mensagem && tipo !== 'email_change') return null;
  return { mensagem, tipo };
})();
function textoAvisoRetornoAuth(aviso) {
  if (!aviso) return '';
  if (/other email/i.test(aviso.mensagem)) {
    return 'Primeiro link confirmado! Falta só o outro: por segurança, enviamos um link para o e-mail atual e outro para o novo. A troca acontece depois que você clicar nos dois.';
  }
  if (aviso.tipo === 'email_change') return 'E-mail alterado! A partir de agora, entre na plataforma com o novo e-mail.';
  // nunca o texto da URL: qualquer pessoa pode montar um link com uma mensagem falsa
  return 'O link do e-mail foi aberto. Entre com a sua conta para continuar.';
}
// Erro na URL faz o supabase-js APAGAR a sessão aberta ao iniciar: clicar, logado, num link
// de e-mail que não vale mais (ex.: de um pedido de troca anterior) deslogava a pessoa.
// O erro já foi lido acima (ERRO_RETORNO_AUTH): sai da URL antes de criar o cliente.
if (ERRO_RETORNO_AUTH) {
  const semErro = (texto) => {
    const p = new URLSearchParams(texto);
    ['error', 'error_code', 'error_description', 'sb'].forEach((k) => p.delete(k));
    return p.toString();
  };
  const busca = semErro(window.location.search.slice(1));
  const fragmento = semErro(window.location.hash.slice(1));
  history.replaceState(null, '', window.location.pathname + (busca ? '?' + busca : '') + (fragmento ? '#' + fragmento : ''));
}
// Leva o erro/aviso do link para o login quando a página exige login
function retornoAuthParaLogin() {
  const p = new URLSearchParams();
  if (ERRO_RETORNO_AUTH) {
    p.set('error', ERRO_RETORNO_AUTH.codigo);
    if (ERRO_RETORNO_AUTH.detalhe) p.set('error_code', ERRO_RETORNO_AUTH.detalhe);
    if (ERRO_RETORNO_AUTH.descricao) p.set('error_description', ERRO_RETORNO_AUTH.descricao);
  } else if (AVISO_RETORNO_AUTH && AVISO_RETORNO_AUTH.mensagem) {
    p.set('message', AVISO_RETORNO_AUTH.mensagem);
  }
  const s = p.toString();
  return s ? '#' + s : '';
}
// Link de troca de e-mail que não vale mais (já usado, vencido ou de um pedido substituído)
// Falha momentânea do servidor ou da internet (o Supabase às vezes responde "EOF",
// 500 ou a conexão cai): a pessoa não precisa ver o texto técnico.
function erroTemporario(erro) {
  const m = String((erro && erro.message) || erro || '');
  const status = Number(erro && erro.status) || 0;
  return status >= 500 || /\bEOF\b|unexpected|internal server|failed to fetch|networkerror|network request failed|load failed|timed? ?out|smtp|error sending/i.test(m);
}
const TEXTO_ERRO_TEMPORARIO = 'Tivemos uma falha momentânea de conexão. Espere alguns segundos e tente de novo.';
const TEXTO_ERRO_EMAIL_TEMPORARIO = 'Não conseguimos enviar o e-mail agora (falha momentânea). Espere alguns segundos e tente de novo.';
const TEXTO_LINK_EMAIL_INVALIDO = 'Este link não vale mais: ele já foi usado, venceu ou é de um pedido de troca anterior (a cada novo pedido, só os links do e-mail mais recente funcionam). Confira o e-mail atual da conta abaixo e, se precisar, peça a troca de novo.';

// ---------------------------------------------------------------------
// Sessão que chega na URL (#access_token=...: volta do Google ou link de e-mail). O supabase-js troca a
// sessão deste navegador por ela. Se o login não começou aqui (ex.: link mandado por outra pessoa),
// a pessoa confirma de qual conta se trata antes de entrar; sem confirmar, a URL é limpa.
// ---------------------------------------------------------------------
const CHAVE_FLUXO_AUTH = 'cmk_fluxo_auth_v1';
const VALIDADE_FLUXO_AUTH = 24 * 60 * 60 * 1000; // links de e-mail do Supabase valem até 24 h
// Chame ao começar um login com Google ou pedir um e-mail (cadastro, senha nova, troca de e-mail)
function marcarFluxoAuth() {
  try { localStorage.setItem(CHAVE_FLUXO_AUTH, String(Date.now() + VALIDADE_FLUXO_AUTH)); } catch (_) {}
}
(function conferirSessaoDaUrl() {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = hash.get('access_token');
  if (!token) return;
  let iniciadoAqui = false;
  try { iniciadoAqui = Number(localStorage.getItem(CHAVE_FLUXO_AUTH)) > Date.now(); } catch (_) {}
  if (iniciadoAqui) { try { localStorage.removeItem(CHAVE_FLUXO_AUTH); } catch (_) {} return; } // vale para uma volta só
  let conta = null; // só para mostrar: quem valida o token é o Supabase
  try {
    const bytes = Uint8Array.from(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    conta = JSON.parse(new TextDecoder().decode(bytes));
  } catch (_) {}
  const email = conta && typeof conta.email === 'string' ? conta.email.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 120) : '';
  if (email && window.confirm('Este link entra na plataforma com a conta:\n\n' + email + '\n\nEsta conta é sua? Se você não reconhece este e-mail, clique em Cancelar.')) return;
  history.replaceState(null, '', window.location.pathname + window.location.search);
})();

const db = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

// ---------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------
function esc(valor) {
  return String(valor ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// ---------------------------------------------------------------------
// Personalização: limpeza dos dados que o cliente envia (links, imagens, cores).
// Usada ao salvar E ao ler: o envio passa pelo navegador do cliente, então quem lê
// (equipe, editor do modelo, gerador do site) também limpa.
// ---------------------------------------------------------------------
const PERS_LINK_OK = /^(https?:\/\/|mailto:|tel:)/i;
// Botões dos modelos também apontam para uma seção (#contato) ou página do próprio site (privacidade.html)
const PERS_LINK_INTERNO = /^(#[\w-]*|[\w-]+\.html(#[\w-]*)?)$/;
const PERS_IMG_OK = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const PERS_SVG = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/;
const PERS_COR_OK = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
// Só http, https, mailto, tel e links internos do site. Qualquer outro valor (javascript:, data:, vbscript:...) vira vazio.
function limparLinkPersonalizacao(valor) {
  if (typeof valor !== 'string') return '';
  const v = valor.trim();
  // caracteres de controle e espaços internos no esquema são ignorados pelo navegador ("java\tscript:")
  if (!v || /[\u0000-\u001F\u007F\s]/.test(v.split(':')[0]) || /[\u0000-\u001F\u007F]/.test(v)) return '';
  return PERS_LINK_OK.test(v) || PERS_LINK_INTERNO.test(v) ? v : '';
}
function limparPersonalizacao(dados) {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
  const d = { ...dados };
  if (d.links && typeof d.links === 'object') {
    d.links = Object.fromEntries(Object.entries(d.links).map(([k, v]) => [k, limparLinkPersonalizacao(v)]));
  } else delete d.links;
  if (d.imagens && typeof d.imagens === 'object') {
    d.imagens = Object.fromEntries(Object.entries(d.imagens)
      .filter(([, i]) => i && typeof i === 'object' && typeof i.src === 'string' && PERS_IMG_OK.test(i.src))
      .map(([n, i]) => [n, { ...i, alt: typeof i.alt === 'string' ? i.alt : '' }]));
  } else delete d.imagens;
  if (d.cores && typeof d.cores === 'object') {
    d.cores = Object.fromEntries(Object.entries(d.cores).filter(([, v]) => typeof v === 'string' && PERS_COR_OK.test(v)));
  } else delete d.cores;
  return d;
}
// O editor aceita logotipo em SVG, que pode carregar código. Em vez de perder a imagem, ela vira PNG
// (desenhada pelo navegador dentro de um <img>, onde nada do SVG roda). Não deu: a imagem sai na limpeza.
function svgParaPng(src) {
  return new Promise((ok) => {
    const img = new Image();
    const prazo = setTimeout(() => ok(null), 8000);
    img.onerror = () => { clearTimeout(prazo); ok(null); };
    img.onload = () => {
      clearTimeout(prazo);
      try {
        const l = img.naturalWidth || 512, a = img.naturalHeight || 512;
        const escala = Math.min(1200 / Math.max(l, a), 8); // vetor pequeno ganha definição
        const tela = document.createElement('canvas');
        tela.width = Math.max(1, Math.round(l * escala));
        tela.height = Math.max(1, Math.round(a * escala));
        tela.getContext('2d').drawImage(img, 0, 0, tela.width, tela.height);
        ok(tela.toDataURL('image/png'));
      } catch (_) { ok(null); }
    };
    img.src = src;
  });
}
// Converte os SVG e limpa. É a porta de entrada: use esta para tudo o que vem do cliente.
async function prepararPersonalizacao(dados) {
  if (!dados || typeof dados !== 'object' || !dados.imagens || typeof dados.imagens !== 'object') return limparPersonalizacao(dados);
  const imagens = { ...dados.imagens };
  for (const [n, i] of Object.entries(imagens)) {
    if (i && typeof i.src === 'string' && PERS_SVG.test(i.src)) imagens[n] = { ...i, src: (await svgParaPng(i.src)) || '' };
  }
  return limparPersonalizacao({ ...dados, imagens });
}
// Baixa a personalização do Storage, limpa e entrega o JSON limpo como download (nunca o arquivo bruto).
async function baixarPersonalizacaoLimpa(caminho, nomeArquivo) {
  const { data, error } = await db.storage.from('arquivos').download(caminho);
  if (error || !data) return false;
  let dados;
  try { dados = await prepararPersonalizacao(JSON.parse(await data.text())); } catch (_) { dados = null; }
  if (!dados) return false;
  const url = URL.createObjectURL(new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = nomeArquivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}
function brl(valor) {
  return Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
function fmtData(data) {
  if (!data) return '-';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(data) ? new Date(data + 'T00:00:00') : new Date(data);
  return d.toLocaleDateString('pt-BR');
}
// (17) 3198-3769 ou (17) 99999-9999 enquanto digita
function formatarTelefone(valor) {
  const d = String(valor || '').replace(/\D/g, '').slice(0, 11);
  if (d.length > 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  if (d.length > 6) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
  if (d.length > 2) return '(' + d.slice(0, 2) + ') ' + d.slice(2);
  return d;
}
// CPF (11 números) ou CNPJ (14). A mesma regra roda no banco (documento_valido).
function documentoValido(valor) {
  const d = String(valor || '').replace(/\D/g, '');
  if (!/^(\d{11}|\d{14})$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const n = [...d].map(Number);
  const dv = (pesos) => {
    const s = pesos.reduce((t, p, i) => t + n[i] * p, 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  if (d.length === 11) {
    const p1 = [10, 9, 8, 7, 6, 5, 4, 3, 2];
    return dv(p1) === n[9] && dv([11, ...p1]) === n[10];
  }
  const p1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  return dv(p1) === n[12] && dv([6, ...p1]) === n[13];
}
function formatarDocumento(valor) {
  const d = String(valor || '').replace(/\D/g, '').slice(0, 14);
  const partes = d.length <= 11 ? [[3, ''], [3, '.'], [3, '.'], [2, '-']] : [[2, ''], [3, '.'], [3, '.'], [4, '/'], [2, '-']];
  let i = 0;
  return partes.map(([qtd, sep]) => {
    const pedaco = d.slice(i, i += qtd);
    return pedaco ? sep + pedaco : '';
  }).join('');
}
// Na tela o documento aparece mascarado: ***.456.789-** / **.345.678/0001-**
function mascararDocumento(valor) {
  const d = String(valor || '').replace(/\D/g, '');
  if (d.length === 11) return '***.' + d.slice(3, 6) + '.' + d.slice(6, 9) + '-**';
  if (d.length === 14) return '**.' + d.slice(2, 5) + '.' + d.slice(5, 8) + '/' + d.slice(8, 12) + '-**';
  return '';
}
function fmtDataHora(data) {
  return data ? new Date(data).toLocaleString('pt-BR') : '-';
}

const ROTULOS = {
  solicitacao: {
    em_validacao: 'Aguardando análise da CMK',
    em_analise: 'Em análise',
    ajustes_solicitados: 'Ajustes solicitados',
    aguardando_cliente: 'Aguardando aprovação do cliente',
    aguardando_pagamento: 'Aprovado pela CMK — aguardando pagamento',
    paga: 'Pagamento confirmado',
    cancelada: 'Cancelada'
  },
  pagamento: { pendente: 'Pendente', pago: 'Pago', falhou: 'Falhou', cancelado: 'Cancelado', reembolsado: 'Reembolsado' },
  mp: {
    approved: 'aprovado', pending: 'aguardando pagamento', in_process: 'em análise',
    authorized: 'autorizado', rejected: 'recusado', cancelled: 'cancelado',
    refunded: 'estornado', charged_back: 'contestado'
  },
  metodo: { pix: 'Pix', cartao: 'Cartão', boleto: 'Boleto', outro: 'Outro' },
  projeto: {
    em_andamento: 'Em andamento', aguardando_cliente: 'Aguardando você', concluido: 'Concluído',
    pausado: 'Pausado', cancelado: 'Cancelado'
  },
  status_pagamento: { pendente: 'Pendente', parcial: 'Parcial', pago: 'Pago', atrasado: 'Atrasado', reembolsado: 'Reembolsado' },
  etapa: { pendente: 'Pendente', em_andamento: 'Em andamento', concluida: 'Concluída' },
  funcionalidade: {
    aguardando_pagamento: 'Aguardando pagamento', paga: 'Paga — na fila', em_andamento: 'Em desenvolvimento',
    entregue: 'Entregue', cancelada: 'Cancelada'
  },
  tipo: {
    portfolio: 'Portfólio', landing_page: 'Landing Page', institucional: 'Site institucional', loja: 'Loja virtual',
    saas: 'Produto digital / plataforma', sistema: 'Sistema', automacao: 'Automação / integração',
    consultoria: 'Consultoria', identidade: 'Identidade visual', outro: 'Outro'
  }
};
function rotulo(grupo, valor) {
  return (ROTULOS[grupo] && ROTULOS[grupo][valor]) || valor || '-';
}

// Progresso do projeto em %: o definido pelo admin (sql/13) ou etapas concluídas de 8
// (ou pela etapa atual, se as etapas não vierem)
function progressoProjeto(p) {
  if (p.status_projeto === 'concluido') return 100;
  if (p.progresso != null) return Math.min(100, Math.max(0, Math.round(Number(p.progresso))));
  const etapas = p.projeto_etapas || [];
  if (etapas.length) return Math.round(etapas.filter((e) => e.status === 'concluida').length / etapas.length * 100);
  return Math.round(((p.etapa_atual || 1) - 1) / 8 * 100);
}
function barraProgresso(pct) {
  return `<progress max="100" value="${Number(pct)}">${Number(pct)}%</progress> <strong>${Number(pct)}%</strong>`;
}

// Anel de progresso (preenche ao entrar na tela). Rótulo para leitores de tela.
function anelHtml(pct, rotulo, grande = false) {
  const n = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  return `<span class="anel" data-anel${grande ? ' data-grande' : ''} style="--pct:${n}" role="img" aria-label="${esc(rotulo || n + '% concluído')}"><span aria-hidden="true">${n}%</span></span>`;
}

// Card de indicador. k = { rotulo, valor (número), formato: 'numero'|'brl', icone, href,
// formato também 'pct'; nota, destaque, alerta: 'perigo'|'atencao', variacao: { pct, sentido: 'subiu'|'desceu', texto } }
function kpiHtml(k) {
  const valor = k.formato === 'brl' ? brl(k.valor) : (Number(k.valor) || 0) + (k.formato === 'pct' ? '%' : '');
  const variacao = k.variacao ? `<span class="kpi-variacao" data-sentido="${esc(k.variacao.sentido)}">${icone(k.variacao.sentido === 'desceu' ? 'desceu' : 'subiu')}${esc(k.variacao.texto)}</span>` : '';
  const corpo = `
    <span class="kpi-rotulo">${esc(k.rotulo)}</span>
    <span class="kpi-icone" aria-hidden="true">${icone(k.icone || 'info')}</span>
    <strong class="kpi-valor" data-contar="${Number(k.valor) || 0}" data-formato="${k.formato || 'numero'}">${esc(valor)}</strong>
    ${variacao || k.nota ? `<small class="kpi-nota">${variacao}${k.nota ? `<span>${esc(k.nota)}</span>` : ''}</small>` : ''}`;
  return `<li class="kpi"${k.destaque ? ' data-destaque' : ''}${k.alerta ? ` data-alerta="${esc(k.alerta)}"` : ''}>${k.href ? `<a href="${esc(k.href)}">${corpo}</a>` : `<div>${corpo}</div>`}</li>`;
}

// ---------------------------------------------------------------------
// Movimento: contadores, anéis e revelação ao rolar. Tudo já nasce com o
// valor final no HTML; a animação só acontece com movimento permitido.
// ---------------------------------------------------------------------
const MOVIMENTO_REDUZIDO = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!MOVIMENTO_REDUZIDO && 'IntersectionObserver' in window) document.documentElement.classList.add('anima');

function animarNumeros(raiz = document) {
  const alvos = [...raiz.querySelectorAll('[data-contar]:not([data-contado]), [data-anel]:not(.visivel)')];
  if (!alvos.length) return;
  const mostrar = (el) => {
    if (el.hasAttribute('data-anel')) { el.classList.add('visivel'); return; }
    el.setAttribute('data-contado', '');
    const fim = Number(el.dataset.contar) || 0;
    const fmt = (v) => (el.dataset.formato === 'brl' ? brl(v) : Math.round(v) + (el.dataset.formato === 'pct' ? '%' : ''));
    if (MOVIMENTO_REDUZIDO || !fim) { el.textContent = fmt(fim); return; }
    const inicio = performance.now();
    const dur = 900;
    const passo = (t) => {
      const x = Math.min(1, (t - inicio) / dur);
      const e = 1 - Math.pow(1 - x, 3);
      el.textContent = fmt(x < 1 ? (el.dataset.formato === 'brl' ? fim * e : Math.floor(fim * e)) : fim);
      if (x < 1) requestAnimationFrame(passo);
    };
    requestAnimationFrame(passo);
  };
  if (!('IntersectionObserver' in window)) { alvos.forEach(mostrar); return; }
  const io = new IntersectionObserver((entradas) => entradas.forEach((en) => {
    if (en.isIntersecting) { io.unobserve(en.target); mostrar(en.target); }
  }), { threshold: 0.3 });
  alvos.forEach((el) => io.observe(el));
}

// Revela ao rolar só o que começa fora da tela (o que já está visível não pisca).
function revelar(seletor = '.coluna-principal > *, .coluna-lateral > *, [data-revelar-grupo] > *') {
  if (!document.documentElement.classList.contains('anima')) return;
  const alvos = [...document.querySelectorAll(seletor)].filter((el) => !el.hasAttribute('data-revelar') && !el.hidden);
  const io = new IntersectionObserver((entradas) => entradas.forEach((en) => {
    if (en.isIntersecting) { io.unobserve(en.target); en.target.classList.add('visivel'); }
  }), { rootMargin: '0px 0px -8% 0px' });
  alvos.forEach((el, i) => {
    if (el.getBoundingClientRect().top < window.innerHeight) return;
    el.setAttribute('data-revelar', '');
    el.style.setProperty('--atraso', Math.min(i % 4, 3) * 70 + 'ms');
    io.observe(el);
  });
}

// Lista de itens de uma solicitação (resumo calculado pelo servidor)
function itensHtml(resumo) {
  const r = resumo || {};
  const formato = (m) => (m === 'sob-medida' ? ' — sob medida' : m === 'modelos-prontos' ? ' — modelo pronto' : '');
  const preco = (p, t) => (p == null ? 'sob análise' : (t === 'from' ? 'a partir de ' : '') + brl(p));
  return [
    ...(r.itens || []).map((i) => `<li>${esc(i.nome)}${formato(i.modelo)} <small>(${preco(i.preco, i.tipo_preco)})</small></li>`),
    ...(r.complementos || []).map((c) => `<li>+ ${esc(c.nome)}${c.quantidade > 1 ? ' × ' + Number(c.quantidade) : ''} <small>(${preco(c.preco, c.tipo_preco)})</small></li>`),
    ...(r.mensais || []).map((m) => `<li>${esc(m.nome)} <small>(${m.cobranca === 'solicitação' ? 'por solicitação, a partir de' : 'mensalidade de'} ${m.preco != null ? brl(m.preco) : ''}, começa depois do 1º mês grátis)</small></li>`),
    ...(r.desconto ? [`<li>Desconto da combinação ${esc(r.desconto.nome)} <small>(${Number(r.desconto.percentual)}%: − ${brl(r.desconto.valor)})</small></li>`] : [])
  ].join('');
}

// Itens podem sair de uma solicitação (cliente dono ou admin) até ela ser paga.
// O servidor recalcula o preço; quem remove a última solução precisa cancelar a solicitação.
const STATUS_ABERTOS = ['em_validacao', 'em_analise', 'ajustes_solicitados', 'aguardando_cliente', 'aguardando_pagamento'];
function solicitacaoEditavel(s) {
  return STATUS_ABERTOS.includes(s.status);
}
// Pílula de status: texto + cor (nunca só cor)
const TOM_STATUS = {
  solicitacao: { em_validacao: 'atencao', em_analise: 'info', ajustes_solicitados: 'perigo', aguardando_cliente: 'atencao', aguardando_pagamento: 'info', paga: 'ok', cancelada: 'neutro' },
  pagamento: { pendente: 'atencao', pago: 'ok', falhou: 'perigo', cancelado: 'neutro', reembolsado: 'neutro' },
  projeto: { em_andamento: 'info', aguardando_cliente: 'atencao', pausado: 'neutro', concluido: 'ok', cancelado: 'neutro' }
};
// Resultados de aplicar_pagamento_mp (sql/09, sql/33) que pedem ação da equipe: entrou dinheiro e nada foi liberado
const PROBLEMAS_PAGAMENTO = ['valor_divergente', 'pago_em_duplicidade', 'solicitacao_nao_liberada', 'cobranca_cancelado', 'cobranca_reembolsado', 'cobranca_falhou'];
const ROTULO_RESULTADO_MP = {
  pago: 'Pago e liberado', sem_alteracao: 'Sem mudança', ja_processado: 'Já processado', reembolsado: 'Estornado', ignorado: 'Ignorado',
  pagamento_inexistente: 'Cobrança não encontrada', valor_divergente: 'Valor não confere', pago_em_duplicidade: 'Pago em duplicidade',
  solicitacao_nao_liberada: 'Solicitação não aprovada', cobranca_cancelado: 'Pago com a cobrança cancelada',
  cobranca_reembolsado: 'Pago com a cobrança estornada', cobranca_falhou: 'Pago com a cobrança com falha'
};
const ROTULO_ORIGEM_MP = { plataforma: 'Pago na página da CMK', reembolso: 'Estorno pela plataforma', webhook: 'Aviso automático', retorno: 'Volta do checkout', verificacao: '"Já paguei"', conciliacao: 'Conciliação diária' };

function etiquetaStatus(grupo, valor) {
  return `<span data-etiqueta="${(TOM_STATUS[grupo] || {})[valor] || 'neutro'}">${esc(rotulo(grupo, valor))}</span>`;
}

function valorSolicitacao(s) {
  if (s.valor_final != null) return brl(s.valor_final);
  if (s.tipo_preco === 'free') return 'Gratuito';
  if (Number(s.valor_calculado) > 0) return 'A partir de ' + brl(s.valor_calculado) + ' (confirmado na análise da CMK)';
  return 'Definido na análise da CMK';
}

// ---------------------------------------------------------------------
// Cupom digitado no "Monte sua solução" do site (sql/40): mostra o desconto já na plataforma,
// antes do pagamento. A regra vem do servidor (GET /api/solicitacoes?cupom=); o valor cobrado é
// sempre calculado no servidor quando a cobrança é criada (sobre o valor aprovado pela CMK).
// ---------------------------------------------------------------------
const regrasCupomSite = {};
function regraCupomSite(codigo) {
  const c = String(codigo || '').toUpperCase();
  if (!/^[A-Z0-9_-]{3,40}$/.test(c)) return Promise.resolve(null);
  if (!regrasCupomSite[c]) {
    regrasCupomSite[c] = fetch('/api/solicitacoes?cupom=' + encodeURIComponent(c), { cache: 'no-store' })
      .then((r) => r.json())
      .then((r) => (r && r.ok ? (r.valido && r.cupom ? r.cupom : false) : null))
      .catch(() => null); // sem conexão: null (não diz que o cupom é inválido)
  }
  return regrasCupomSite[c];
}
// { percentual, desconto, total } do cupom sobre este valor (mesma regra do servidor, em centavos)
function descontoCupom(regra, base) {
  const b = Math.round(Number(base) * 100);
  if (!regra || !(b > 0)) return null;
  const faixa = regra.valor_faixa != null && regra.percentual_faixa != null && b >= Math.round(Number(regra.valor_faixa) * 100);
  const p = Number(faixa ? regra.percentual_faixa : regra.percentual);
  const d = Math.round((b * p) / 100);
  return { percentual: p, desconto: d / 100, total: (b - d) / 100 };
}
const pctCupom = (n) => Number(n).toLocaleString('pt-BR') + '%';
// Mesma regra do servidor (lib/cupons.js): com o desconto, o valor não pode ficar abaixo de R$ 1,00
const CUPOM_VALOR_MINIMO = 1;
const textoCupomAbaixoDoMinimo = (codigo) => `O cupom ${codigo} não se aplica a este valor: com o desconto, ficaria abaixo do mínimo de R$ 1,00 para pagamento.`;
// Texto do cupom de uma solicitação (lista e detalhes).
// cobranca: a cobrança em aberto da solicitação, se já existir (aí vale o que está nela).
// O cupom do site entra sozinho na cobrança até o cliente removê-lo no pagamento (sql/41).
function textoCupomSolicitacao(s, regra, cobranca) {
  if (!s.cupom_codigo || s.cupom_removido_em || s.status === 'paga' || s.status === 'cancelada') return '';
  if (cobranca && cobranca.cupom_codigo) {
    return `Com o cupom ${cobranca.cupom_codigo}: ${brl(cobranca.valor)} (− ${brl(cobranca.desconto_valor)})`;
  }
  if (regra === false) return `O cupom ${s.cupom_codigo} usado no site não está mais disponível.`;
  const exato = s.valor_final != null;
  const base = exato ? s.valor_final : Number(s.valor_calculado) > 0 ? s.valor_calculado : null;
  const calc = descontoCupom(regra, base);
  if (!calc) return `Cupom ${s.cupom_codigo} do site: o desconto entra no pagamento.`;
  if (calc.total < CUPOM_VALOR_MINIMO) return textoCupomAbaixoDoMinimo(s.cupom_codigo);
  return exato
    ? `Com o cupom ${s.cupom_codigo} (${pctCupom(calc.percentual)}): ${brl(calc.total)} (− ${brl(calc.desconto)})`
    : `Com o cupom ${s.cupom_codigo} (${pctCupom(calc.percentual)}): a partir de ${brl(calc.total)} (− ${brl(calc.desconto)})`;
}

// Só links da própria plataforma (as notificações são geradas pelo banco)
function linkInterno(link) {
  return /^[a-z-]+\.html([?#][\w=&%#.-]*)?$/i.test(link || '');
}

function tempoRelativo(data) {
  const min = Math.round((Date.now() - new Date(data).getTime()) / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return 'há ' + min + ' min';
  const h = Math.round(min / 60);
  if (h < 24) return 'há ' + h + ' h';
  const d = Math.round(h / 24);
  return d < 7 ? 'há ' + d + (d === 1 ? ' dia' : ' dias') : fmtData(data);
}

// Linha do tempo agrupada por dia, com ícone por tipo de evento
const ICONE_EVENTO = { etapa: 'avancar', arquivo: 'comprovante', pagamento: 'pagamentos', pendencia: 'alerta', solicitacao: 'solicitacoes', funcionalidade: 'adquirir', concluido: 'aprovar', mensagem: 'mensagens', tarefa: 'quadros', jornada: 'criar', pagamento_confirmado: 'pagamentos', pagamento_revisar: 'alerta' };
function rotuloDia(data) {
  const d = new Date(data);
  const hoje = new Date();
  const ontem = new Date(hoje); ontem.setDate(hoje.getDate() - 1);
  const mesmo = (a, b) => a.toDateString() === b.toDateString();
  return mesmo(d, hoje) ? 'Hoje' : mesmo(d, ontem) ? 'Ontem' : fmtData(data);
}
function linhaDoTempoHtml(lista) {
  let dia = '';
  return lista.map((n) => {
    const r = rotuloDia(n.created_at);
    const cabeca = r !== dia ? `<li class="linha-tempo-dia" aria-hidden="true">${esc(r)}</li>` : '';
    dia = r;
    const titulo = linkInterno(n.link) ? `<a class="evento-titulo" href="${esc(n.link)}">${esc(n.titulo)}</a>` : `<strong class="evento-titulo">${esc(n.titulo)}</strong>`;
    return `${cabeca}<li class="evento" data-notificacao="${esc(n.id)}" data-tipo="${esc(n.tipo || '')}"${n.lida ? '' : ' data-nova'}>
      <span class="evento-icone" aria-hidden="true">${icone(ICONE_EVENTO[n.tipo] || 'notificacoes')}</span>
      ${titulo}<time class="evento-quando" datetime="${esc(n.created_at)}">${esc(tempoRelativo(n.created_at))}${n.lida ? '' : '<span class="so-leitor-tela"> (nova)</span>'}</time>
      ${n.mensagem ? `<p class="evento-texto">${esc(n.mensagem)}</p>` : ''}</li>`;
  }).join('');
}

// ---------------------------------------------------------------------
// Áreas por papel: o admin não compra nada, então as telas de cliente
// (compra, checkout, "meus" projetos) não existem para ele, e vice-versa.
// O banco (RLS) e as rotas /api também bloqueiam; isto é a navegação.
// ---------------------------------------------------------------------
const INICIO_ADMIN = 'admin-inicio.html';
const PAGINAS_SO_CLIENTE = ['inicio.html', 'continuar.html', 'pagamentos.html', 'pagar.html', 'projetos.html', 'funcionalidades.html'];
const PAGINAS_SO_ADMIN = [INICIO_ADMIN, 'admin.html', 'admin-solicitacao.html', 'admin-pagamentos.html', 'admin-projetos.html', 'admin-clientes.html', 'admin-quadros.html'];

function ehAdmin(perfil) {
  return Boolean(perfil && perfil.role === 'admin');
}
function paginaAtual() {
  return window.location.pathname.split('/').pop() || 'index.html';
}
function paginaInicial(perfil) {
  return ehAdmin(perfil) ? INICIO_ADMIN : 'inicio.html';
}

// ---------------------------------------------------------------------
// Links externos
// ---------------------------------------------------------------------
function urlSite(caminho) {
  return (CFG.siteUrl || 'https://www.cmkcogit.com.br') + '/' + String(caminho || '').replace(/^\/+/, '');
}
// "Voltar para o site": o site manda ?volta=<página onde a pessoa estava> ao abrir a plataforma.
// Só vale endereço do próprio site (evita redirecionar para fora); fica nesta aba até ela fechar.
const CHAVE_VOLTA = 'cogit_volta_site';
function origensDoSite() {
  const base = new URL(CFG.siteUrl || 'https://www.cmkcogit.com.br');
  const host = base.hostname.replace(/^www\./, '');
  return new Set([base.origin, 'https://' + host, 'https://www.' + host, 'http://localhost:4173', 'http://127.0.0.1:4173']);
}
function enderecoDoSite(valor) {
  try {
    const u = new URL(valor);
    return origensDoSite().has(u.origin) && /^https?:$/.test(u.protocol) ? u.origin + u.pathname + u.search + u.hash : null;
  } catch (_) { return null; }
}
(function capturarVolta() {
  const params = new URLSearchParams(window.location.search);
  const pedido = enderecoDoSite(params.get('volta') || '');
  if (pedido) {
    try { sessionStorage.setItem(CHAVE_VOLTA, pedido); } catch (_) {}
    params.delete('volta');
    const limpa = window.location.pathname + (params.toString() ? '?' + params : '') + window.location.hash;
    history.replaceState(history.state, '', limpa); // o endereço da plataforma fica limpo
  }
})();
function voltarParaSite() {
  let guardado = null;
  try { guardado = enderecoDoSite(sessionStorage.getItem(CHAVE_VOLTA) || ''); } catch (_) {}
  // sem o parâmetro: quem veio do site (o navegador só informa o domínio) volta para a página inicial dele
  const veioDoSite = document.referrer && enderecoDoSite(document.referrer);
  return guardado || veioDoSite || urlSite('');
}
function linkWhatsApp(mensagem) {
  return 'https://wa.me/551731983769?text=' + encodeURIComponent(mensagem);
}
// Domínio do cliente como link seguro (só http/https)
function linkDominio(dominio) {
  const d = String(dominio || '').trim();
  if (!d) return '';
  const url = /^https?:\/\//i.test(d) ? d : 'https://' + d;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return esc(d);
    return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(d)}</a>`;
  } catch (_) {
    return esc(d);
  }
}
function urlMercadoPagoValida(url) {
  return /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.[a-z]{2})?\//i.test(url || '');
}

// ---------------------------------------------------------------------
// Solução "pendente": o que o visitante montou no site e trouxe no link
// app.cmkcogit.com.br/continuar.html#cfg=...  Fica guardada NESTE navegador
// até o cliente entrar/cadastrar (inclusive se precisar confirmar o e-mail).
// ---------------------------------------------------------------------
const CHAVE_PENDENTE = 'cogit_solucao_pendente_v1';
const VALIDADE_PENDENTE = 7 * 24 * 60 * 60 * 1000;

function decodificarCfg(b64) {
  try {
    const bin = atob(String(b64).replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const cfg = JSON.parse(new TextDecoder().decode(bytes));
    if (!cfg || cfg.v !== 1 || !Array.isArray(cfg.servicos) || !cfg.servicos.length || typeof cfg.ref !== 'string') return null;
    return cfg;
  } catch (_) {
    return null;
  }
}

// Lê #cfg=... da barra de endereço, guarda e limpa a URL. Devolve true se achou.
function capturarCfgDaUrl() {
  const m = window.location.hash.match(/[#&]cfg=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  const cfg = decodificarCfg(m[1]);
  history.replaceState(null, '', window.location.pathname + window.location.search);
  if (!cfg) return false;
  // Qualquer página pode abrir um link com #cfg: nada vai para a conta antes de a pessoa confirmar.
  // A solução que já esperava aqui (se for outra) volta se ela descartar a do link.
  const atual = lerRegistroPendente();
  const outra = atual && atual.cfg.ref !== cfg.ref ? atual : null;
  gravarPendente({ cfg, expira: Date.now() + VALIDADE_PENDENTE, confirmada: false, ...(outra ? { anterior: { ...outra, anterior: undefined } } : {}) });
  return true;
}
function gravarPendente(registro) {
  try { localStorage.setItem(CHAVE_PENDENTE, JSON.stringify(registro)); } catch (_) {}
}
function lerRegistroPendente() {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE_PENDENTE));
    if (v && v.cfg && v.expira > Date.now()) return v;
  } catch (_) {}
  limparPendente();
  return null;
}
function lerPendente() {
  const v = lerRegistroPendente();
  return v ? v.cfg : null;
}
// false: veio de um link e a pessoa ainda não viu o resumo e confirmou
function pendenteConfirmada() {
  const v = lerRegistroPendente();
  return Boolean(v && v.confirmada !== false);
}
// A pessoa viu o resumo e seguiu (botão "Confirmar envio", ou entrou/criou a conta na tela que mostra o resumo)
function confirmarPendente() {
  const v = lerRegistroPendente();
  if (v) gravarPendente({ ...v, confirmada: true, anterior: undefined });
}
// Descarta a solução do link; a que já estava guardada antes (se havia) volta
function descartarPendente() {
  const v = lerRegistroPendente();
  if (v && v.anterior && v.anterior.cfg && v.anterior.expira > Date.now()) gravarPendente(v.anterior); else limparPendente();
}
function limparPendente() {
  try { localStorage.removeItem(CHAVE_PENDENTE); } catch (_) {}
}

// ---------------------------------------------------------------------
// Personalização de modelo pronto: o cliente monta o site no editor do modelo
// (cmkcogit.com.br/templates/...) e clica em "Enviar para a CMKCOGIT". O editor abre
// esta página com #cfg (personalizacao: true) e entrega cores, textos e imagens por
// postMessage. Guardamos NESTE navegador (IndexedDB, por 7 dias) até existir a
// solicitação; aí o arquivo vai para o Storage em solicitacoes/<id>/personalizacao.json.
// ---------------------------------------------------------------------
const PERS_LIMITE = 15 * 1024 * 1024; // imagens já chegam reduzidas pelo editor
function persDb(modo, fn) {
  return new Promise((ok, falha) => {
    let req;
    try { req = indexedDB.open('cogit_personalizacao', 1); } catch (e) { return falha(e); }
    req.onupgradeneeded = () => req.result.createObjectStore('envios', { keyPath: 'ref' });
    req.onerror = () => falha(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('envios', modo);
      const r = fn(tx.objectStore('envios'));
      tx.oncomplete = () => ok(r && r.result);
      tx.onerror = () => falha(tx.error);
    };
  });
}
const persSalvar = (registro) => persDb('readwrite', (s) => s.put(registro));
const persApagar = (ref) => persDb('readwrite', (s) => s.delete(ref));
const persListar = () => persDb('readonly', (s) => s.getAll()).then((l) => (l || []).filter((x) => x.expira > Date.now()));

// Espera o editor entregar a personalização (só quando o #cfg pede e a aba veio do editor).
function receberPersonalizacao(cfg) {
  if (!cfg || cfg.personalizacao !== true || !window.opener) return Promise.resolve(false);
  return new Promise((resolver) => {
    const origens = origensDoSite();
    const fim = (v) => { window.removeEventListener('message', aoReceber); clearTimeout(prazo); resolver(v); };
    const prazo = setTimeout(() => fim(false), 12000);
    async function aoReceber(e) {
      const m = e.data;
      if (e.source !== window.opener || !origens.has(e.origin) || !m || m.type !== 'cmk:personalizacao' || m.ref !== cfg.ref) return;
      try {
        const dados = await prepararPersonalizacao(m.dados);
        if (!dados || typeof dados.modelo !== 'string' || JSON.stringify(dados).length > PERS_LIMITE) throw new Error('inválida');
        await persSalvar({ ref: cfg.ref, dados, solicitacaoId: null, expira: Date.now() + VALIDADE_PENDENTE });
        e.source.postMessage({ type: 'cmk:personalizacao:recebida', ref: cfg.ref }, e.origin);
        fim(true);
      } catch (_) {
        e.source.postMessage({ type: 'cmk:personalizacao:erro', ref: cfg.ref }, e.origin);
        fim(false);
      }
    }
    window.addEventListener('message', aoReceber);
    // avisa o editor (a origem dele é uma das do site) que esta aba está pronta para receber
    origens.forEach((o) => { try { window.opener.postMessage({ type: 'cmk:personalizacao:pronto', ref: cfg.ref }, o); } catch (_) {} });
  });
}

// Depois que a solicitação existe: liga a personalização a ela e envia ao Storage.
// 'enviado' | 'sem-dados' (o site não entregou a personalização a esta aba) | 'falhou' (dá para tentar de novo)
async function vincularPersonalizacao(ref, solicitacaoId) {
  const lista = await persListar().catch(() => []);
  const reg = lista.find((x) => x.ref === ref);
  if (!reg) return 'sem-dados';
  await persSalvar({ ...reg, solicitacaoId });
  return (await enviarPersonalizacoes()) ? 'enviado' : 'falhou';
}
async function enviarPersonalizacoes() {
  const lista = await persListar().catch(() => []);
  let falhas = 0;
  for (const reg of lista.filter((x) => x.solicitacaoId)) {
    const caminho = 'solicitacoes/' + reg.solicitacaoId + '/personalizacao.json';
    const blob = new Blob([JSON.stringify(await prepararPersonalizacao(reg.dados))], { type: 'application/json' });
    const { error } = await db.storage.from('arquivos').upload(caminho, blob, { contentType: 'application/json', upsert: false });
    if (!error || /exist|duplicate/i.test(error.message || '') || String(error.statusCode) === '409') await persApagar(reg.ref).catch(() => {});
    else falhas += 1;
  }
  return falhas === 0;
}

function resumoPendenteHtml(cfg, notasAte = 200) {
  const itens = (cfg.servicos || []).map((s) => {
    const formato = s.modelo === 'sob-medida' ? ' — sob medida' : s.modelo === 'modelos-prontos' ? ' — modelo pronto' : '';
    return '<li>' + esc(s.nome || s.id) + formato + '</li>';
  });
  (cfg.complementos || []).forEach((c) => itens.push('<li>+ ' + esc(c.nome || c.id) + '</li>'));
  const notas = typeof cfg.notas === 'string' ? cfg.notas.trim() : '';
  return '<ul>' + itens.join('') + '</ul>' + (notas ? '<p class="texto-livre">Seu contexto: ' + esc(notas.slice(0, notasAte)) + (notas.length > notasAte ? '…' : '') + '</p>' : '')
    + (cfg.estimativa ? '<p>Estimativa vista no site: ' + esc(cfg.estimativa) + '</p>' : '')
    + (cfg.cupom ? '<p data-cupom-pendente>Cupom ' + esc(cfg.cupom) + ' guardado: o desconto entra no pagamento, depois da aprovação da CMK.</p>' : '');
}
// Resumo da solução que veio do site: completa a linha do cupom com o valor com desconto
async function completarCupomPendente(alvo, cfg) {
  const linha = alvo && cfg && cfg.cupom ? alvo.querySelector('[data-cupom-pendente]') : null;
  if (!linha) return;
  const regra = await regraCupomSite(cfg.cupom);
  if (regra === false) { linha.textContent = 'O cupom ' + cfg.cupom + ' não está mais disponível. Se tiver outro, use na etapa de pagamento.'; return; }
  const m = String(cfg.estimativa || '').match(/R\$\s*([\d.]+(?:,\d{1,2})?)/);
  const base = m ? Number(m[1].replace(/\./g, '').replace(',', '.')) : null;
  const calc = descontoCupom(regra, base);
  if (!calc) return;
  if (calc.total < CUPOM_VALOR_MINIMO) { linha.textContent = textoCupomAbaixoDoMinimo(cfg.cupom); return; }
  const aPartir = /a partir/i.test(cfg.estimativa);
  linha.innerHTML = '<strong>Cupom ' + esc(cfg.cupom) + ' (' + pctCupom(calc.percentual) + '):</strong> ' + (aPartir ? 'a partir de ' : '') + esc(brl(calc.total))
    + ' (− ' + esc(brl(calc.desconto)) + '). O desconto entra no pagamento, sobre o valor aprovado pela CMK.';
}

// Depois do login: continuar a solução do site ou ir para o início
function proximaPagina() {
  return lerPendente() ? 'continuar.html' : 'inicio.html';
}

// ---------------------------------------------------------------------
// Sessão
// ---------------------------------------------------------------------
async function getSessao() {
  const { data } = await db.auth.getSession();
  return data.session;
}

// Perfil lido do BANCO (RLS: só o próprio). Sem perfil (ex.: o cadastro automático
// falhou) -> cria pelo garantir_perfil(). Falha de consulta -> lança erro: sem o
// perfil não dá para saber se o cadastro foi concluído, então nada é liberado.
async function getPerfil() {
  const sessao = await getSessao();
  if (!sessao) return null;
  const consultar = () => db.from('profiles')
    .select('id, nome, email, telefone, role, created_at, aceite_termos_em, cadastro_concluido_em')
    .eq('id', sessao.user.id).maybeSingle();
  let { data, error } = await consultar();
  if (!error && !data) {
    const criado = await db.rpc('garantir_perfil');
    if (criado.error) error = criado.error;
    else ({ data, error } = await consultar());
  }
  if (error || !data) {
    console.error('Erro ao carregar perfil:', error ? error.message : 'perfil não encontrado');
    throw new Error('Não foi possível carregar seu cadastro agora. Verifique sua conexão e tente novamente.');
  }
  return data;
}

// Cadastro concluído = gravado no banco por concluir_cadastro() (ou contas antigas).
const PAGINA_CADASTRO = 'completar-cadastro.html';
function cadastroConcluido(perfil) {
  return Boolean(perfil && perfil.cadastro_concluido_em);
}

// Chame no começo de toda página protegida. Sem login -> vai para o login;
// cadastro incompleto -> vai para "Concluir cadastro" (replace: o "voltar" não retorna aqui).
async function protegerPagina() {
  const sessao = await getSessao();
  if (!sessao) {
    limparPerfilCache();
    // link do e-mail vencido: leva o motivo para o login explicar
    window.location.replace('login.html' + retornoAuthParaLogin());
    return null;
  }
  // Troca de tela rápida: com o perfil desta aba em memória, a página já monta e
  // busca os dados dela enquanto o perfil é conferido no banco em segundo plano.
  // O cache só decide a NAVEGAÇÃO; quem libera dado é o RLS/servidor, sempre.
  const guardado = lerPerfilCache(sessao.user.id);
  if (guardado) {
    if (!aplicarPerfil(guardado)) return null;
    getPerfil().then((atual) => {
      salvarPerfilCache(atual);
      if (!cadastroConcluido(atual) || ehAdmin(atual) !== ehAdmin(guardado)) { window.location.reload(); return; }
      if (atual.nome !== guardado.nome || atual.email !== guardado.email) montarMenu(atual);
    }).catch((e) => console.warn('Não foi possível conferir o perfil:', e.message));
    avisarAcesso(guardado);
    return guardado;
  }
  let perfil;
  try {
    perfil = await getPerfil();
  } catch (e) {
    mostrarFalhaDeAcesso(e.message);
    return null;
  }
  salvarPerfilCache(perfil);
  if (!aplicarPerfil(perfil)) return null;
  avisarAcesso(perfil);
  return perfil;
}

// Cliente abriu a plataforma: manda um sinal para a CMK ser avisada por e-mail (sql/39, lib/acessos.js).
// No máximo um sinal a cada 10 min por aba; o servidor junta os sinais de uma mesma visita
// (até 30 min sem sinal) e só o acesso NOVO gera e-mail. Silencioso: falha não aparece para o cliente.
const CHAVE_SINAL_ACESSO = 'cmk_sinal_acesso_v1';
const INTERVALO_SINAL_MS = 10 * 60 * 1000;
function avisarAcesso(perfil) {
  if (!perfil || ehAdmin(perfil) || avisarAcesso.enviando) return;
  try {
    const ultimo = JSON.parse(sessionStorage.getItem(CHAVE_SINAL_ACESSO) || 'null');
    if (ultimo && ultimo.id === perfil.id && Date.now() - ultimo.em < INTERVALO_SINAL_MS) return;
  } catch (_) { /* sem sessionStorage: segue (o servidor evita e-mails repetidos) */ }
  avisarAcesso.enviando = true;
  getSessao().then((sessao) => {
    if (!sessao) return null;
    return fetch('/api/notificacoes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessao.access_token },
      body: JSON.stringify({ acao: 'registrar_acesso', pagina: paginaAtual() })
    });
  }).then((r) => {
    // só marca depois que o servidor confirmou: se a página mudar antes, a próxima manda de novo
    if (r && r.ok) {
      try { sessionStorage.setItem(CHAVE_SINAL_ACESSO, JSON.stringify({ id: perfil.id, em: Date.now() })); } catch (_) {}
    }
  }).catch(() => {}).finally(() => { avisarAcesso.enviando = false; });
}

// Regras de acesso por papel + menu. false = a página vai redirecionar.
function aplicarPerfil(perfil) {
  if (!cadastroConcluido(perfil)) {
    window.location.replace(PAGINA_CADASTRO);
    return false;
  }
  const pagina = paginaAtual();
  if (ehAdmin(perfil) && PAGINAS_SO_CLIENTE.includes(pagina)) {
    limparPendente(); // solução trazida do site não vale para o admin
    window.location.replace(INICIO_ADMIN);
    return false;
  }
  if (!ehAdmin(perfil) && PAGINAS_SO_ADMIN.includes(pagina)) {
    window.location.replace('inicio.html');
    return false;
  }
  montarMenu(perfil);
  return true;
}

// Perfil desta aba (sessionStorage: some ao fechar a aba e ao sair)
const CHAVE_PERFIL = 'cmk_perfil_v1';
function lerPerfilCache(usuarioId) {
  try {
    const p = JSON.parse(sessionStorage.getItem(CHAVE_PERFIL));
    return p && p.id === usuarioId ? p : null;
  } catch (_) { return null; }
}
function salvarPerfilCache(perfil) {
  // só perfil liberado vai para o cache (cadastro incompleto sempre confere no banco)
  try { if (cadastroConcluido(perfil)) sessionStorage.setItem(CHAVE_PERFIL, JSON.stringify(perfil)); else limparPerfilCache(); } catch (_) {}
}
function limparPerfilCache() {
  try { sessionStorage.removeItem(CHAVE_PERFIL); } catch (_) {}
}

// Sem perfil não há página: troca o conteúdo por um aviso com "tentar de novo" e "sair".
function mostrarFalhaDeAcesso(texto) {
  const main = document.querySelector('main');
  if (!main) return;
  main.innerHTML = `<p id="erro" role="alert">${esc(texto)}</p>
    <p><button type="button" id="btn-recarregar">Tentar de novo</button> <button type="button" id="btn-sair-falha">Sair</button></p>`;
  document.getElementById('btn-recarregar').addEventListener('click', () => window.location.reload());
  document.getElementById('btn-sair-falha').addEventListener('click', () => sair());
}

// Tudo o que esta pessoa deixou neste navegador: solução pendente, site personalizado, conversa com o
// Assistente IA e rascunhos de mensagens. Quem entrar depois não vê nem envia nada disso.
function limparDadosLocais() {
  limparPerfilCache();
  limparPendente();
  for (const guarda of ['localStorage', 'sessionStorage']) {
    try {
      Object.keys(window[guarda])
        .filter((k) => /^(cmk_assistente_|cmk_rascunho_|cmk_sinal_acesso_|cmk_fluxo_auth_)/.test(k))
        .forEach((k) => window[guarda].removeItem(k));
    } catch (_) {}
  }
  return persDb('readwrite', (s) => s.clear()).catch(() => {});
}
// Com o servidor de login fora do ar, o supabase-js devolve erro e MANTÉM a sessão no navegador.
// Aqui ela sai de qualquer jeito; ?saida=local avisa que outros aparelhos podem continuar conectados.
async function sair(escopo) {
  const global = escopo === 'global';
  await Promise.race([limparDadosLocais(), new Promise((ok) => setTimeout(ok, 1500))]);
  let falhou = false;
  try { const { error } = await db.auth.signOut(global ? { scope: 'global' } : undefined); falhou = Boolean(error); } catch (_) { falhou = true; }
  try {
    const chaves = Object.keys(localStorage).filter((k) => /^sb-.+-auth-token/.test(k));
    if (chaves.length) { await db.auth.stopAutoRefresh().catch(() => {}); chaves.forEach((k) => localStorage.removeItem(k)); }
  } catch (_) {}
  window.location.href = 'login.html' + (falhou ? '?saida=local' : '');
}

// ---------------------------------------------------------------------
// Chamada às funções do servidor (/api/...) com o token do cliente
// ---------------------------------------------------------------------
// metodo 'GET': sem corpo (parâmetros vão na URL do caminho)
async function api(caminho, corpo, metodo = 'POST') {
  const sessao = await getSessao();
  if (!sessao) throw Object.assign(new Error('Sua sessão expirou. Entre novamente.'), { status: 401 });
  let resp;
  try {
    resp = await fetch('/api/' + caminho, metodo === 'GET'
      ? { method: 'GET', headers: { Authorization: 'Bearer ' + sessao.access_token } }
      : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessao.access_token },
        body: JSON.stringify(corpo || {})
      });
  } catch (_) {
    throw Object.assign(new Error('Sem conexão. Verifique sua internet e tente novamente.'), { status: 0 });
  }
  const dados = await resp.json().catch(() => ({}));
  if (resp.status === 403 && dados.codigo === 'cadastro_incompleto') {
    window.location.replace(PAGINA_CADASTRO);
  }
  if (dados.codigo === 'documento_pendente') {
    window.location.href = 'perfil.html?falta=documento';
  }
  if (!resp.ok || dados.ok === false) {
    throw Object.assign(new Error(dados.erro || 'Não foi possível concluir agora.'), { status: resp.status, codigo: dados.codigo, dados });
  }
  return dados;
}

// ---------------------------------------------------------------------
// Bloco "cupom + valores" da etapa de pagamento. Usado no modal (irParaCheckout) e na
// página de pagamento da CMK (pagar.html). O cupom é validado e o desconto calculado no
// servidor (/api/checkout, lib/cupons.js); aqui só se mostra o que o servidor devolveu.
//   raiz: elemento que recebe o HTML · resumo: resposta do 'resumo' · aoMudar(resumo): cupom mudou o valor
// Devolve { resumo(), atualizar(novo), mensagem(texto, tipo), foco() }.
// ---------------------------------------------------------------------
function blocoCupom(raiz, resumoInicial, { aoMudar = () => {}, prefixo = 'etapa-pag' } = {}) {
  let resumo = resumoInicial;
  const alvo = { pagamento_id: resumo.pagamento_id };
  const regra = resumo.regra_cupom || null; // ex.: 10% abaixo de R$ 1.000 e 20% a partir de R$ 1.000 (servidor)
  const pct = (n) => Number(n).toLocaleString('pt-BR') + '%';
  const temFaixa = Boolean(regra && regra.valor_faixa != null && regra.percentual_faixa != null);
  raiz.innerHTML = `
    <form class="etapa-pag-cupom" data-form-cupom novalidate>
      <label for="${prefixo}-codigo">Cupom de desconto</label>
      <div class="etapa-pag-cupom-linha">
        <input type="text" id="${prefixo}-codigo" name="codigo" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Digite o código">
        <button type="submit" data-aplicar>Aplicar cupom</button>
      </div>
    </form>
    <p class="etapa-pag-regra" data-regra hidden></p>
    <div class="etapa-pag-aplicado" data-cupom-aplicado hidden>
      <span>${icone('ok')}<span><strong data-cupom-titulo></strong><small data-cupom-detalhe></small></span></span>
      <button type="button" data-remover data-cancelar>${icone('remover')} Remover cupom</button>
    </div>
    <p class="etapa-pag-msg" data-msg role="status" aria-live="polite"></p>
    <dl class="etapa-pag-valores">
      <div><dt>Valor original</dt><dd data-original></dd></div>
      <div data-linha-desconto hidden><dt data-rotulo-desconto>Desconto</dt><dd data-desconto></dd></div>
      <div data-total><dt>Total a pagar</dt><dd data-final></dd></div>
    </dl>`;
  const $ = (s) => raiz.querySelector(s);
  const campo = $(`#${prefixo}-codigo`);

  function mensagem(texto, tipo) {
    const el = $('[data-msg]');
    el.textContent = texto || '';
    if (tipo) el.dataset.tipo = tipo; else delete el.dataset.tipo;
  }
  // Explica a regra e diz qual porcentagem vale para o valor deste serviço
  function textoRegra() {
    if (!regra || !resumo.aceita_cupom) return '';
    if (!temFaixa) return `Cupom de parceria: ${pct(regra.percentual)} de desconto sobre o valor do serviço.`;
    const acima = Number(resumo.valor_original) >= Number(regra.valor_faixa);
    return `Cupons de parceria: ${pct(regra.percentual)} de desconto em serviços abaixo de ${brl(regra.valor_faixa)} e `
      + `${pct(regra.percentual_faixa)} em serviços a partir de ${brl(regra.valor_faixa)}. `
      + `Este serviço (${brl(resumo.valor_original)}) recebe ${pct(acima ? regra.percentual_faixa : regra.percentual)}.`;
  }
  function porQue(c) {
    if (!temFaixa) return '';
    const acima = Number(resumo.valor_original) >= Number(regra.valor_faixa);
    if (acima && Number(c.percentual) === Number(regra.percentual_faixa)) return ` (serviço a partir de ${brl(regra.valor_faixa)})`;
    if (!acima && Number(c.percentual) === Number(regra.percentual)) return ` (serviço abaixo de ${brl(regra.valor_faixa)})`;
    return '';
  }
  function render() {
    const c = resumo.cupom;
    const regraTxt = textoRegra();
    $('[data-regra]').textContent = regraTxt;
    $('[data-regra]').hidden = !regraTxt;
    $('[data-original]').textContent = brl(resumo.valor_original);
    $('[data-final]').textContent = brl(resumo.valor_final);
    $('[data-linha-desconto]').hidden = !c;
    $('[data-form-cupom]').hidden = Boolean(c) || !resumo.aceita_cupom;
    $('[data-cupom-aplicado]').hidden = !c;
    if (c) {
      $('[data-rotulo-desconto]').textContent = `Desconto do cupom ${c.codigo} (${pct(c.percentual)})`;
      $('[data-desconto]').textContent = '− ' + brl(resumo.desconto);
      $('[data-cupom-titulo]').textContent = 'Cupom ' + c.codigo + ' aplicado';
      $('[data-cupom-detalhe]').textContent = `${pct(c.percentual)} de desconto${porQue(c)}: − ${brl(resumo.desconto)}`;
    }
  }
  function atualizar(novo) {
    const mudou = Number(novo.valor_final) !== Number(resumo.valor_final);
    resumo = { ...resumo, ...novo };
    render();
    if (mudou) aoMudar(resumo);
  }

  $('[data-form-cupom]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const codigo = campo.value.trim();
    if (!codigo) { mensagem('Digite o código do cupom.', 'erro'); campo.focus(); return; }
    const btn = $('[data-aplicar]');
    ocupado(btn, true, 'Aplicando...');
    try {
      const r = await api('checkout', { ...alvo, acao: 'aplicar_cupom', codigo });
      campo.value = '';
      atualizar(r);
      mensagem(r.aviso || 'Cupom aplicado com sucesso!', 'ok');
      $('[data-remover]').focus();
    } catch (err) {
      mensagem(err.message, 'erro');
      campo.focus();
    }
    ocupado(btn, false);
  });

  $('[data-remover]').addEventListener('click', async () => {
    const btn = $('[data-remover]');
    ocupado(btn, true, 'Removendo...');
    try {
      const r = await api('checkout', { ...alvo, acao: 'remover_cupom' });
      atualizar(r);
      mensagem(r.aviso || 'Cupom removido.', 'ok');
      campo.focus();
    } catch (err) {
      mensagem(err.message, 'erro');
    }
    ocupado(btn, false);
  });

  render();
  // aviso_tipo 'ok': o cupom do site foi aplicado sozinho (sql/40)
  if (resumo.aviso) mensagem(resumo.aviso, resumo.aviso_tipo === 'ok' ? 'ok' : 'erro');
  return {
    resumo: () => resumo,
    atualizar,
    mensagem,
    campoAtivo: () => !(resumo.cupom || !resumo.aceita_cupom),
    focarCampo: () => campo.focus()
  };
}

// Etapa de pagamento de uma solicitação ou cobrança.
// Com o pagamento na plataforma ligado (MP_PUBLIC_KEY), leva para a página de pagamento da CMK
// (pagar.html: resumo, cupom e Pix/cartão/boleto sem sair da plataforma).
// Sem ele, abre o modal com o resumo e o cupom e, ao confirmar, vai para o site do Mercado Pago.
// Devolve true se seguiu para o pagamento e false se o cliente fechou a etapa.
// Erros ao preparar a cobrança (ex.: 409 não liberada) são lançados para a tela que chamou.
async function irParaCheckout(corpo) {
  const resumoInicial = await api('checkout', { ...corpo, acao: 'resumo' });
  if (resumoInicial.pagar_na_plataforma && CFG.mpPublicKey) {
    window.location.href = 'pagar.html?pagamento=' + encodeURIComponent(resumoInicial.pagamento_id);
    return true;
  }
  const alvo = { pagamento_id: resumoInicial.pagamento_id };
  return new Promise((resolver, rejeitar) => {
    const voltaFoco = document.activeElement;
    const dlg = document.createElement('dialog');
    dlg.className = 'confirmacao etapa-pagamento';
    dlg.setAttribute('aria-labelledby', 'etapa-pag-titulo');
    dlg.innerHTML = `
      <header><h2 id="etapa-pag-titulo">Pagamento</h2>
        <button type="button" data-fechar aria-label="Fechar">${icone('fechar')}</button></header>
      <div class="gaveta-corpo">
        <p class="etapa-pag-descricao">${esc(resumoInicial.descricao || '')}</p>
        <div class="etapa-pag-bloco" data-bloco-cupom></div>
        <p class="nota">Você escolhe Pix, cartão ou boleto na próxima tela, no Mercado Pago.</p>
      </div>
      <footer class="gaveta-rodape">
        <button type="button" data-voltar>Voltar</button>
        <button type="button" data-primario data-confirmar>${icone('pagamentos')} Ir para o pagamento</button>
      </footer>`;
    document.body.appendChild(dlg);

    const $ = (s) => dlg.querySelector(s);
    const bloco = blocoCupom($('[data-bloco-cupom]'), resumoInicial);
    let foiPago = false;
    let erroFinal = null;
    function fechar() { dlg.close(); }

    $('[data-confirmar]').addEventListener('click', async () => {
      const btn = $('[data-confirmar]');
      ocupado(btn, true, 'Abrindo o Mercado Pago...');
      try {
        const dados = await api('checkout', alvo);
        if (!urlMercadoPagoValida(dados.url)) throw new Error('Não foi possível iniciar o pagamento.');
        foiPago = true;
        window.location.href = dados.url;
        fechar();
      } catch (err) {
        ocupado(btn, false);
        if (err.dados && err.dados.codigo === 'cupom_alterado') {
          // o admin desativou/mudou o cupom: mostra o valor novo e o cliente confirma de novo
          bloco.atualizar(err.dados);
          bloco.mensagem(err.message, 'erro');
          return;
        }
        erroFinal = err;
        fechar();
      }
    });
    $('[data-voltar]').addEventListener('click', fechar);
    $('[data-fechar]').addEventListener('click', fechar);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) fechar(); });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (erroFinal) return rejeitar(erroFinal);
      if (!foiPago && voltaFoco && typeof voltaFoco.focus === 'function') voltaFoco.focus();
      resolver(foiPago);
    });

    dlg.showModal();
    if (bloco.campoAtivo()) bloco.focarCampo(); else $('[data-confirmar]').focus();
  });
}

// ---------------------------------------------------------------------
// Menu (cada página protegida tem <nav id="menu"></nav>)
// Cliente: telas de compra e acompanhamento. Admin: painel de gestão.
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// Shell da plataforma: menu lateral flutuante (desktop/tablet), barra
// superior (busca, sino, usuário), menu inferior com botão central e folha
// "Mais" (celular). Tudo montado aqui; as páginas só têm <nav id="menu"> e <main>.
// Pode ser chamado de novo (ex.: perfil salvo): substitui o que já existe.
// ---------------------------------------------------------------------
function itensMenu(perfil) {
  const admin = ehAdmin(perfil);
  const ajuda = linkWhatsApp(`Olá! Sou ${perfil?.nome || 'cliente'} (${perfil?.email || ''}) e preciso de ajuda na plataforma COGIT.`);
  return admin ? {
    rotulo: 'Painel de gestão',
    grupos: [{ titulo: 'Gestão', itens: [
      { href: INICIO_ADMIN, texto: 'Início', curto: 'Início', icone: 'painel' },
      { href: 'admin.html', texto: 'Solicitações', curto: 'Solicitações', icone: 'solicitacoes', contador: 'menu-cont-validacao' },
      { href: 'admin-pagamentos.html', texto: 'Pagamentos', curto: 'Pagamentos', icone: 'pagamentos', contador: 'menu-cont-pagamentos' },
      { href: 'admin-projetos.html', texto: 'Projetos', curto: 'Projetos', icone: 'projetos' },
      { href: 'admin-clientes.html', texto: 'Clientes', curto: 'Clientes', icone: 'clientes' },
      { href: 'mensagens.html', texto: 'Mensagens', curto: 'Mensagens', icone: 'mensagens', contador: 'menu-cont-mensagens' }
    ] }, { titulo: 'Equipe', itens: [
      { href: 'admin-quadros.html', texto: 'Quadros', curto: 'Quadros', icone: 'quadros' },
      { href: 'jornada.html', texto: 'Jornada MVP', curto: 'Jornada', icone: 'criar' }
    ] }],
    fab: { href: 'admin.html?filtro=em_validacao', texto: 'Solicitações aguardando análise', curto: 'Analisar', complemento: ' solicitações aguardando análise', icone: 'aprovar' },
    inferior: [INICIO_ADMIN, 'admin.html', 'fab', 'mensagens.html'],
    ajuda
  } : {
    rotulo: 'Plataforma do cliente',
    grupos: [
      { titulo: 'Principal', itens: [
        { href: 'inicio.html', texto: 'Início', curto: 'Início', icone: 'inicio' },
        { href: 'continuar.html', texto: 'Minhas solicitações', curto: 'Solicitações', icone: 'solicitacoes' },
        { href: 'pagamentos.html', texto: 'Pagamentos', curto: 'Pagamentos', icone: 'pagamentos' },
        { href: 'projetos.html', texto: 'Meus projetos', curto: 'Projetos', icone: 'projetos' },
        { href: 'mensagens.html', texto: 'Mensagens', curto: 'Mensagens', icone: 'mensagens', contador: 'menu-cont-mensagens' }
      ] },
      { titulo: 'Crescer', itens: [
        { href: 'funcionalidades.html', texto: 'Adquirir nova funcionalidade', curto: 'Funcionalidades', icone: 'adquirir' },
        { href: 'jornada.html', texto: 'Jornada MVP', curto: 'Jornada', icone: 'criar' }
      ] }
    ],
    fab: { href: urlSite('monte-sua-solucao.html'), texto: 'Montar nova solução', curto: 'Nova', complemento: ' solução (abre o site)', icone: 'adicionar', externo: true },
    inferior: ['inicio.html', 'continuar.html', 'fab', 'mensagens.html'],
    ajuda
  };
}

function iniciais(nome) {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  return ((partes[0] || '?')[0] + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
}

function montarMenu(perfil) {
  const nav = document.getElementById('menu');
  const main = document.querySelector('body.app > main');
  if (!nav || !main) return;
  const admin = ehAdmin(perfil);
  const m = itensMenu(perfil);
  const tablet = window.matchMedia('(max-width: 1023.98px)').matches;
  const todos = m.grupos.flatMap((g) => g.itens);
  let atual = paginaAtual();
  if (atual === 'projeto.html') atual = admin ? 'admin-projetos.html' : 'projetos.html';
  if (atual === 'admin-solicitacao.html') atual = 'admin.html';
  if (atual === 'pagar.html') atual = 'pagamentos.html';
  const corrente = (href) => (href === atual ? ' aria-current="page"' : '');
  const link = (i) => `<a href="${esc(i.href)}"${corrente(i.href)} title="${esc(i.texto)}">${icone(i.icone)}<span data-rotulo>${esc(i.texto)}</span>${i.contador ? `<span class="menu-contador" id="${i.contador}" hidden></span>` : ''}</a>`;
  const externo = (i) => (i.externo ? ' target="_blank" rel="noopener"' : '');

  // ---- menu lateral ----
  nav.innerHTML = `
    <strong>CMKCOGIT</strong> · <span>${m.rotulo}</span>
    ${m.grupos.map((g, n) => `<p class="menu-grupo" id="menu-grupo-${n}" data-rotulo>${esc(g.titulo)}</p>
      <ul aria-labelledby="menu-grupo-${n}">${g.itens.map((i) => `<li>${link(i)}</li>`).join('')}</ul>`).join('')}
    <div class="menu-destaque" data-rotulo-bloco>
      <p><strong>${admin ? 'Validação' : 'Nova ideia?'}</strong>
        ${admin ? '<span id="menu-destaque-texto">Solicitações esperando revisão.</span>' : 'Monte outra solução no site e acompanhe tudo por aqui.'}</p>
      <a href="${esc(m.fab.href)}"${externo(m.fab)}>${icone(m.fab.icone)}<span>${admin ? 'Revisar agora' : 'Montar nova solução'}</span></a>
    </div>
    <ul class="menu-util" aria-label="Conta e ajuda">
      <li>${link({ href: 'perfil.html', texto: 'Meu perfil', icone: 'perfil' })}</li>
      <li><a href="${esc(m.ajuda)}" target="_blank" rel="noopener" title="Ajuda pelo WhatsApp">${icone('ajuda')}<span data-rotulo>Ajuda</span></a></li>
      <li><button type="button" id="btn-sair" title="Sair">${icone('sair')}<span data-rotulo>Sair</span></button></li>
    </ul>
    <button type="button" id="btn-recolher" aria-pressed="${tablet ? 'false' : menuRecolhido()}" title="${tablet ? 'Expandir menu' : 'Recolher menu'}">${icone('recolher')}<span data-rotulo>${tablet ? 'Expandir menu' : 'Recolher menu'}</span></button>`;

  // ---- barra superior ----
  // a barra já existe vazia no HTML (espaço reservado, sem salto de layout)
  let topo = document.getElementById('barra-topo');
  if (!topo) { topo = document.createElement('header'); topo.id = 'barra-topo'; main.before(topo); }
  topo.innerHTML = `
    <a class="topo-marca" href="${paginaInicial(perfil)}" aria-label="CMKCOGIT, ir para o início"></a>
    <button type="button" id="btn-busca" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
      ${icone('buscar')}<span>Buscar</span><kbd>Ctrl K</kbd></button>
    ${sinoHtml()}
    <div id="usuario">
      <button type="button" id="btn-usuario" aria-expanded="false" aria-controls="menu-usuario">
        <span class="avatar" aria-hidden="true">${esc(iniciais(perfil?.nome || perfil?.email))}</span>
        <span class="usuario-nome">${esc(perfil?.nome || 'Meu perfil')}<small>${admin ? 'Administrador' : 'Cliente'}</small></span>
        ${icone('abrir-menu')}
      </button>
      <div id="menu-usuario" hidden>
        <p><strong>${esc(perfil?.nome || '')}</strong><small>${esc(perfil?.email || '')}</small></p>
        <a href="perfil.html">${icone('perfil')} Meu perfil</a>
        <a href="${esc(m.ajuda)}" target="_blank" rel="noopener">${icone('ajuda')} Ajuda</a>
        <button type="button" data-sair>${icone('sair')} Sair</button>
      </div>
    </div>`;

  // ---- menu inferior (celular) + folha "Mais" ----
  document.getElementById('menu-inferior')?.remove();
  document.getElementById('folha-mais')?.remove();
  const porHref = Object.fromEntries(todos.map((i) => [i.href, i]));
  const inferior = document.createElement('nav');
  inferior.id = 'menu-inferior';
  inferior.setAttribute('aria-label', 'Navegação rápida');
  inferior.innerHTML = `<span class="inferior-indicador" aria-hidden="true"></span><ul>
    ${m.inferior.map((h) => (h === 'fab'
      ? `<li class="inferior-fab"><a href="${esc(m.fab.href)}"${externo(m.fab)} title="${esc(m.fab.texto)}">${icone(m.fab.icone)}<span>${esc(m.fab.curto)}<span class="so-leitor-tela">${esc(m.fab.complemento)}</span></span></a></li>`
      : `<li><a href="${esc(h)}"${corrente(h)}>${icone(porHref[h].icone)}<span>${esc(porHref[h].curto)}</span>${porHref[h].contador ? `<span class="inferior-contador" data-contador="${porHref[h].contador}" hidden></span>` : ''}</a></li>`)).join('')}
    <li><button type="button" id="btn-mais" aria-haspopup="dialog" aria-controls="folha-mais"${m.inferior.includes(atual) ? '' : ' aria-current="page"'}>${icone('mais')}<span>Mais</span></button></li>
  </ul>`;
  document.body.appendChild(inferior);

  const folha = document.createElement('dialog');
  folha.id = 'folha-mais';
  folha.setAttribute('aria-labelledby', 'folha-mais-titulo');
  folha.innerHTML = `
    <div class="folha-alca" aria-hidden="true"><span></span></div>
    <header><h2 id="folha-mais-titulo">Menu</h2>
      <button type="button" data-fechar aria-label="Fechar menu">${icone('fechar')}</button></header>
    <p class="folha-usuario"><span class="avatar" aria-hidden="true">${esc(iniciais(perfil?.nome || perfil?.email))}</span>
      <span><strong>${esc(perfil?.nome || '')}</strong><small>${esc(perfil?.email || '')}</small></span></p>
    <ul>
      ${todos.filter((i) => !m.inferior.includes(i.href)).map((i) => `<li>${link(i)}</li>`).join('')}
      <li>${link({ href: 'perfil.html', texto: 'Meu perfil', icone: 'perfil' })}</li>
      <li><a href="${esc(m.ajuda)}" target="_blank" rel="noopener">${icone('ajuda')}<span>Ajuda pelo WhatsApp</span></a></li>
      <li><button type="button" data-sair>${icone('sair')}<span>Sair</span></button></li>
    </ul>`;
  document.body.appendChild(folha);

  ligarShell(perfil, todos, m);
  if (!admin) confirmarMonteSuaSolucao();
  // secundários (sino, tempo real, contador do admin) depois dos dados da página
  depoisDoPrincipal(() => {
    if (perfil) iniciarSino(perfil);
    if (admin) { contarEmValidacao(); contarProblemasPagamento(); }
    contarMensagensNaoLidas();
    if (admin && window.AssistenteIA) window.AssistenteIA.montar(perfil); // js/assistente.js (só nas telas do admin)
  });
}

function depoisDoPrincipal(fn) {
  if ('requestIdleCallback' in window) requestIdleCallback(fn, { timeout: 1500 });
  else setTimeout(fn, 600);
}

// Admin: quantas solicitações esperam validação (menu e cartão de destaque)
async function contarEmValidacao() {
  const { count, error } = await db.from('solicitacoes').select('id', { count: 'exact', head: true }).eq('status', 'em_validacao');
  if (error || typeof count !== 'number') return;
  const cont = document.getElementById('menu-cont-validacao');
  if (cont) { cont.hidden = !count; cont.textContent = count > 99 ? '99+' : String(count); cont.setAttribute('aria-label', count + ' aguardando análise'); }
  const texto = document.getElementById('menu-destaque-texto');
  if (texto) texto.textContent = count ? `${count} ${count === 1 ? 'solicitação espera' : 'solicitações esperam'} revisão.` : 'Nenhuma solicitação esperando revisão.';
}

// Pagamentos que precisam de revisão da equipe (sql/33 + sql/34). Sem o sql/34 fica escondido.
async function problemasPagamentoAbertos() {
  const { data, error } = await db.from('pagamento_eventos').select('id, mp_payment_id, resultado, revisado_em')
    .in('resultado', PROBLEMAS_PAGAMENTO).is('revisado_em', null).order('created_at', { ascending: false }).limit(200);
  if (error) return null;
  const vistos = new Set();
  return (data || []).filter((e) => { const k = (e.mp_payment_id || e.id) + ':' + e.resultado; if (vistos.has(k)) return false; vistos.add(k); return true; });
}
// Pedidos de reembolso esperando decisão da CMK (sql/42). Sem a tabela: 0.
async function reembolsosParaDecidir() {
  const { data, error } = await db.from('reembolsos').select('id').in('status', ['solicitado', 'em_analise']).limit(200);
  return error ? 0 : (data || []).length;
}
async function contarProblemasPagamento() {
  const [lista, reembolsos] = await Promise.all([problemasPagamentoAbertos(), reembolsosParaDecidir()]);
  const n = (lista ? lista.length : 0) + reembolsos;
  const cont = document.getElementById('menu-cont-pagamentos');
  if (cont) { cont.hidden = !n; cont.textContent = n > 99 ? '99+' : String(n); cont.setAttribute('aria-label', n + ' pagamento(s) ou reembolso(s) para revisar'); }
}

// Mensagens não lidas (menu lateral, menu inferior e folha "Mais"). A tela de mensagens
// também chama ao ler uma conversa. Sem o sql/25 a função não existe: fica escondido.
async function contarMensagensNaoLidas() {
  const { data, error } = await db.rpc('mensagens_nao_lidas');
  const n = error ? 0 : Number(data) || 0;
  document.querySelectorAll('#menu-cont-mensagens, [data-contador="menu-cont-mensagens"]').forEach((el) => {
    el.hidden = !n;
    el.textContent = n > 99 ? '99+' : String(n);
    el.setAttribute('aria-label', n + (n === 1 ? ' mensagem não lida' : ' mensagens não lidas'));
  });
  return n;
}

let SHELL_GLOBAL = false;
function ligarShell(perfil, todos, m) {
  document.getElementById('btn-sair').addEventListener('click', () => sair());
  document.querySelectorAll('[data-sair]').forEach((b) => b.addEventListener('click', () => sair()));
  document.getElementById('btn-recolher').addEventListener('click', (e) => {
    if (window.matchMedia('(max-width: 1023.98px)').matches) { // tablet: expande por cima do conteúdo
      const aberto = document.documentElement.classList.toggle('menu-aberto');
      e.currentTarget.setAttribute('aria-pressed', String(aberto));
      e.currentTarget.title = aberto ? 'Recolher menu' : 'Expandir menu';
      e.currentTarget.querySelector('[data-rotulo]').textContent = e.currentTarget.title;
      return;
    }
    const recolher = !menuRecolhido();
    document.documentElement.classList.toggle('menu-recolhido', recolher);
    e.currentTarget.setAttribute('aria-pressed', String(recolher));
    try { localStorage.setItem(CHAVE_MENU, recolher ? '1' : '0'); } catch (_) {}
  });

  // menu do usuário
  const btnUsuario = document.getElementById('btn-usuario');
  const menuUsuario = document.getElementById('menu-usuario');
  const abrirUsuario = (abrir) => { menuUsuario.hidden = !abrir; btnUsuario.setAttribute('aria-expanded', String(abrir)); };
  btnUsuario.addEventListener('click', () => {
    abrirUsuario(menuUsuario.hidden);
    if (!menuUsuario.hidden) menuUsuario.querySelector('a').focus();
  });
  menuUsuario.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { abrirUsuario(false); btnUsuario.focus(); }
  });

  // folha "Mais"
  const folha = document.getElementById('folha-mais');
  document.getElementById('btn-mais').addEventListener('click', () => abrirFolha(folha));
  folha.querySelector('[data-fechar]').addEventListener('click', () => fecharFolha(folha));
  folha.addEventListener('click', (e) => { if (e.target === folha) fecharFolha(folha); });
  folha.addEventListener('cancel', (e) => { e.preventDefault(); fecharFolha(folha); });
  arrastarParaFechar(folha);

  // indicador deslizante do menu inferior: nasce onde estava na tela anterior e desliza até a atual
  iniciarIndicador();

  // busca global
  const destinos = [
    ...todos.map((i) => ({ texto: i.texto, href: i.href, icone: i.icone, tipo: 'Ir para' })),
    { texto: 'Meu perfil', href: 'perfil.html', icone: 'perfil', tipo: 'Ir para' },
    { texto: m.fab.texto, href: m.fab.href, icone: m.fab.icone, tipo: 'Ação', externo: m.fab.externo },
    { texto: 'Ajuda pelo WhatsApp', href: m.ajuda, icone: 'whatsapp', tipo: 'Ação', externo: true }
  ];
  const buscaEm = ehAdmin(perfil)
    ? [{ rotulo: 'Solicitações', href: 'admin.html', icone: 'solicitacoes' }, { rotulo: 'Pagamentos', href: 'admin-pagamentos.html', icone: 'pagamentos' },
      { rotulo: 'Projetos', href: 'admin-projetos.html', icone: 'projetos' }, { rotulo: 'Clientes', href: 'admin-clientes.html', icone: 'clientes' }, { rotulo: 'Quadros', href: 'admin-quadros.html', icone: 'quadros' }]
    : [{ rotulo: 'Minhas solicitações', href: 'continuar.html', icone: 'solicitacoes' }];
  document.getElementById('btn-busca').addEventListener('click', () => abrirBusca(destinos, buscaEm));

  if (SHELL_GLOBAL) return;
  SHELL_GLOBAL = true;
  document.addEventListener('click', (e) => {
    if (document.documentElement.classList.contains('menu-aberto') && !e.target.closest('#menu')) {
      document.documentElement.classList.remove('menu-aberto');
      document.getElementById('btn-recolher')?.setAttribute('aria-pressed', 'false');
    }
    const caixa = document.getElementById('usuario');
    const mu = document.getElementById('menu-usuario');
    if (mu && !mu.hidden && caixa && !caixa.contains(e.target)) {
      mu.hidden = true;
      document.getElementById('btn-usuario').setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (e) => {
    const alvo = e.target;
    const digitando = alvo && (alvo.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(alvo.tagName));
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !digitando)) {
      if (document.querySelector('dialog[open]:not(#busca-global)')) return;
      e.preventDefault();
      document.getElementById('btn-busca')?.click();
    }
  });
  window.addEventListener('resize', () => posicionarIndicador(), { passive: true });
  window.addEventListener('pagehide', guardarIndicador);
  // menu inferior: recolhe ao rolar para baixo, volta ao rolar para cima
  let ultimoY = window.scrollY;
  let agendado = false;
  window.addEventListener('scroll', () => {
    if (agendado) return;
    agendado = true;
    requestAnimationFrame(() => {
      const y = window.scrollY;
      const nav = document.getElementById('menu-inferior');
      if (nav) nav.classList.toggle('recolhido', y > ultimoY + 4 && y > 120);
      if (y < ultimoY - 4 && nav) nav.classList.remove('recolhido');
      ultimoY = y;
      agendado = false;
    });
  }, { passive: true });
}

// Indicador do menu inferior (celular). Posição medida em relação à lista; "animar" desliza,
// senão vai direto (sem transição). Ao tocar num item ele já desliza antes da página trocar.
const CHAVE_INDICADOR = 'cmk_indicador_v1';
function posicionarIndicador(alvo = null, { animar = false } = {}) {
  const nav = document.getElementById('menu-inferior');
  if (!nav) return false;
  const ind = nav.querySelector('.inferior-indicador');
  const ativo = alvo || nav.querySelector('li:not(.inferior-fab) > [aria-current=page]');
  if (!ind) return false;
  if (!ativo) { ind.hidden = true; return false; }
  const a = ativo.getBoundingClientRect();
  const u = nav.querySelector('ul').getBoundingClientRect();
  if (!a.width) return false;
  ind.hidden = false;
  ind.classList.toggle('sem-transicao', !animar || MOVIMENTO_REDUZIDO);
  ind.style.width = a.width + 'px';
  ind.style.transform = `translateX(${a.left - u.left}px)`;
  if (!animar) { void ind.offsetWidth; ind.classList.remove('sem-transicao'); }
  return true;
}
function guardarIndicador() {
  const ind = document.querySelector('#menu-inferior .inferior-indicador');
  try {
    if (ind && !ind.hidden && ind.style.transform) sessionStorage.setItem(CHAVE_INDICADOR, JSON.stringify({ t: ind.style.transform, w: ind.style.width }));
    else sessionStorage.removeItem(CHAVE_INDICADOR);
  } catch (_) {}
}
function iniciarIndicador() {
  const nav = document.getElementById('menu-inferior');
  if (!nav || !window.matchMedia('(max-width: 767.98px)').matches) { posicionarIndicador(); return; }
  const ind = nav.querySelector('.inferior-indicador');
  let antes = null;
  try { antes = JSON.parse(sessionStorage.getItem(CHAVE_INDICADOR)); } catch (_) {}
  if (antes && antes.t && !MOVIMENTO_REDUZIDO && nav.querySelector('li:not(.inferior-fab) > [aria-current=page]')) {
    ind.hidden = false;
    ind.classList.add('sem-transicao');
    ind.style.transform = antes.t;
    ind.style.width = antes.w;
    void ind.offsetWidth;
    requestAnimationFrame(() => requestAnimationFrame(() => posicionarIndicador(null, { animar: true })));
  } else {
    posicionarIndicador();
  }
  // as fontes mudam a largura dos itens: reposiciona sem animar
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => posicionarIndicador(null, { animar: true }));
  // toque: o indicador vai para o item na hora (a página troca em seguida)
  nav.addEventListener('click', (e) => {
    const link = e.target.closest('li:not(.inferior-fab) > a[href]');
    if (!link || link.target === '_blank' || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
    if (link.getAttribute('aria-current') === 'page') return;
    nav.querySelectorAll('li > [aria-current=page]').forEach((x) => x.removeAttribute('aria-current'));
    link.setAttribute('aria-current', 'page');
    posicionarIndicador(link, { animar: true });
  });
}

// Folha inferior (<dialog>): abre com showModal (foco preso, ESC) e fecha com animação
function abrirFolha(folha) {
  folha.classList.remove('fechando');
  folha.style.removeProperty('--arraste');
  folha.showModal();
}
function fecharFolha(folha) {
  if (!folha.open || folha.classList.contains('fechando')) return;
  const reduzir = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduzir) { folha.close(); return; }
  folha.classList.add('fechando');
  setTimeout(() => { folha.classList.remove('fechando'); folha.style.removeProperty('--arraste'); folha.close(); }, 220);
}
function arrastarParaFechar(folha) {
  const alca = folha.querySelector('.folha-alca');
  let inicio = null;
  alca.addEventListener('pointerdown', (e) => { inicio = e.clientY; alca.setPointerCapture(e.pointerId); folha.classList.add('arrastando'); });
  alca.addEventListener('pointermove', (e) => {
    if (inicio === null) return;
    folha.style.setProperty('--arraste', Math.max(0, e.clientY - inicio) + 'px');
  });
  const soltar = (e) => {
    if (inicio === null) return;
    const dist = e.clientY - inicio;
    inicio = null;
    folha.classList.remove('arrastando');
    if (dist > 80) fecharFolha(folha); else folha.style.removeProperty('--arraste');
  };
  alca.addEventListener('pointerup', soltar);
  alca.addEventListener('pointercancel', soltar);
}

// Confirmação no padrão da plataforma (<dialog> central; folha no celular).
// Devolve uma Promise: true se confirmou, false se cancelou, fechou no X, no Esc ou clicando fora.
function confirmarModal({ titulo, texto, confirmar = 'Confirmar', cancelar = 'Cancelar', icone: ic = '' }) {
  return new Promise((resolver) => {
    const voltaFoco = document.activeElement;
    const dlg = document.createElement('dialog');
    dlg.className = 'confirmacao';
    dlg.setAttribute('aria-labelledby', 'confirmacao-titulo');
    dlg.setAttribute('aria-describedby', 'confirmacao-texto');
    dlg.innerHTML = `
      <header><h2 id="confirmacao-titulo">${esc(titulo)}</h2>
        <button type="button" data-fechar aria-label="Fechar">${icone('fechar')}</button></header>
      <div class="gaveta-corpo"><p id="confirmacao-texto">${esc(texto)}</p></div>
      <footer class="gaveta-rodape">
        <button type="button" data-voltar>${esc(cancelar)}</button>
        <button type="button" data-primario data-confirmar>${ic ? icone(ic) : ''}${esc(confirmar)}</button>
      </footer>`;
    document.body.appendChild(dlg);
    let resposta = false;
    const fechar = (ok) => { resposta = ok; dlg.close(); };
    dlg.querySelector('[data-confirmar]').addEventListener('click', () => fechar(true));
    dlg.querySelector('[data-voltar]').addEventListener('click', () => fechar(false));
    dlg.querySelector('[data-fechar]').addEventListener('click', () => fechar(false));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) fechar(false); });
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (!resposta && voltaFoco && typeof voltaFoco.focus === 'function') voltaFoco.focus();
      resolver(resposta);
    });
    dlg.showModal();
    dlg.querySelector('[data-confirmar]').focus();
  });
}

// Cliente: todo link para "Monte sua solução" (menu, botão do celular, atalhos das telas)
// pergunta antes de sair para o site, para um clique sem querer não tirar a pessoa da plataforma.
let monteSuaSolucaoLigado = false;
function confirmarMonteSuaSolucao() {
  if (monteSuaSolucaoLigado) return; // o menu pode ser remontado (perfil atualizado): um ouvinte só
  monteSuaSolucaoLigado = true;
  document.addEventListener('click', async (e) => {
    const link = e.target.closest?.('a[href*="monte-sua-solucao"]');
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const ok = await confirmarModal({
      titulo: 'Montar uma nova solução?',
      texto: 'Você vai para a página "Monte sua solução" no site da CMK Cogit para escolher o que sua empresa precisa. Suas solicitações continuam salvas aqui na plataforma.',
      confirmar: 'Montar solução',
      cancelar: 'Ficar aqui',
      icone: 'adicionar'
    });
    if (!ok) return;
    if (link.target === '_blank') window.open(link.href, '_blank', 'noopener');
    else window.location.href = link.href;
  });
}

// Busca global (Ctrl+K ou "/"): páginas, ações e "buscar X em ..."
function abrirBusca(destinos, buscaEm) {
  let dlg = document.getElementById('busca-global');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'busca-global';
    dlg.setAttribute('aria-label', 'Buscar na plataforma');
    dlg.innerHTML = `
      <form method="dialog" role="search">
        ${icone('buscar')}
        <label class="so-leitor-tela" for="busca-global-campo">Buscar páginas, ações, códigos ou clientes</label>
        <input type="search" id="busca-global-campo" autocomplete="off" placeholder="Buscar páginas, códigos, clientes..."
          role="combobox" aria-expanded="true" aria-controls="busca-global-lista" aria-autocomplete="list">
        <kbd>Esc</kbd>
      </form>
      <ul id="busca-global-lista" role="listbox" aria-label="Resultados"></ul>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => document.getElementById('btn-busca')?.focus());
  }
  const campo = dlg.querySelector('input');
  const lista = dlg.querySelector('ul');
  let ativo = 0;
  const normal = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  function resultados() {
    const q = campo.value.trim();
    const nq = normal(q);
    const achados = destinos.filter((d) => !nq || normal(d.texto).includes(nq));
    const extras = q ? buscaEm.map((b) => ({ texto: `Buscar “${q}” em ${b.rotulo}`, href: b.href + '?busca=' + encodeURIComponent(q), icone: b.icone, tipo: 'Busca' })) : [];
    return [...achados, ...extras];
  }
  function render() {
    const itens = resultados();
    ativo = Math.min(ativo, Math.max(0, itens.length - 1));
    lista.innerHTML = itens.length ? itens.map((d, n) => `
      <li role="option" id="busca-op-${n}" aria-selected="${n === ativo}">
        <a href="${esc(d.href)}"${d.externo ? ' target="_blank" rel="noopener"' : ''} tabindex="-1">${icone(d.icone)}<span>${esc(d.texto)}</span><small>${esc(d.tipo)}</small></a></li>`).join('')
      : '<li data-vazio>Nada encontrado. Tente o código (ex.: PLN-2026-0013) ou o nome do cliente.</li>';
    campo.setAttribute('aria-activedescendant', itens.length ? 'busca-op-' + ativo : '');
  }
  campo.oninput = () => { ativo = 0; render(); };
  campo.onkeydown = (e) => {
    const n = lista.querySelectorAll('[role=option]').length;
    if (e.key === 'ArrowDown') { e.preventDefault(); ativo = (ativo + 1) % Math.max(n, 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); ativo = (ativo - 1 + n) % Math.max(n, 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); lista.querySelector(`#busca-op-${ativo} a`)?.click(); dlg.close(); }
    else if (e.key === 'Escape') { e.preventDefault(); dlg.close(); } // o campo de busca consumiria o primeiro Esc
  };
  campo.value = '';
  ativo = 0;
  render();
  dlg.showModal();
  campo.focus();
}

// Menu lateral recolhido (só no desktop; preferência deste navegador)
const CHAVE_MENU = 'cmk_menu_recolhido';
function menuRecolhido() {
  return document.documentElement.classList.contains('menu-recolhido');
}
try { if (localStorage.getItem(CHAVE_MENU) === '1') document.documentElement.classList.add('menu-recolhido'); } catch (_) {}

// Ícone do Bootstrap Icons pelo NOME DO CONCEITO (assets/icons/icones.json).
// Decorativo por padrão; botão só com ícone precisa de aria-label próprio.
function icone(nome, classe = '') {
  return `<svg class="i${classe ? ' ' + classe : ''}" aria-hidden="true" focusable="false"><use href="/assets/icons/bi.svg#${nome}"></use></svg>`;
}

// Contador do sino. Mantido com este nome: o Início do cliente chama depois de
// "Marcar todas como lidas".
function mostrarNaoLidas() {
  return Sino.atualizar();
}

// ---------------------------------------------------------------------
// Sino de notificações (cliente e admin): contador de não lidas, lista e
// "marcar como lida". Dados pela rota /api/notificacoes; atualiza em tempo
// real (Supabase Realtime, sql/13) e, por garantia, a cada 45 s com a aba visível.
// ---------------------------------------------------------------------
const INTERVALO_SINO = 45000;

function sinoHtml() {
  return `<div id="sino">
      <button type="button" id="btn-sino" aria-expanded="false" aria-controls="painel-sino" aria-label="Notificações">
        ${icone('notificacoes', 'i-sino')}<span id="sino-contador" hidden></span>
      </button>
      <section id="painel-sino" aria-labelledby="painel-sino-titulo" hidden>
        <header>
          <h2 id="painel-sino-titulo">Notificações</h2>
          <button type="button" id="sino-marcar-todas" hidden>Marcar todas como lidas</button>
        </header>
        <ul id="sino-lista" aria-live="polite"><li data-esqueleto-linha></li><li data-esqueleto-linha></li><li data-esqueleto-linha></li></ul>
      </section>
    </div>`;
}

const Sino = {
  lista: [],
  naoLidas: 0,
  disponivel: true,
  timer: null,

  async atualizar() {
    if (!this.disponivel || !document.getElementById('btn-sino')) return;
    try {
      const r = await api('notificacoes?limite=20', null, 'GET');
      this.lista = r.notificacoes || [];
      this.naoLidas = Number(r.nao_lidas) || 0;
      contarMensagensNaoLidas();
    } catch (e) {
      if (e.status === 404) this.disponivel = false; // rota ausente: desliga
      console.warn('Notificações indisponíveis:', e.message);
      this.renderizar(e.message);
      return;
    }
    this.renderizar();
  },

  renderizar(falha) {
    const contador = document.getElementById('sino-contador');
    const botao = document.getElementById('btn-sino');
    const ul = document.getElementById('sino-lista');
    if (!contador || !ul) return;
    contador.hidden = !this.naoLidas;
    contador.textContent = this.naoLidas > 99 ? '99+' : String(this.naoLidas);
    botao.setAttribute('aria-label', this.naoLidas
      ? `Notificações: ${this.naoLidas} ${this.naoLidas === 1 ? 'não lida' : 'não lidas'}` : 'Notificações');
    document.getElementById('sino-marcar-todas').hidden = !this.naoLidas;

    if (falha && !this.lista.length) {
      ul.innerHTML = `<li data-vazio>Não foi possível carregar agora. Tente de novo em instantes.</li>`;
      return;
    }
    if (!this.lista.length) {
      ul.innerHTML = '<li data-vazio>Nenhuma notificação por enquanto.</li>';
      return;
    }
    ul.innerHTML = this.lista.map((n) => `
      <li data-notificacao="${esc(n.id)}"${n.lida ? '' : ' data-nova'} data-tipo="${esc(n.tipo)}">
        ${n.link && linkInterno(n.link) ? `<a href="${esc(n.link)}">${esc(n.titulo)}</a>` : `<strong>${esc(n.titulo)}</strong>`}
        ${n.mensagem ? `<p>${esc(n.mensagem)}</p>` : ''}
        <small>${esc(tempoRelativo(n.created_at))}${n.lida ? '' : ' · <span>nova</span>'}</small>
        ${n.lida ? '' : `<button type="button" data-marcar-lida="${esc(n.id)}" aria-label="Marcar “${esc(n.titulo)}” como lida">Marcar como lida</button>`}
      </li>`).join('');
  },

  async marcar(ids) {
    try {
      const r = await api('notificacoes', ids ? { acao: 'marcar_lida', ids } : { acao: 'marcar_todas' });
      this.naoLidas = Number(r.nao_lidas) || 0;
      this.lista.forEach((n) => { if (!ids || ids.includes(n.id)) n.lida = true; });
      this.renderizar();
    } catch (e) {
      console.warn('Não foi possível marcar como lida:', e.message);
    }
  },

  abrir(abrir) {
    const painel = document.getElementById('painel-sino');
    const botao = document.getElementById('btn-sino');
    painel.hidden = !abrir;
    botao.setAttribute('aria-expanded', String(abrir));
    if (abrir) {
      this.atualizar();
      painel.querySelector('h2').setAttribute('tabindex', '-1');
      painel.querySelector('h2').focus({ preventScroll: true });
    }
  }
};

function iniciarSino(perfil) {
  const botao = document.getElementById('btn-sino');
  const painel = document.getElementById('painel-sino');

  botao.addEventListener('click', () => Sino.abrir(painel.hidden));
  document.getElementById('sino-marcar-todas').addEventListener('click', () => Sino.marcar(null));
  painel.addEventListener('click', async (e) => {
    const marcar = e.target.closest('[data-marcar-lida]');
    if (marcar) { marcar.disabled = true; await Sino.marcar([marcar.dataset.marcarLida]); return; }
    const link = e.target.closest('a');
    const item = link && link.closest('li[data-nova]');
    if (item) { // abrir uma nova também marca como lida
      e.preventDefault();
      await Sino.marcar([item.dataset.notificacao]);
      window.location.href = link.getAttribute('href');
    }
  });
  Sino.atualizar();
  if (Sino.ligado) return; // menu remontado (ex.: nome alterado): o resto já está ligado
  Sino.ligado = true;
  document.addEventListener('click', (e) => {
    const p = document.getElementById('painel-sino');
    if (p && !p.hidden && !document.getElementById('sino').contains(e.target)) Sino.abrir(false);
  });
  document.addEventListener('keydown', (e) => {
    const p = document.getElementById('painel-sino');
    if (e.key === 'Escape' && p && !p.hidden) { Sino.abrir(false); document.getElementById('btn-sino').focus(); }
  });

  clearInterval(Sino.timer);
  Sino.timer = setInterval(() => { if (!document.hidden) Sino.atualizar(); }, INTERVALO_SINO);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) Sino.atualizar(); });

  // Tempo real: a notificação nova chega sem esperar o próximo ciclo
  try {
    db.channel('notificacoes-' + perfil.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notificacoes', filter: 'usuario_id=eq.' + perfil.id },
        () => Sino.atualizar())
      .subscribe();
  } catch (e) {
    console.warn('Tempo real indisponível; usando atualização periódica.', e.message);
  }
}

// Aviso flutuante (toast). Dentro de um <dialog> aberto vai para ele (camada de cima).
function toast(texto, tipo = 'ok') {
  const dono = document.querySelector('dialog[open]') || document.body;
  let caixa = dono.querySelector(':scope > [data-toasts]');
  if (!caixa) {
    caixa = document.createElement('div');
    caixa.setAttribute('data-toasts', '');
    dono.appendChild(caixa);
  }
  if (tipo !== 'erro') caixa.querySelectorAll('[data-tipo=erro]').forEach((x) => x.remove()); // deu certo: some o erro antigo
  const el = document.createElement('p');
  el.setAttribute('role', tipo === 'erro' ? 'alert' : 'status');
  el.dataset.tipo = tipo;
  el.textContent = texto;
  caixa.appendChild(el);
  while (caixa.children.length > 2) caixa.firstElementChild.remove(); // só os 2 mais recentes
  setTimeout(() => el.remove(), tipo === 'erro' ? 8000 : 4500);
}

// Carregamento da marca: o C do ícone se desenha em volta do MK (mesmo desenho do guia de movimento)
const SVG_CARREGANDO = '<svg viewBox="0 0 1010 1000" aria-hidden="true" focusable="false"><path class="arco" d="M815.5 781.5A438 438 0 1 1 815.5 218.5"/><g class="mk"><path d="M230 750V250L450 470L670 250V750H590V431.8L450 571.8L310 431.8V750Z"/><path d="M670 469.1L889.1 250H990.9L740.9 500L990.9 750H889.1L690 550.9L670 570.9Z"/></g></svg>';
function carregandoCogit(texto) {
  return `<div class="cogit-carregando" role="status">${SVG_CARREGANDO}<span>${esc(texto || 'Carregando...')}</span></div>`;
}
// Tela inteira (ex.: depois de entrar, enquanto a próxima página abre)
function telaCarregando(texto) {
  let el = document.getElementById('tela-carregando');
  if (!el) {
    el = document.createElement('div');
    el.id = 'tela-carregando';
    document.body.appendChild(el);
  }
  el.innerHTML = carregandoCogit(texto);
  return el;
}

// Botão em andamento: desabilita (evita clique duplo), mostra o indicador e troca o texto
const CONTEUDO_BOTAO = new WeakMap();
function ocupado(botao, sim, textoCarregando) {
  if (!botao) return;
  if (sim) {
    CONTEUDO_BOTAO.set(botao, botao.innerHTML); // guarda ícone + texto
    if (textoCarregando) botao.textContent = textoCarregando;
    botao.disabled = true;
    botao.setAttribute('aria-busy', 'true');
  } else {
    if (CONTEUDO_BOTAO.has(botao)) botao.innerHTML = CONTEUDO_BOTAO.get(botao);
    botao.disabled = false;
    botao.removeAttribute('aria-busy');
  }
}

// Mensagens de status/erro padrão das páginas (<p id="aviso"> e <p id="erro">)
function avisar(texto) {
  const el = document.getElementById('aviso');
  if (el) el.textContent = texto || '';
}
function mostrarErro(texto) {
  const el = document.getElementById('erro');
  if (el) el.textContent = texto || '';
}

// Cupom registrado na cobrança (sql/36): "Cupom AQUIRP (20%): − R$ 298,00 · de R$ 1.490,00"
function linhaCupom(p) {
  if (!p || !p.cupom_codigo) return '';
  return `<small class="linha-cupom">Cupom ${esc(p.cupom_codigo)} (${Number(p.cupom_percentual).toLocaleString('pt-BR')}%): − ${brl(p.desconto_valor)} · de ${brl(p.valor_original)}</small>`;
}
