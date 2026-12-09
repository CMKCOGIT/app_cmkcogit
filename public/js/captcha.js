// =====================================================================
// captcha.js — verificação anti-robô (Cloudflare Turnstile)
// ---------------------------------------------------------------------
// O Supabase Auth está com "CAPTCHA protection" ligada: entrar com senha,
// criar conta, "esqueci minha senha" e reenviar e-mail SÓ são aceitos com um
// captchaToken válido. Sem ele o Supabase responde
// "captcha protection: request disallowed (no captcha_token found)".
//
// Uso (cada token vale UMA chamada ao Supabase):
//   const cap = Captcha.criar(document.getElementById('captcha-login'));
//   cap.preparar();                         // já resolve o desafio em segundo plano
//   const captchaToken = await cap.token(); // na hora de enviar
//   await db.auth.signInWithPassword({ email, password, options: { captchaToken } });
//   cap.usado();                            // gera o próximo token
//
// Na maioria das vezes a verificação é invisível. Só quando a Cloudflare
// desconfia aparece a caixa "Confirme que você é humano" no lugar do container.
// A site key (pública) vem de /config.js (TURNSTILE_SITE_KEY).
// =====================================================================
const Captcha = (function () {
  const CHAVE = (window.COGIT_CONFIG && window.COGIT_CONFIG.turnstileSiteKey) || '';
  const API = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=cogitTurnstileCarregou';
  const ESPERA_MS = 25000; // tempo máximo esperando um token (sem desafio interativo)
  const ESPERA_APOS_ERRO_MS = 7000; // depois de um erro da Cloudflare, espera a nova tentativa só um pouco
  const INTERVALO_NOVA_TENTATIVA_MS = 1500; // o Turnstile tenta de novo sozinho (o padrão dele é 8 s)

  const MSG_FALHA = 'Não conseguimos fazer a verificação de segurança. Recarregue a página e tente de novo, ou use "Continuar com Google".';
  const MSG_CONFIG = 'A verificação de segurança está indisponível neste endereço. Use "Continuar com Google" ou fale com a gente pelo WhatsApp.';
  const MSG_DEMORA = 'A verificação de segurança demorou demais. Confira sua internet e tente de novo.';
  const MSG_ERRO = 'A verificação de segurança falhou. Tente de novo em alguns segundos ou use "Continuar com Google".';

  class ErroCaptcha extends Error {
    constructor(mensagem) { super(mensagem); this.name = 'ErroCaptcha'; }
  }

  let carregando = null;
  function carregarApi() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (carregando) return carregando;
    carregando = new Promise((ok, falha) => {
      window.cogitTurnstileCarregou = () => ok(window.turnstile);
      const s = document.createElement('script');
      s.src = API;
      s.async = true;
      s.onerror = () => {
        carregando = null; // deixa tentar de novo no próximo envio
        s.remove();
        falha(new ErroCaptcha(MSG_FALHA));
      };
      document.head.appendChild(s);
    });
    return carregando;
  }

  // Erros de configuração (domínio fora da lista do widget, site key inválida):
  // não adianta repetir, então avisa na hora em vez de esperar o tempo todo.
  function erroDeConfig(codigo) {
    const c = String(codigo || '');
    return /^(1101|1102|4000)/.test(c);
  }

  function criar(container, opcoes) {
    const aoPedirInteracao = (opcoes && opcoes.aoPedirInteracao) || null;
    let id = null;
    let montando = null;
    let token = '';
    let erroFatal = null;
    let interativo = false;
    let comErro = false; // a última tentativa da Cloudflare falhou (ela tenta de novo sozinha)
    const esperando = [];

    function entregar() {
      while (esperando.length) {
        const w = esperando.shift();
        clearTimeout(w.timer);
        w.ok(token);
      }
    }
    function recusar(erro) {
      while (esperando.length) {
        const w = esperando.shift();
        clearTimeout(w.timer);
        w.falha(erro);
      }
    }
    function armarTempo(w) {
      clearTimeout(w.timer);
      if (interativo) return; // a pessoa está resolvendo o desafio: espera sem prazo
      w.timer = setTimeout(() => {
        const i = esperando.indexOf(w);
        if (i >= 0) esperando.splice(i, 1);
        w.falha(new ErroCaptcha(comErro ? MSG_ERRO : MSG_DEMORA));
      }, comErro ? ESPERA_APOS_ERRO_MS : ESPERA_MS);
    }

    function montar() {
      if (id !== null) return Promise.resolve();
      if (montando) return montando;
      montando = carregarApi().then((ts) => {
        if (id !== null) return;
        id = ts.render(container, {
          sitekey: CHAVE,
          appearance: 'interaction-only',
          size: 'flexible',
          theme: 'light',
          language: 'pt-br',
          retry: 'auto',
          'retry-interval': INTERVALO_NOVA_TENTATIVA_MS,
          'refresh-expired': 'auto',
          callback(t) {
            token = t;
            erroFatal = null;
            comErro = false;
            interativo = false;
            container.classList.remove('captcha-visivel');
            entregar();
          },
          'expired-callback'() { token = ''; },
          'before-interactive-callback'() {
            interativo = true;
            container.classList.add('captcha-visivel');
            esperando.forEach((w) => clearTimeout(w.timer));
            if (aoPedirInteracao && esperando.length) aoPedirInteracao();
          },
          'after-interactive-callback'() { interativo = false; },
          'timeout-callback'() {
            // o desafio interativo expirou sem resposta: volta a contar o prazo
            interativo = false;
            esperando.forEach(armarTempo);
          },
          'error-callback'(codigo) {
            token = '';
            if (erroDeConfig(codigo)) {
              erroFatal = new ErroCaptcha(MSG_CONFIG);
              recusar(erroFatal);
              if (window.console) console.error('Turnstile: erro de configuração ' + codigo + ' (confira a site key e os domínios do widget na Cloudflare).');
            }
            // demais erros: o próprio Turnstile tenta de novo (retry: auto); quem está
            // esperando aguarda só mais um pouco e recebe a mensagem, sem travar a tela.
            // O prazo curto é armado UMA vez: se a Cloudflare seguir falhando a cada
            // nova tentativa, reiniciar o prazo a cada erro deixaria a tela presa.
            comErro = true;
            interativo = false;
            esperando.forEach((w) => {
              if (w.prazoDeErro) return;
              w.prazoDeErro = true;
              armarTempo(w);
            });
            return true;
          }
        });
      }).finally(() => { montando = null; });
      return montando;
    }

    function reiniciar() {
      token = '';
      if (id !== null && window.turnstile) {
        try { window.turnstile.reset(id); } catch (_) {}
      }
    }

    async function esperarToken() {
      await montar();
      if (erroFatal) throw erroFatal;
      const ts = window.turnstile;
      const pronto = token || ts.getResponse(id) || '';
      if (pronto && !ts.isExpired(id)) return pronto;
      // a última tentativa falhou: pede outra já, sem esperar o ciclo automático
      if (comErro) reiniciar();
      return new Promise((ok, falha) => {
        const w = { ok, falha, timer: null };
        esperando.push(w);
        armarTempo(w);
        if (interativo && aoPedirInteracao) aoPedirInteracao();
      });
    }

    return {
      // false quando não há site key configurada (as chamadas seguem sem token)
      ativo: !!CHAVE,

      // Começa a verificação em segundo plano, para o token já estar pronto no envio.
      preparar() {
        if (CHAVE) montar().catch(() => {});
      },

      // Devolve um token válido (espera ficar pronto). Sem site key: undefined.
      // Se a Cloudflare falhar no meio do caminho, pede um desafio novo e tenta
      // mais uma vez antes de desistir (falhas assim costumam ser momentâneas).
      async token() {
        if (!CHAVE) return undefined;
        try {
          return await esperarToken();
        } catch (erro) {
          if (erroFatal || !comErro) throw erro;
          reiniciar();
          return esperarToken();
        }
      },

      // Token já foi usado numa chamada ao Supabase: gera o próximo.
      usado() {
        reiniciar();
      }
    };
  }

  // Erro do Supabase causado pelo captcha (token ausente, vencido ou recusado)?
  function ehErroDoSupabase(mensagem) {
    return /captcha/i.test(String(mensagem || ''));
  }
  const MSG_SUPABASE = 'A verificação de segurança expirou. Clique de novo para tentar.';

  return { criar, ErroCaptcha, ehErroDoSupabase, MSG_SUPABASE, MSG_FALHA };
})();
