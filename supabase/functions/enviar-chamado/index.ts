// =====================================================================
// Edge Function: enviar-chamado
// ---------------------------------------------------------------------
// Dispara o e-mail do chamado para o suporte da EWS.
//
// Segredos necessários (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY   chave da conta Resend que envia o e-mail
//   REMETENTE        ex.: "MecRoc Engenharia <chamados@mecroc.com.br>"
//
// O destinatário e a URL de confirmação saem da tabela `configuracoes`,
// para a MecRoc poder trocar sem mexer em código.
// =====================================================================

import { createClient } from 'jsr:@supabase/supabase-js@2';

const TIPOS: Record<string, string> = {
  ativacao: 'Ativação de plano',
  suspensao: 'Suspensão de plano',
  reativacao: 'Reativação de plano',
  transferencia: 'Transferência entre devices',
  alteracao_plano: 'Alteração de plano',
  cancelamento: 'Cancelamento de plano',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function fmt(d: string | null): string {
  if (!d) return '–';
  const p = String(d).slice(0, 10).split('-');
  return `${p[2]}/${p[1]}/${p[0]}`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });

  try {
    const { id_chamado } = await req.json();
    if (!id_chamado) return json({ erro: 'id_chamado não informado' }, 400);

    // Só quem está logado na MecRoc pode disparar o e-mail
    const auth = req.headers.get('Authorization') ?? '';
    const sbUser = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: auth } } },
    );
    const { data: { user } } = await sbUser.auth.getUser();
    if (!user) return json({ erro: 'não autenticado' }, 401);

    const sb = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    const { data: ch, error: e1 } = await sb
      .from('chamados').select('*').eq('id', id_chamado).single();
    if (e1 || !ch) return json({ erro: 'chamado não encontrado' }, 404);

    const { data: itens } = await sb
      .from('chamado_itens').select('*').eq('id_chamado', id_chamado).order('ordem');

    const { data: cfgs } = await sb.from('configuracoes').select('chave, valor');
    const cfg = (k: string, p = '') =>
      (cfgs ?? []).find((c) => c.chave === k)?.valor || p;

    const destino = cfg('email_suporte_ews');
    if (!destino) {
      return json({ erro: 'e-mail do suporte da EWS não configurado no sistema' }, 400);
    }

    const baseUrl = cfg('url_confirmacao',
      'https://controleanuidades.mecroc.com.br/confirmar.html');
    const link = `${baseUrl}?t=${ch.token}`;
    const tipo = TIPOS[ch.tipo] ?? ch.tipo;

    const temDestino = (itens ?? []).some((i) => i.imei_destino);
    const linhas = (itens ?? []).map((i) => `
      <tr>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0">
          <code>${esc(i.serial ?? '–')}</code></td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0">
          <code>${esc(i.imei ?? '–')}</code></td>
        ${temDestino ? `<td style="padding:8px 10px;border-bottom:1px solid #e2e8f0">
          <code>${esc(i.imei_destino ?? '–')}</code></td>` : ''}
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0">
          ${esc(i.local_nome ?? '–')}</td>
      </tr>`).join('');

    const html = `
<div style="font-family:Arial,Helvetica,sans-serif;color:#1A1A1A;max-width:640px;margin:0 auto">
  <div style="background:#1A1A1A;color:#fff;padding:20px 24px;border-bottom:3px solid #FD9600">
    <h1 style="margin:0;font-size:18px;font-weight:600">Chamado ${esc(ch.numero)} — ${esc(tipo)}</h1>
    <p style="margin:4px 0 0;font-size:13px;color:#cbd5e1">MecRoc Engenharia · Controle de anuidades</p>
  </div>
  <div style="background:#fff;padding:24px;border:1px solid #e2e8f0;border-top:none">
    <p style="margin:0 0 16px;font-size:14px">
      Prezados, segue solicitação registrada no sistema de controle da MecRoc.
      Pedimos que a execução seja confirmada pelo link ao final, informando a
      <strong>data real</strong> em que a operação foi feita.
    </p>

    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:18px">
      <tr><td style="padding:4px 0;color:#535353;width:150px">Tipo</td>
          <td style="padding:4px 0"><strong>${esc(tipo)}</strong></td></tr>
      <tr><td style="padding:4px 0;color:#535353">Solicitante</td>
          <td style="padding:4px 0">${esc(ch.solicitante_nome ?? '–')}</td></tr>
      <tr><td style="padding:4px 0;color:#535353">Data pretendida</td>
          <td style="padding:4px 0">${fmt(ch.data_solicitada)}</td></tr>
    </table>

    <div style="background:#F2F2F2;border-left:3px solid #E2B037;padding:12px 14px;
                margin-bottom:18px;font-size:14px;white-space:pre-wrap">${esc(ch.justificativa ?? '')}</div>

    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:24px">
      <thead><tr style="text-align:left">
        <th style="padding:8px 10px;border-bottom:2px solid #e2e8f0;font-size:11px;
                   text-transform:uppercase;color:#535353">Equipamento</th>
        <th style="padding:8px 10px;border-bottom:2px solid #e2e8f0;font-size:11px;
                   text-transform:uppercase;color:#535353">IMEI</th>
        ${temDestino ? `<th style="padding:8px 10px;border-bottom:2px solid #e2e8f0;font-size:11px;
                   text-transform:uppercase;color:#535353">Destino</th>` : ''}
        <th style="padding:8px 10px;border-bottom:2px solid #e2e8f0;font-size:11px;
                   text-transform:uppercase;color:#535353">Local</th>
      </tr></thead>
      <tbody>${linhas}</tbody>
    </table>

    <p style="text-align:center;margin:0 0 18px">
      <a href="${link}" style="display:inline-block;background:#2F6B4F;color:#fff;
         text-decoration:none;padding:13px 28px;border-radius:7px;font-weight:600;font-size:15px">
        Confirmar execução deste chamado</a>
    </p>
    <p style="font-size:12px;color:#535353;text-align:center;margin:0">
      Se o botão não funcionar, copie este endereço:<br>
      <span style="word-break:break-all">${esc(link)}</span>
    </p>
  </div>
  <p style="font-size:11px;color:#535353;text-align:center;margin:14px 0 0">
    MecRoc Engenharia LTDA · www.mecroc.com.br
  </p>
</div>`;

    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${Deno.env.get('RESEND_API_KEY')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: Deno.env.get('REMETENTE') ?? 'MecRoc Engenharia <onboarding@resend.dev>',
        to: destino.split(',').map((e: string) => e.trim()).filter(Boolean),
        reply_to: ch.solicitante_email ?? undefined,
        subject: `[MecRoc] Chamado ${ch.numero} — ${tipo}`,
        html,
      }),
    });

    if (!resp.ok) {
      const txt = await resp.text();
      return json({ erro: `Resend recusou o envio: ${txt}` }, 502);
    }

    await sb.from('chamados')
      .update({ email_enviado_em: new Date().toISOString() })
      .eq('id', id_chamado);

    return json({ ok: true, destino });
  } catch (e) {
    return json({ erro: String((e as Error).message ?? e) }, 500);
  }
});
