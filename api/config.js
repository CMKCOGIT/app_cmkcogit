// GET /config.js  (vercel.json reescreve /config.js -> /api/config)
// Entrega ao navegador SÓ as configurações públicas: URL do Supabase e a chave
// "anon" (feita para ficar no navegador; a segurança é o RLS do banco).
// A service_role e o token do Mercado Pago NUNCA saem do servidor.

export default function handler(req, res) {
  const env = process.env;
  const config = {
    supabaseUrl: env.SUPABASE_URL || '',
    supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
    siteUrl: (env.SITE_URL || 'https://www.cmkcogit.com.br').replace(/\/+$/, ''),
    // Site key (PÚBLICA) do widget Cloudflare Turnstile. O Supabase Auth está com CAPTCHA
    // ligado e recusa login/cadastro/recuperação de senha sem token (ver public/js/captcha.js).
    // A Secret key fica só no painel do Supabase.
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
    // Public Key (PÚBLICA) do Mercado Pago: liga o pagamento dentro da plataforma (pagar.html,
    // Payment Brick). Vazia: o pagamento continua pelo site do Mercado Pago (Checkout Pro).
    // O Access Token (MP_ACCESS_TOKEN) nunca sai do servidor.
    mpPublicKey: /^(APP_USR|TEST)-[\w-]{8,}$/.test(env.MP_PUBLIC_KEY || '') ? env.MP_PUBLIC_KEY : '',
    // número comercial único da CMK Cogit: (17) 3198-3769. Fixo no código de propósito,
    // para nenhuma variável de ambiente antiga trocar o número de atendimento.
    whatsapp: '551731983769'
  };
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  // CDN da Vercel guarda por 1 dia e serve a cópia antiga enquanto renova (sem partida a frio para quem visita);
  // trocar variável exige deploy, que limpa o cache
  res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=86400, stale-while-revalidate=604800');
  res.end('window.COGIT_CONFIG = Object.freeze(' + JSON.stringify(config) + ');\n');
}
