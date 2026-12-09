# Modelos de e-mail do Supabase (Authentication > Emails)

Cole o HTML de cada arquivo no modelo correspondente, com o assunto sugerido:

| Modelo no Supabase | Arquivo | Assunto |
|---|---|---|
| Confirm signup | `confirmar-cadastro.html` | Confirme seu cadastro na CMKCOGIT |
| Reset password | `redefinir-senha.html` | Redefina sua senha da CMKCOGIT |
| Password changed (notificações de segurança) | `senha-alterada.html` | Sua senha da CMKCOGIT foi alterada |
| Change email address | `confirmar-troca-email.html` | Confirme a troca de e-mail na CMKCOGIT |
| Email address changed (notificações de segurança) | `email-alterado.html` | O e-mail da sua conta CMKCOGIT foi alterado |

- `{{ .ConfirmationURL }}` e `{{ .Email }}` são preenchidos pelo Supabase.
- A logo vem de `https://app.cmkcogit.com.br/assets/marca/cogit-logo-email-escuro.png`: PNG com o fundo grafite dentro da própria imagem, para aparecer também no modo escuro do celular (o app de e-mail recolore o fundo do topo, mas não mexe na imagem). SVG não aparece no Gmail/Outlook.
- Tudo com tabelas e estilos inline, que é o que os clientes de e-mail aceitam.
- Troca de e-mail: o projeto usa **Secure email change** (Authentication > Providers > Email). O Supabase manda o modelo "Change email address" para o e-mail ATUAL e para o NOVO, e a troca só acontece depois dos dois links. O texto do modelo e as mensagens do perfil (`public/js/perfil.js`) explicam isso; se desligar essa opção, ajuste os dois.
