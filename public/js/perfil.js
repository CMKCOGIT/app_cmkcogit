// =====================================================================
// perfil.js — o cliente altera nome, WhatsApp e CPF/CNPJ (tabela profiles), e-mail
// e senha de acesso (Supabase Auth) e encerra as sessões abertas.
// =====================================================================
(async function () {
  let perfil = await protegerPagina();
  if (!perfil) return;
  const sessao = await getSessao();

  const nome = document.getElementById('perfil-nome');
  const telefone = document.getElementById('perfil-telefone');
  nome.value = perfil.nome || '';
  telefone.value = formatarTelefone(perfil.telefone);
  telefone.addEventListener('input', () => { telefone.value = formatarTelefone(telefone.value); });
  // CPF/CNPJ: lido à parte (não vai para o cache do perfil) e mostrado mascarado
  const documento = document.getElementById('perfil-documento');
  let docMascarado = '';
  db.from('profiles').select('documento').eq('id', perfil.id).maybeSingle().then(({ data }) => {
    docMascarado = mascararDocumento(data && data.documento);
    documento.value = docMascarado;
  });
  documento.addEventListener('focus', () => { if (documento.value === docMascarado) documento.select(); });
  documento.addEventListener('input', () => { documento.value = formatarDocumento(documento.value); });
  if (new URLSearchParams(window.location.search).get('falta') === 'documento') {
    avisar('Para pagar, informe seu CPF ou o CNPJ da empresa e clique em "Salvar dados".');
    documento.focus();
  }
  document.getElementById('cliente-desde').textContent = fmtData(perfil.created_at || sessao.user.created_at);
  mostrarEmail(sessao.user);
  preencherCartao();
  document.getElementById('falar-conosco').href = linkWhatsApp(`Olá! Sou ${perfil.nome || 'cliente'} (${perfil.email || ''}) e preciso de ajuda com minha conta na plataforma COGIT.`);
  if (ehAdmin(perfil)) document.getElementById('perfil-rotulo').textContent = 'Painel de gestão';
  ligarAbas();
  // Voltou de um link de troca de e-mail: diz o que aconteceu (antes a página abria sem
  // explicação e parecia que o link "não tinha feito nada"). Abre a aba Segurança.
  if (AVISO_RETORNO_AUTH || ERRO_RETORNO_AUTH) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    document.getElementById('aba-seguranca')?.click(); // antes da mensagem: trocar de aba limpa os avisos
    if (ERRO_RETORNO_AUTH) mostrarErro(TEXTO_LINK_EMAIL_INVALIDO);
    else if (AVISO_RETORNO_AUTH.tipo === 'email_change') toast(textoAvisoRetornoAuth(AVISO_RETORNO_AUTH));
    else avisar(textoAvisoRetornoAuth(AVISO_RETORNO_AUTH));
  }
  carregarNotificacoes();
  mostrarAceite();

  // Registro do aceite (tabela aceites_termos; sem ela, cai na data guardada no perfil)
  async function mostrarAceite() {
    const alvo = document.getElementById('aceite-termos');
    document.getElementById('perfil-link-termos').href = urlSite('termos-de-uso.html');
    document.getElementById('perfil-link-privacidade').href = urlSite('privacidade.html');
    let registro = null;
    try {
      const { data, error } = await db.from('aceites_termos').select('aceito_em, versao, origem')
        .eq('user_id', perfil.id).order('aceito_em', { ascending: false }).limit(1).maybeSingle();
      if (!error) registro = data;
    } catch (_) { /* segue com o perfil */ }
    const quando = (registro && registro.aceito_em) || perfil.aceite_termos_em;
    alvo.replaceChildren();
    if (!quando) {
      alvo.dataset.estado = 'pendente';
      alvo.textContent = 'Ainda não há aceite registrado. Ele é pedido ao concluir o cadastro.';
      return;
    }
    alvo.dataset.estado = 'aceito';
    const forte = document.createElement('strong');
    forte.textContent = 'Você aceitou os Termos de Uso e a Política de Privacidade';
    const versao = registro && /^termos-(\d{4})-(\d{2})/.exec(registro.versao || '');
    alvo.append(forte, ' em ' + fmtDataHora(quando) + (versao ? ` (versão de ${versao[2]}/${versao[1]}).` : '.'));
  }

  function preencherCartao() {
    document.getElementById('perfil-avatar').textContent = iniciais(perfil.nome || perfil.email);
    document.getElementById('perfil-nome-cartao').textContent = perfil.nome || 'Sem nome';
    document.getElementById('perfil-email-cartao').textContent = perfil.email || '';
    document.getElementById('perfil-papel').textContent = ehAdmin(perfil) ? 'Admin' : 'Cliente';
  }

  // Abas acessíveis: setas, Home/End; a aba aberta fica no endereço (#seguranca)
  function ligarAbas() {
    const abas = [...document.querySelectorAll('[role=tab]')];
    const abrir = (aba, focar) => {
      abas.forEach((a) => {
        const sel = a === aba;
        a.setAttribute('aria-selected', String(sel));
        a.tabIndex = sel ? 0 : -1;
        document.getElementById(a.getAttribute('aria-controls')).hidden = !sel;
      });
      if (focar) aba.focus();
      history.replaceState(null, '', '#' + aba.id.replace('aba-', ''));
      limpar();
    };
    abas.forEach((a, i) => {
      a.addEventListener('click', () => abrir(a, false));
      a.addEventListener('keydown', (e) => {
        const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: abas.length - 1 }[e.key];
        if (n === undefined) return;
        e.preventDefault();
        abrir(abas[(n + abas.length) % abas.length], true);
      });
    });
    const inicial = abas.find((a) => '#' + a.id.replace('aba-', '') === window.location.hash);
    if (inicial) abrir(inicial, false);
  }

  async function carregarNotificacoes() {
    const ul = document.getElementById('perfil-notificacoes');
    const botao = document.getElementById('perfil-marcar-lidas');
    try {
      const r = await api('notificacoes?limite=20', null, 'GET');
      const lista = r.notificacoes || [];
      ul.innerHTML = lista.length ? linhaDoTempoHtml(lista) : '<li><p class="widget-vazio">Nenhuma notificação por enquanto.</p></li>';
      botao.hidden = !Number(r.nao_lidas);
    } catch (e) {
      ul.innerHTML = '<li><p class="widget-vazio">Não foi possível carregar as notificações agora.</p></li>';
    }
  }
  document.getElementById('perfil-marcar-lidas').addEventListener('click', async (e) => {
    ocupado(e.currentTarget, true, 'Marcando...');
    await Sino.marcar(null);
    ocupado(e.currentTarget, false);
    toast('Notificações marcadas como lidas.');
    carregarNotificacoes();
  });

  function mostrarEmail(usuario) {
    document.getElementById('email-atual').textContent = usuario.email +
      (usuario.new_email ? ' (aguardando confirmação de ' + usuario.new_email + ')' : '');
  }
  function limpar() { avisar(''); mostrarErro(''); }

  // nome e WhatsApp
  document.getElementById('form-dados').addEventListener('submit', async (e) => {
    e.preventDefault();
    limpar();
    const novoNome = nome.value.trim();
    const fone = telefone.value.replace(/\D/g, '');
    if (novoNome.length < 2) return mostrarErro('Informe seu nome.');
    if (fone && (fone.length < 10 || fone.length > 11)) return mostrarErro('Informe o WhatsApp com DDD.');
    const novoDoc = documento.value === docMascarado ? '' : documento.value.replace(/\D/g, '');
    if (novoDoc && !documentoValido(novoDoc)) return mostrarErro('CPF ou CNPJ inválido. Confira os números.');
    if (!novoDoc && documento.value !== docMascarado) return mostrarErro('Informe o CPF ou CNPJ completo.');
    const botao = e.target.querySelector('button');
    botao.disabled = true;
    const { error } = await db.from('profiles').update({ nome: novoNome, telefone: fone || null }).eq('id', perfil.id);
    if (error) { botao.disabled = false; return mostrarErro(erroTemporario(error) ? TEXTO_ERRO_TEMPORARIO : 'Não foi possível salvar: ' + error.message); }
    if (novoDoc) {
      const r = await db.rpc('salvar_documento', { p_documento: novoDoc });
      if (r.error) { botao.disabled = false; return mostrarErro(erroTemporario(r.error) ? TEXTO_ERRO_TEMPORARIO : 'Não foi possível salvar o CPF/CNPJ: ' + r.error.message); }
      docMascarado = mascararDocumento(novoDoc);
      documento.value = docMascarado;
    }
    botao.disabled = false;
    perfil = { ...perfil, nome: novoNome, telefone: fone || null };
    salvarPerfilCache(perfil);
    montarMenu(perfil);
    preencherCartao();
    toast('Dados salvos.');
  });

  // e-mail: o Supabase manda o link de confirmação; o profiles acompanha (sql/11)
  document.getElementById('form-email').addEventListener('submit', async (e) => {
    e.preventDefault();
    limpar();
    const email = document.getElementById('novo-email').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return mostrarErro('Informe um e-mail válido.');
    if (email === String(perfil.email || '').toLowerCase()) return mostrarErro('Esse já é o seu e-mail atual.');
    const botao = e.target.querySelector('button[type=submit]');
    ocupado(botao, true);
    const { data, error } = await db.auth.updateUser({ email }, { emailRedirectTo: window.location.origin + '/perfil.html' });
    ocupado(botao, false);
    if (error) {
      const t = String(error.message).toLowerCase();
      return mostrarErro(t.includes('already') ? 'Esse e-mail já é usado por outra conta.'
        : t.includes('for security purposes') || t.includes('rate') ? 'Por segurança, aguarde um pouco antes de pedir outra troca.'
        : erroTemporario(error) ? TEXTO_ERRO_EMAIL_TEMPORARIO
        : 'Não foi possível trocar o e-mail: ' + error.message);
    }
    e.target.reset();
    if (data && data.user) mostrarEmail(data.user);
    // "Secure email change" ligado no Supabase: um link vai para o e-mail novo e outro para o atual
    avisar('Enviamos dois links de confirmação: um para o novo e-mail (' + email + ') e outro para o atual (' + (sessao.user.email || 'o e-mail de hoje') +
      '). Clique nos dois: a troca só acontece depois das duas confirmações. Se pedir a troca de novo, só valem os links do pedido mais recente.');
  });

  // senha: confere a atual antes de trocar. Conta criada só pelo Google não tem senha:
  // aí o formulário vira "Criar senha" (para entrar também com e-mail e senha).
  const provedores = (sessao.user.app_metadata && sessao.user.app_metadata.providers) || [];
  const temSenha = provedores.includes('email') || !provedores.length;
  if (!temSenha) {
    const campoAtual = document.getElementById('senha-atual');
    campoAtual.required = false;
    campoAtual.closest('p').hidden = true;
    document.getElementById('titulo-senha').textContent = 'Criar senha';
    document.querySelector('#form-senha button[type=submit]').textContent = 'Criar senha';
    document.getElementById('form-senha').insertAdjacentHTML('beforebegin', '<p class="nota">Você entra com o Google. Se quiser, crie uma senha para entrar também com e-mail e senha.</p>');
  }
  // Conferir a senha atual é um "entrar com senha" no Supabase, que exige a verificação
  // anti-robô (captcha.js). Começa a verificação quando a pessoa mexe no formulário.
  const capSenha = Captcha.criar(document.getElementById('captcha-senha'), {
    aoPedirInteracao: () => mostrarErro('Confirme a verificação de segurança logo acima do botão para continuar.')
  });
  if (temSenha) document.getElementById('form-senha').addEventListener('focusin', () => capSenha.preparar(), { once: true });
  document.getElementById('form-senha').addEventListener('submit', async (e) => {
    e.preventDefault();
    limpar();
    const atual = document.getElementById('senha-atual').value;
    const nova = document.getElementById('senha-nova').value;
    if (nova.length < 8) return mostrarErro('A nova senha precisa ter pelo menos 8 caracteres.');
    if (nova !== document.getElementById('senha-nova2').value) return mostrarErro('As senhas novas não conferem.');
    if (temSenha && nova === atual) return mostrarErro('A nova senha precisa ser diferente da atual.');
    const botao = e.target.querySelector('button[type=submit]');
    ocupado(botao, true);
    if (temSenha) {
      // se a verificação falhar, tenta sem token: o Supabase decide (ver login.js)
      let captchaToken, falhaCaptcha = null;
      try {
        captchaToken = await capSenha.token();
      } catch (erro) {
        falhaCaptcha = (erro && erro.message) || Captcha.MSG_FALHA;
      }
      const conferir = await db.auth.signInWithPassword({ email: sessao.user.email, password: atual, options: { captchaToken } });
      capSenha.usado();
      if (conferir.error) {
        ocupado(botao, false);
        const t = String(conferir.error.message || '').toLowerCase();
        return mostrarErro(Captcha.ehErroDoSupabase(t) ? (falhaCaptcha || Captcha.MSG_SUPABASE)
          : t.includes('invalid login credentials') ? 'Senha atual incorreta.'
          : t.includes('rate limit') || t.includes('too many') ? 'Muitas tentativas. Aguarde um pouco e tente de novo.'
          : 'Não foi possível conferir sua senha agora. Tente de novo em instantes.');
      }
    }
    const { error } = await db.auth.updateUser({ password: nova });
    ocupado(botao, false);
    if (error) {
      const t = String(error.message).toLowerCase();
      return mostrarErro(t.includes('reauthenticat') || t.includes('recent')
        ? 'Por segurança, saia e entre de novo na conta e tente outra vez.'
        : t.includes('different') ? 'A nova senha precisa ser diferente da atual.'
        : erroTemporario(error) ? TEXTO_ERRO_TEMPORARIO
        : 'Não foi possível alterar a senha: ' + error.message);
    }
    e.target.reset();
    toast(temSenha ? 'Senha alterada. Enviamos um aviso para o seu e-mail.' : 'Senha criada. Agora você também pode entrar com e-mail e senha.');
  });

  document.getElementById('sair-todos').addEventListener('click', async () => {
    if (!window.confirm('Sair da sua conta em todos os aparelhos, inclusive neste?')) return;
    limparPerfilCache();
    await db.auth.signOut({ scope: 'global' });
    window.location.href = 'login.html';
  });
})();
