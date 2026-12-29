// =====================================================================
// login.js — entrar, criar conta e recuperar senha
// =====================================================================
(async function () {
  const formLogin = document.getElementById('form-login');
  const formCadastro = document.getElementById('form-cadastro');
  const msg = document.getElementById('mensagem');
  // volta para a página do site onde a pessoa estava (ou a inicial do site)
  const voltar = document.getElementById('voltar-site');
  if (voltar) voltar.href = voltarParaSite();
  const card = document.getElementById('auth-card');
  const blocosPainel = card.querySelectorAll('.auth-painel-conteudo');
  const movimentoReduzido = window.matchMedia('(prefers-reduced-motion: reduce)');
  const celular = window.matchMedia('(max-width: 759.98px)');
  // ms — fim da animação mais longa em plataforma.css (card de dois painéis / versão compacta)
  const DURACAO_TROCA = 800;
  const DURACAO_TROCA_CELULAR = 480;
  let modo = card.dataset.modo || 'login';
  let trocando = false;
  const CHAVE_MODO_GOOGLE = 'cogit_google_modo'; // aba (entrar/criar conta) para reabrir se o Google voltar com erro

  // Verificação anti-robô exigida pelo Supabase (ver captcha.js): um widget por formulário.
  // "Entrar", "Esqueci minha senha" e "Reenviar e-mail de confirmação" usam o do login.
  const pedirInteracao = 'Confirme a verificação de segurança logo acima do botão para continuar.';
  const capLogin = Captcha.criar(document.getElementById('captcha-login'), { aoPedirInteracao: () => mensagem(pedirInteracao) });
  const capCadastro = Captcha.criar(document.getElementById('captcha-cadastro'), { aoPedirInteracao: () => mensagem(pedirInteracao) });
  const capEnviado = Captcha.criar(document.getElementById('captcha-enviado'), {
    aoPedirInteracao: () => { delete statusEnviado.dataset.erro; statusEnviado.textContent = pedirInteracao; }
  });
  // Token para uma chamada ao Supabase. Se a verificação da Cloudflare falhar, a chamada
  // segue SEM token e quem decide é o Supabase: com o CAPTCHA desligado lá, tudo funciona;
  // ligado, ele recusa e mostramos o motivo da falha (guardado em falhaCaptcha).
  let falhaCaptcha = null;
  async function tokenCaptcha(cap) {
    try {
      const captchaToken = await cap.token();
      falhaCaptcha = null;
      return { captchaToken };
    } catch (e) {
      falhaCaptcha = (e && e.message) || Captcha.MSG_FALHA;
      return { captchaToken: undefined };
    }
  }

  function mensagem(texto, erro) {
    msg.textContent = texto || '';
    msg.setAttribute('role', erro ? 'alert' : 'status');
    mostrarReenviar(null);
  }

  // Reenviar o e-mail de confirmação do cadastro (não chegou, caiu no spam, expirou)
  const caixaReenviar = document.getElementById('reenviar');
  const botaoReenviar = document.getElementById('btn-reenviar');
  let emailReenviar = null;
  function mostrarReenviar(email) {
    emailReenviar = email;
    if (caixaReenviar) caixaReenviar.hidden = !email;
  }
  botaoReenviar?.addEventListener('click', async () => {
    const email = emailReenviar;
    if (!email) return;
    ocupado(botaoReenviar, true, 'Reenviando...');
    const seg = await tokenCaptcha(capLogin);
    marcarFluxoAuth();
    const { error } = await db.auth.resend({ type: 'signup', email, options: { emailRedirectTo: window.location.origin + '/' + proximaPagina(), captchaToken: seg.captchaToken } });
    capLogin.usado();
    ocupado(botaoReenviar, false);
    if (error) { mensagem(traduzirErro(error.message), true); mostrarReenviar(email); return; }
    mensagem('Enviamos um novo link de confirmação para ' + email + '. Confira também a caixa de spam.');
  });

  // Só o formulário (e o bloco do painel) do modo atual aceita clique e teclado.
  function aplicarModo(qual) {
    modo = qual;
    card.dataset.modo = qual;
    formLogin.inert = qual !== 'login';
    formCadastro.inert = qual !== 'cadastro';
    blocosPainel.forEach((b) => { b.inert = b.dataset.para !== qual; });
  }

  // Troca sem animação (abertura da página já em "cadastro")
  function definirModoSemAnimacao(qual) {
    card.classList.add('sem-transicao');
    aplicarModo(qual);
    void card.offsetWidth; // aplica o estado antes de religar as transições
    card.classList.remove('sem-transicao');
  }

  // Alterna com a animação dos painéis. Cliques durante a troca são ignorados,
  // então o card nunca fica entre dois estados. Os dados digitados ficam nos campos.
  // Tela "Confirme seu e-mail" (depois do cadastro por e-mail)
  const telaEnviado = document.getElementById('auth-enviado');
  const statusEnviado = document.getElementById('enviado-status');
  const botaoReenviarCadastro = document.getElementById('btn-reenviar-cadastro');
  let emailEnviado = null;
  let contagem = null;
  function esperarReenvio(segundos) {
    clearInterval(contagem);
    let resta = segundos;
    const passo = () => {
      botaoReenviarCadastro.disabled = resta > 0;
      botaoReenviarCadastro.textContent = resta > 0 ? `Reenviar em ${resta}s` : 'Reenviar e-mail';
      if (resta-- <= 0) clearInterval(contagem);
    };
    passo();
    contagem = setInterval(passo, 1000);
  }
  function mostrarEnviado(email) {
    emailEnviado = email;
    mensagem('');
    document.getElementById('enviado-email').textContent = email;
    document.getElementById('enviado-passo-navegador').innerHTML = 'Abra o link <b>neste mesmo navegador</b>' +
      (pendente ? ': a solução que você montou no site continua salva aqui.' : ' para continuar de onde parou.');
    statusEnviado.textContent = '';
    card.dataset.enviado = '';
    telaEnviado.hidden = false;
    esperarReenvio(60); // o Supabase só aceita outro envio depois de ~1 minuto
    capEnviado.preparar();
    document.getElementById('enviado-titulo').focus({ preventScroll: true });
  }
  botaoReenviarCadastro?.addEventListener('click', async () => {
    if (!emailEnviado) return;
    ocupado(botaoReenviarCadastro, true, 'Reenviando...');
    const seg = await tokenCaptcha(capEnviado);
    marcarFluxoAuth();
    const { error } = await db.auth.resend({ type: 'signup', email: emailEnviado, options: { emailRedirectTo: window.location.origin + '/' + proximaPagina(), captchaToken: seg.captchaToken } });
    capEnviado.usado();
    ocupado(botaoReenviarCadastro, false);
    if (error) {
      statusEnviado.dataset.erro = '';
      statusEnviado.textContent = traduzirErro(error.message);
      esperarReenvio(30);
      return;
    }
    delete statusEnviado.dataset.erro;
    statusEnviado.textContent = 'Pronto! Enviamos um novo link. Pode levar alguns minutos.';
    esperarReenvio(60);
  });
  document.getElementById('btn-enviado-voltar')?.addEventListener('click', () => {
    clearInterval(contagem);
    delete card.dataset.enviado;
    telaEnviado.hidden = true;
    document.getElementById('cad-email').focus();
  });

  function mostrar(qual) {
    if (qual === modo || trocando) return;
    mensagem('');
    const espera = movimentoReduzido.matches ? 0 : celular.matches ? DURACAO_TROCA_CELULAR : DURACAO_TROCA;
    trocando = true;
    card.classList.add('trocando');
    aplicarModo(qual);
    (qual === 'login' ? capLogin : capCadastro).preparar();
    setTimeout(() => {
      trocando = false;
      card.classList.remove('trocando');
      const primeiro = (qual === 'login' ? formLogin : formCadastro).querySelector('input');
      if (primeiro) primeiro.focus();
    }, espera);
  }
  aplicarModo(modo);

  document.getElementById('link-termos').href = urlSite('termos-de-uso.html');
  document.getElementById('link-privacidade').href = urlSite('privacidade.html');
  document.getElementById('ir-cadastro').addEventListener('click', () => mostrar('cadastro'));
  document.getElementById('ir-login').addEventListener('click', () => mostrar('login'));

  // Se o cliente veio do site com uma solução, mostra o resumo e abre "Criar conta"
  capturarCfgDaUrl();
  const pendente = lerPendente();
  if (pendente) {
    document.getElementById('pendente').hidden = false;
    document.getElementById('pendente-resumo').innerHTML = resumoPendenteHtml(pendente);
    completarCupomPendente(document.getElementById('pendente-resumo'), pendente); // valor com o cupom do site
    definirModoSemAnimacao('cadastro');
  }

  // Voltou do Google com erro (cancelou, provedor desligado...): explica e limpa a URL
  if (ERRO_RETORNO_AUTH) {
    let modoAntes = null;
    try { modoAntes = sessionStorage.getItem(CHAVE_MODO_GOOGLE); } catch (_) {}
    if (modoAntes === 'cadastro' || modoAntes === 'login') definirModoSemAnimacao(modoAntes);
    history.replaceState(null, '', window.location.pathname);
    const linkDoEmail = ERRO_RETORNO_AUTH.detalhe === 'otp_expired' || /email link|otp/i.test(ERRO_RETORNO_AUTH.descricao);
    mensagem(linkDoEmail
      ? 'O link do e-mail expirou ou já foi usado. Se a conta já foi confirmada, é só entrar. Se não, entre com e-mail e senha para pedir um novo link.'
      : traduzirErroGoogle(ERRO_RETORNO_AUTH), true);
  }
  // Link de e-mail aberto sem estar logado (ex.: 1º link da troca de e-mail): explica o que falta
  if (!ERRO_RETORNO_AUTH && AVISO_RETORNO_AUTH) {
    history.replaceState(null, '', window.location.pathname);
    mensagem(textoAvisoRetornoAuth(AVISO_RETORNO_AUTH));
  }
  // Saiu com o servidor de login fora do ar: este navegador já não tem a sessão, os outros talvez tenham
  if (new URLSearchParams(window.location.search).get('saida') === 'local') {
    history.replaceState(null, '', window.location.pathname);
    mensagem('Você saiu neste navegador. Não conseguimos avisar o servidor: outros aparelhos podem continuar conectados. Para encerrar todos, entre de novo e use "Sair de todos os aparelhos" em Meu perfil.');
  }
  try { sessionStorage.removeItem(CHAVE_MODO_GOOGLE); } catch (_) {}

  // Já está logado (inclusive voltando do Google)? Segue direto. As páginas internas
  // levam para "Concluir cadastro" se ainda faltar algum dado obrigatório.
  if (await getSessao()) {
    window.location.replace(proximaPagina());
    return;
  }
  // Já deixa o token pronto para o formulário que está na tela
  (modo === 'cadastro' ? capCadastro : capLogin).preparar();

  function traduzirErro(m) {
    const t = String(m || '').toLowerCase();
    if (Captcha.ehErroDoSupabase(t)) return falhaCaptcha || Captcha.MSG_SUPABASE;
    if (t.includes('invalid login credentials')) return 'E-mail ou senha incorretos.';
    if (t.includes('email not confirmed')) return 'Confirme seu e-mail antes de entrar (procure o link na sua caixa de entrada e no spam).';
    if (t.includes('already registered') || t.includes('already been registered')) return 'Este e-mail já tem conta. Use "Entrar".';
    if (t.includes('password should be at least') || t.includes('weak')) return 'Escolha uma senha mais forte (mínimo 8 caracteres).';
    if (t.includes('rate limit') || t.includes('too many')) return 'Muitas tentativas. Aguarde um pouco e tente de novo.';
    if (t.includes('invalid email') || t.includes('unable to validate email')) return 'E-mail inválido.';
    if (t.includes('for security purposes') || t.includes('only request this after')) return 'Por segurança, aguarde alguns segundos antes de pedir outro e-mail.';
    if (t.includes('error sending') || t.includes('smtp')) return 'Não conseguimos enviar o e-mail agora. Tente de novo em instantes ou fale com a gente pelo WhatsApp.';
    if (erroTemporario(m)) return TEXTO_ERRO_TEMPORARIO;
    return m || 'Não foi possível concluir agora.';
  }

  function traduzirErroGoogle(r) {
    const t = (r.codigo + ' ' + r.detalhe + ' ' + r.descricao).toLowerCase();
    if (t.includes('access_denied') && !t.includes('signup')) return 'Login com Google cancelado. Nenhum dado foi alterado — tente de novo quando quiser.';
    if (t.includes('signup') && t.includes('disabled')) return 'Novos cadastros estão temporariamente fechados. Fale conosco pelo WhatsApp.';
    if (t.includes('identity_already_exists') || t.includes('already linked')) return 'Esta conta Google já está ligada a outro cadastro. Entre com ela ou use seu e-mail e senha.';
    if (t.includes('email') && (t.includes('exists') || t.includes('already'))) return 'Este e-mail já tem conta. Entre com seu e-mail e senha.';
    if (t.includes('email') && t.includes('provider')) return 'O Google não informou seu e-mail. Verifique as permissões da sua conta Google e tente de novo.';
    if (t.includes('not enabled') || t.includes('unsupported provider')) return 'O login com Google ainda não está ativado. Use e-mail e senha por enquanto.';
    if (t.includes('expired') || t.includes('invalid') || t.includes('flow_state')) return 'O retorno do Google expirou. Clique de novo em "Continuar com Google".';
    return 'Não foi possível entrar com o Google agora. Tente de novo ou use e-mail e senha.';
  }

  // "Continuar com Google" (entrar e criar conta usam o mesmo fluxo): o Supabase cuida
  // do OAuth e cria a MESMA sessão do login por e-mail. Na volta, login.html segue direto
  // e as páginas internas exigem o cadastro concluído.
  const botoesGoogle = document.querySelectorAll('[data-google]');
  function restaurarBotoesGoogle() {
    botoesGoogle.forEach((b) => {
      b.disabled = false;
      b.removeAttribute('aria-busy');
      b.querySelector('span').textContent = 'Continuar com Google';
    });
  }
  async function googleAtivo() {
    // /auth/v1/settings é público (só diz quais provedores estão ligados)
    const r = await fetch(CFG.supabaseUrl.replace(/\/+$/, '') + '/auth/v1/settings', { headers: { apikey: CFG.supabaseAnonKey } });
    if (!r.ok) return true; // na dúvida, deixa o Supabase responder
    const s = await r.json().catch(() => ({}));
    return !s.external || s.external.google !== false;
  }
  async function continuarComGoogle(botao) {
    if (trocando) return;
    botoesGoogle.forEach((b) => { b.disabled = true; });
    botao.setAttribute('aria-busy', 'true');
    botao.querySelector('span').textContent = 'Abrindo o Google...';
    mensagem('');
    try {
      if (!(await googleAtivo())) {
        restaurarBotoesGoogle();
        return mensagem('O login com Google ainda não está ativado. Use e-mail e senha por enquanto.', true);
      }
    } catch (_) {
      restaurarBotoesGoogle();
      return mensagem('Sem conexão. Verifique sua internet e tente novamente.', true);
    }
    try { sessionStorage.setItem(CHAVE_MODO_GOOGLE, modo); } catch (_) {}
    marcarFluxoAuth();
    if (pendente) confirmarPendente(); // o resumo está nesta tela
    const { error } = await db.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + '/login.html',
        queryParams: { prompt: 'select_account' }
      }
    });
    if (error) {
      restaurarBotoesGoogle();
      mensagem(traduzirErroGoogle({ codigo: '', detalhe: '', descricao: error.message }), true);
    }
    // sem erro: o navegador já está indo para o Google
  }
  botoesGoogle.forEach((b) => b.addEventListener('click', () => continuarComGoogle(b)));
  // Voltou pelo botão "voltar" do navegador (página restaurada do cache): reativa os botões
  window.addEventListener('pageshow', (e) => { if (e.persisted) restaurarBotoesGoogle(); });

  const telefone = document.getElementById('cad-telefone');
  telefone.addEventListener('input', () => { telefone.value = formatarTelefone(telefone.value); });

  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const senha = document.getElementById('login-senha').value;
    if (!email || !senha) return mensagem('Preencha e-mail e senha.', true);
    const botao = formLogin.querySelector('button[type=submit]');
    ocupado(botao, true);
    mensagem('Entrando...');
    const seg = await tokenCaptcha(capLogin);
    const { error } = await db.auth.signInWithPassword({ email, password: senha, options: { captchaToken: seg.captchaToken } });
    if (error) {
      capLogin.usado();
      ocupado(botao, false);
      mensagem(traduzirErro(error.message), true);
      if (String(error.message).toLowerCase().includes('email not confirmed')) mostrarReenviar(email);
      return;
    }
    if (pendente) confirmarPendente(); // o resumo está nesta tela
    telaCarregando('Entrando na plataforma...');
    window.location.href = proximaPagina();
  });

  formCadastro.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nome = document.getElementById('cad-nome').value.trim();
    const email = document.getElementById('cad-email').value.trim();
    const fone = telefone.value.replace(/\D/g, '');
    const senha = document.getElementById('cad-senha').value;

    if (nome.length < 2) return mensagem('Informe seu nome.', true);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return mensagem('Informe um e-mail válido.', true);
    if (fone && !/^\d{10,11}$/.test(fone)) return mensagem('WhatsApp com DDD: 10 ou 11 números.', true);
    if (senha.length < 8) return mensagem('A senha precisa ter pelo menos 8 caracteres.', true);
    if (senha !== document.getElementById('cad-senha2').value) return mensagem('As senhas não conferem.', true);
    if (!document.getElementById('cad-aceite').checked) return mensagem('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.', true);

    const botao = formCadastro.querySelector('button[type=submit]');
    ocupado(botao, true);
    mensagem('Criando conta...');
    const seg = await tokenCaptcha(capCadastro);
    marcarFluxoAuth();

    const { data, error } = await db.auth.signUp({
      email,
      password: senha,
      options: {
        captchaToken: seg.captchaToken,
        data: { nome, telefone: fone, aceite_termos_em: new Date().toISOString(), aceite_navegador: navigator.userAgent.slice(0, 400) }, // o SQL usa nome/telefone para criar o perfil
        emailRedirectTo: window.location.origin + '/' + proximaPagina()
      }
    });
    capCadastro.usado();
    if (error) {
      ocupado(botao, false);
      return mensagem(traduzirErro(error.message), true);
    }
    // Com a confirmação ligada, o Supabase não diz que o e-mail já existe (por segurança):
    // devolve um usuário sem identidades. Aí a conta já existe (por e-mail ou pelo Google).
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      ocupado(botao, false);
      return mensagem('Este e-mail já tem conta. Use "Entrar" (ou "Continuar com Google", se criou a conta pelo Google). Esqueceu a senha? Use "Esqueci minha senha".', true);
    }
    if (pendente) confirmarPendente(); // o resumo está nesta tela
    if (!data.session) {
      // confirmação de e-mail ligada no Supabase: troca o formulário pela tela "Confirme seu e-mail"
      ocupado(botao, false);
      mostrarEnviado(email);
      return;
    }
    telaCarregando('Preparando sua conta...');
    window.location.href = proximaPagina();
  });

  document.getElementById('esqueci-senha').addEventListener('click', async () => {
    const email = document.getElementById('login-email').value.trim();
    if (!email) return mensagem('Digite seu e-mail no campo acima e clique de novo em "Esqueci minha senha".', true);
    const botao = document.getElementById('esqueci-senha');
    if (botao.disabled) return;
    ocupado(botao, true, 'Enviando...');
    mensagem('Enviando o link...');
    const seg = await tokenCaptcha(capLogin);
    marcarFluxoAuth();
    const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + '/redefinir-senha.html', captchaToken: seg.captchaToken });
    capLogin.usado();
    ocupado(botao, false);
    if (error) return mensagem(traduzirErro(error.message), true);
    mensagem('Se este e-mail tiver conta, você receberá um link para criar uma nova senha.');
  });
})();
