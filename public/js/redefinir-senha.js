// redefinir-senha.js — o link do e-mail de recuperação abre esta página já com uma sessão temporária
(async function () {
  const msg = document.getElementById('mensagem');
  const form = document.getElementById('form-senha');

  function liberar() {
    msg.textContent = 'Digite sua nova senha.';
    form.hidden = false;
  }

  // Link vencido ou já usado: o Supabase volta com #error=...&error_code=otp_expired
  if (ERRO_RETORNO_AUTH) {
    history.replaceState(null, '', window.location.pathname);
    msg.innerHTML = 'Este link expirou ou já foi usado. <a href="login.html">Peça um novo em "Esqueci minha senha"</a>.';
    return;
  }
  db.auth.onAuthStateChange((evento) => {
    if (evento === 'PASSWORD_RECOVERY') liberar();
  });
  if (await getSessao()) liberar();
  else setTimeout(() => { if (form.hidden) msg.innerHTML = 'Link inválido ou expirado. <a href="login.html">Peça um novo em "Esqueci minha senha"</a>.'; }, 4000);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const senha = document.getElementById('nova-senha').value;
    if (senha.length < 8) { msg.textContent = 'A senha precisa ter pelo menos 8 caracteres.'; return; }
    if (senha !== document.getElementById('nova-senha2').value) { msg.textContent = 'As senhas não conferem.'; return; }
    const botao = form.querySelector('button');
    ocupado(botao, true);
    const { error } = await db.auth.updateUser({ password: senha });
    if (error) {
      ocupado(botao, false);
      const t = String(error.message).toLowerCase();
      msg.textContent = t.includes('different from the old') || t.includes('same')
        ? 'A nova senha precisa ser diferente da anterior.'
        : t.includes('session') || t.includes('jwt') ? 'O link expirou. Peça um novo em "Esqueci minha senha".'
        : erroTemporario(error) ? TEXTO_ERRO_TEMPORARIO
        : 'Não foi possível salvar: ' + error.message;
      return;
    }
    msg.textContent = 'Senha alterada! Redirecionando...';
    setTimeout(() => window.location.replace(proximaPagina()), 1200);
  });
})();
