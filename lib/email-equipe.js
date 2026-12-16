// Layout dos e-mails de AVISO PARA A EQUIPE (acesso de cliente, pagamento confirmado), com a
// identidade visual da CMKCOGIT: mesmo padrão dos modelos em emails/ (topo grafite com a logo,
// azul #1A2C52, tabelas e estilos inline, que é o que os programas de e-mail aceitam).

// Para onde vão os avisos. Fixo de propósito (como o WhatsApp em api/config.js).
export const EMAIL_EQUIPE = 'contato@cmkcogit.com.br';

export const APP = 'https://app.cmkcogit.com.br';
export const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const dataHora = (d) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
export const FONTE = "font-family:'Satoshi','Helvetica Neue',Helvetica,Arial,sans-serif;";

export function linkWhatsApp(telefone) {
  let d = String(telefone || '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length >= 12 ? 'https://wa.me/' + d : null;
}

export function linhaDado(rotulo, valorHtml) {
  return `<tr>
    <td style="${FONTE}padding:10px 0;border-bottom:1px solid #ECECE9;font-size:13px;line-height:1.5;color:#55595E;width:150px;vertical-align:top;">${esc(rotulo)}</td>
    <td style="${FONTE}padding:10px 0;border-bottom:1px solid #ECECE9;font-size:15px;line-height:1.5;color:#121314;vertical-align:top;">${valorHtml}</td>
  </tr>`;
}

export function emailComLink(email) {
  return email ? `<a href="mailto:${esc(email)}" style="color:#1A2C52;text-decoration:underline;">${esc(email)}</a>` : '-';
}

export function telefoneComLink(telefone) {
  if (!telefone) return '-';
  const wpp = linkWhatsApp(telefone);
  return wpp ? `<a href="${esc(wpp)}" target="_blank" style="color:#1A2C52;text-decoration:underline;">${esc(telefone)}</a>` : esc(telefone);
}

function botao(href, texto, cor) {
  return `<td bgcolor="${cor}" style="background:${cor};border-radius:2px;">
    <a href="${esc(href)}" target="_blank" style="display:inline-block;padding:14px 22px;${FONTE}font-size:15px;font-weight:700;line-height:1;color:#FFFFFF;text-decoration:none;border-radius:2px;">${texto}</a></td>`;
}

/**
 * Monta o HTML completo.
 * @param {{ titulo: string, sobretitulo: string, subtitulo?: string, previa: string,
 *           destaqueHtml?: string, dadosHtml: string, extraHtml?: string,
 *           botoes?: Array<{ href: string, texto: string, cor?: string }>,
 *           nota?: string, rodape?: string, assunto: string }} o
 *   destaqueHtml/dadosHtml/extraHtml já vêm escapados; titulo, subtitulo, previa, nota e rodape são texto.
 */
export function layoutEmailEquipe(o) {
  const botoes = (o.botoes || []).filter((b) => b && b.href);
  return `<!DOCTYPE html>
<html lang="pt-BR" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light">
  <title>${esc(o.assunto)}</title>
  <style>
    @media (max-width: 620px) {
      .cartao { width: 100% !important; }
      .miolo { padding: 32px 22px !important; }
      .topo { padding: 14px 8px !important; }
      .titulo { font-size: 24px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#F3F3F1;-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#F3F3F1;">${esc(o.previa)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F3F3F1" style="background:#F3F3F1;">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" class="cartao" width="560" cellpadding="0" cellspacing="0" border="0" style="width:560px;max-width:560px;">
          <tr>
            <td class="topo" bgcolor="#121314" style="background:#121314;background-image:linear-gradient(#121314,#121314);padding:18px 24px;border-radius:2px 2px 0 0;">
              <a href="${APP}/" target="_blank" style="text-decoration:none;">
                <img src="${APP}/assets/marca/cogit-logo-email-escuro.png" width="176" height="60" alt="CMKCOGIT" style="display:block;width:176px;height:auto;background:#121314;border:0;outline:none;color:#F3F3F1;${FONTE}font-size:20px;font-weight:700;">
              </a>
            </td>
          </tr>
          <tr>
            <td class="miolo" bgcolor="#FFFFFF" style="background:#FFFFFF;padding:40px 40px 34px;border:1px solid #D9DAD6;border-top:0;">
              <p style="margin:0 0 14px;${FONTE}font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#1A2C52;">${esc(o.sobretitulo)}</p>
              <h1 class="titulo" style="margin:0 0 10px;${FONTE}font-size:28px;font-weight:700;line-height:1.15;letter-spacing:-0.5px;color:#121314;">${esc(o.titulo)}</h1>
              ${o.subtitulo ? `<p style="margin:0 0 22px;${FONTE}font-size:16px;line-height:1.6;color:#55595E;">${esc(o.subtitulo)} <span style="color:#8A8D91;">(horário de Brasília)</span></p>` : ''}
              ${o.destaqueHtml || ''}
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                ${o.dadosHtml}
              </table>${o.extraHtml || ''}
              ${botoes.length ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0;">
                <tr>
                  ${botoes.map((b, i) => (i ? '<td width="10" style="width:10px;">&nbsp;</td>' : '') + botao(b.href, b.texto, b.cor || '#1A2C52')).join('\n                  ')}
                </tr>
              </table>` : ''}
              ${o.nota ? `<p style="margin:22px 0 0;${FONTE}font-size:13px;line-height:1.6;color:#8A8D91;">${esc(o.nota)}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 8px 0;${FONTE}font-size:13px;line-height:1.7;color:#55595E;text-align:center;">
              <strong style="color:#121314;">CMKCOGIT</strong> &middot; Pensamos antes de construir.<br>
              ${o.rodape ? esc(o.rodape) + '<br>' : ''}
              <a href="https://www.cmkcogit.com.br/" target="_blank" style="color:#55595E;text-decoration:none;">cmkcogit.com.br</a> &middot; São José do Rio Preto, SP
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
