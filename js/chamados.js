/* ============================================================
   GeoControl – Chamados EWS
   ------------------------------------------------------------
   A EWS só executa ativação, suspensão, reativação ou
   transferência se houver chamado aberto aqui. Nada por
   WhatsApp ou telefone.

   Fluxo:
     1. A MecRoc abre o chamado e escolhe os equipamentos.
     2. O sistema gera número e token, e dispara o e-mail
        para o suporte da EWS pela Edge Function.
     3. A EWS abre o link do e-mail (sem senha), informa a
        DATA REAL de execução e confirma, ou recusa com motivo.
     4. A data volta para o plano e para o histórico.
============================================================ */
'use strict';

const TIPOS_CHAMADO = {
  ativacao:        { rotulo: 'Ativação de plano',          icone: 'fa-play',        cor: 'success' },
  suspensao:       { rotulo: 'Suspensão de plano',         icone: 'fa-pause',       cor: 'warning' },
  reativacao:      { rotulo: 'Reativação de plano',        icone: 'fa-rotate-right',cor: 'success' },
  transferencia:   { rotulo: 'Transferência entre devices',icone: 'fa-right-left',  cor: 'info'    },
  alteracao_plano: { rotulo: 'Alteração de plano',         icone: 'fa-sliders',     cor: 'info'    },
  cancelamento:    { rotulo: 'Cancelamento de plano',      icone: 'fa-ban',         cor: 'danger'  },
};

const STATUS_CHAMADO = {
  aberto:    { rotulo: 'Aberto',    cor: 'warning' },
  executado: { rotulo: 'Executado', cor: 'ativo'   },
  recusado:  { rotulo: 'Recusado',  cor: 'danger'  },
  cancelado: { rotulo: 'Cancelado', cor: 'inativo' },
};

let chamadoItensSelecionados = [];

function cfgValor(chave, padrao) {
  const l = (configs || []).find(c => c.chave === chave);
  return l && l.valor !== null && l.valor !== '' ? l.valor : padrao;
}

function linkChamado(token) {
  const base = location.origin + location.pathname.replace(/[^/]*$/, '');
  return `${base}confirmar.html?t=${token}`;
}

// ─── TABELA ──────────────────────────────────────────────────
function renderTabelaChamados() {
  const busca  = (document.getElementById('search-chamados')?.value || '').toLowerCase();
  const filtro = document.getElementById('filter-status-chamados')?.value || '';

  const dados = (chamados || []).filter(c => {
    const itens = chamadoItens.filter(i => i.id_chamado === c.id);
    const texto = [c.numero, c.justificativa, c.solicitante_nome,
                   ...itens.map(i => `${i.imei || ''} ${i.serial || ''}`)].join(' ').toLowerCase();
    return (!busca || texto.includes(busca)) && (!filtro || c.status === filtro);
  });

  // Painel de contagem
  const cont = { aberto: 0, executado: 0, recusado: 0, cancelado: 0 };
  (chamados || []).forEach(c => { if (cont[c.status] !== undefined) cont[c.status]++; });
  const elAb = document.getElementById('ch-cont-aberto');
  if (elAb) {
    elAb.textContent = cont.aberto;
    document.getElementById('ch-cont-executado').textContent = cont.executado;
    document.getElementById('ch-cont-recusado').textContent  = cont.recusado;
    document.getElementById('ch-cont-cancelado').textContent = cont.cancelado;
  }

  const tbody = document.getElementById('tbody-chamados');
  if (!tbody) return;

  tbody.innerHTML = dados.length ? dados.map(c => {
    const t = TIPOS_CHAMADO[c.tipo]   || { rotulo: c.tipo, icone: 'fa-file' };
    const s = STATUS_CHAMADO[c.status] || { rotulo: c.status, cor: 'inativo' };
    const itens = chamadoItens.filter(i => i.id_chamado === c.id);
    const resumo = itens.length === 1
      ? `<code>${itens[0].serial || itens[0].imei || '–'}</code>`
      : `${itens.length} equipamentos`;

    let btns = `<button class="btn btn-sm btn-primary btn-icon" title="Ver chamado"
                  onclick="verChamado('${c.id}')"><i class="fa-solid fa-eye"></i></button>`;
    if (c.status === 'aberto') {
      btns += `<button class="btn btn-sm btn-info btn-icon" title="Copiar link da EWS"
                 onclick="copiarLinkChamado('${c.id}')"><i class="fa-solid fa-link"></i></button>`;
      btns += `<button class="btn btn-sm btn-success btn-icon" title="Registrar resposta da EWS"
                 onclick="abrirRespostaManual('${c.id}')"><i class="fa-solid fa-check"></i></button>`;
      btns += `<button class="btn btn-sm btn-warning btn-icon" title="Cancelar chamado"
                 onclick="cancelarChamado('${c.id}')"><i class="fa-solid fa-xmark"></i></button>`;
    }

    const dataResp = c.data_execucao ? fmtData(c.data_execucao)
                   : (c.status === 'recusado' ? 'Recusado' : '<span style="color:#94a3b8">Aguardando</span>');

    return `<tr>
      <td><code>${c.numero}</code></td>
      <td><i class="fa-solid ${t.icone}"></i> ${t.rotulo}</td>
      <td>${resumo}</td>
      <td><span class="badge badge-${s.cor}">${s.rotulo}</span></td>
      <td>${fmtData(c.criado_em)}</td>
      <td>${dataResp}</td>
      <td>${c.solicitante_nome || '–'}</td>
      <td><div class="action-btns">${btns}</div></td>
    </tr>`;
  }).join('') : `<tr><td colspan="8"><p class="empty-state">
      <i class="fa-solid fa-headset"></i>Nenhum chamado aberto até agora.</p></td></tr>`;
}

// ─── ABERTURA ────────────────────────────────────────────────
function abrirModalChamado() {
  if (window.auth && !auth.podeEditar()) {
    return showToast('Seu perfil não permite abrir chamados.', 'error');
  }
  chamadoItensSelecionados = [];
  document.getElementById('form-chamado').reset();
  document.getElementById('chamado-data').value = hoje();
  atualizarCamposChamado();
  renderItensChamado();
  abrirModal('modal-chamado');
}

function atualizarCamposChamado() {
  const tipo = document.getElementById('chamado-tipo').value;
  // O device de destino só faz sentido numa transferência
  document.getElementById('grupo-destino').style.display =
    tipo === 'transferencia' ? '' : 'none';
  const dica = {
    ativacao:      'A EWS deve ativar o plano e informar a data real da ativação.',
    suspensao:     'A suspensão adia a próxima cobrança; o valor pago não se perde.',
    reativacao:    'A EWS deve reativar e informar a data real.',
    transferencia: 'Informe o device de origem e o de destino.',
    alteracao_plano:'Descreva na justificativa qual alteração é necessária.',
    cancelamento:  'Cancelamento definitivo do plano deste equipamento.',
  }[tipo] || '';
  document.getElementById('chamado-dica').textContent = dica;
  mostrarDestinatario();
}

/** Deixa claro, na hora de abrir, para quem o chamado vai. */
function mostrarDestinatario() {
  const el = document.getElementById('chamado-destinatario');
  if (!el) return;
  const para = cfgValor('email_suporte_ews', '');
  if (para) {
    el.innerHTML = `<i class="fa-solid fa-envelope" style="color:#64748b"></i> ` +
      `Será enviado para <strong>${para.split(',').map(e => e.trim()).join(', ')}</strong>. ` +
      `<a href="#" onclick="fecharModal('modal-chamado');abrirModalCiclo();return false;">Alterar</a>`;
    el.style.color = '#475569';
  } else {
    el.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ` +
      `Nenhum e-mail da EWS cadastrado, então o chamado será aberto mas não sai e-mail. ` +
      `<a href="#" onclick="fecharModal('modal-chamado');abrirModalCiclo();return false;">Cadastrar agora</a>`;
    el.style.color = '#b8651b';
  }
}

function popularSelectEquipChamado() {
  const sel = document.getElementById('chamado-equip');
  const atuais = new Set(chamadoItensSelecionados.map(i => i.id_plano || i.imei));
  const opts = (planos || [])
    .filter(p => !atuais.has(p.id))
    .map(p => {
      const inst = instalacoes.find(i => i.id_plano === p.id);
      const loc  = inst ? locais.find(l => l.id === inst.id_local) : null;
      const cli  = loc ? clientes.find(c => c.id === loc.id_cliente) : null;
      const rot  = [p.serial_atual || p.codigo_plano, p.imei, loc && loc.nome]
                     .filter(Boolean).join(' · ');
      return `<option value="${p.id}" data-local="${loc ? loc.nome : ''}"
                data-cliente="${cli ? cli.nome : ''}">${rot}</option>`;
    }).join('');
  sel.innerHTML = `<option value="">Selecione um equipamento...</option>${opts}`;
}

function adicionarItemChamado() {
  const sel = document.getElementById('chamado-equip');
  const id = sel.value;
  if (!id) return showToast('Escolha um equipamento.', 'error');
  const p = planos.find(x => x.id === id);
  if (!p) return;
  const op = sel.options[sel.selectedIndex];

  chamadoItensSelecionados.push({
    id_plano:     p.id,
    imei:         p.imei || null,
    serial:       p.serial_atual || p.codigo_plano,
    imei_destino: document.getElementById('chamado-destino').value.trim() || null,
    local_nome:   op.dataset.local   || null,
    cliente_nome: op.dataset.cliente || null,
  });
  document.getElementById('chamado-destino').value = '';
  renderItensChamado();
}

function removerItemChamado(i) {
  chamadoItensSelecionados.splice(i, 1);
  renderItensChamado();
}

function renderItensChamado() {
  popularSelectEquipChamado();
  const box = document.getElementById('chamado-itens');
  if (!chamadoItensSelecionados.length) {
    box.innerHTML = '<p class="empty-state" style="padding:12px">Nenhum equipamento adicionado ainda.</p>';
    return;
  }
  box.innerHTML = `<table class="data-table"><thead><tr>
      <th>Equipamento</th><th>IMEI</th><th>Destino</th><th>Local</th><th></th>
    </tr></thead><tbody>${chamadoItensSelecionados.map((it, i) => `<tr>
      <td><code>${it.serial || '–'}</code></td>
      <td>${it.imei || '–'}</td>
      <td>${it.imei_destino ? `<code>${it.imei_destino}</code>` : '–'}</td>
      <td>${it.local_nome || '–'}</td>
      <td><button class="btn btn-sm btn-danger btn-icon" title="Remover"
            onclick="removerItemChamado(${i})"><i class="fa-solid fa-trash"></i></button></td>
    </tr>`).join('')}</tbody></table>`;
}

async function salvarChamado() {
  const tipo = document.getElementById('chamado-tipo').value;
  const just = document.getElementById('chamado-justificativa').value.trim();
  const data = document.getElementById('chamado-data').value;

  if (!chamadoItensSelecionados.length) {
    return showToast('Adicione pelo menos um equipamento ao chamado.', 'error');
  }
  if (!just) {
    return showToast('Escreva a justificativa — é o que a EWS vai ler.', 'error');
  }
  if (tipo === 'transferencia' && chamadoItensSelecionados.some(i => !i.imei_destino)) {
    return showToast('Na transferência, todo equipamento precisa de um device de destino.', 'error');
  }

  const u = window.usuarioAtual || {};
  const btn = document.getElementById('btn-salvar-chamado');
  btn.disabled = true;

  try {
    const novo = await db.abrirChamado({
      tipo,
      justificativa:     just,
      data_solicitada:   data || null,
      solicitante_id:    u.id || null,
      solicitante_nome:  u.nome || u.email || null,
      solicitante_email: u.email || null,
    }, chamadoItensSelecionados);

    fecharModal('modal-chamado');
    await dbCarregar();
    renderTabelaChamados();

    // Dispara o e-mail. Se falhar, o chamado continua válido e o
    // link pode ser copiado à mão — não se perde o registro.
    const env = await db.enviarEmailChamado(novo.id);
    if (env && env.erro) {
      showToast(`Chamado ${novo.numero} aberto, mas o e-mail não saiu: ${env.erro}`, 'error');
    } else {
      showToast(`Chamado ${novo.numero} aberto e enviado à EWS.`);
    }
    verChamado(novo.id);
  } catch (e) {
    // o erro já foi mostrado em db.js
  } finally {
    btn.disabled = false;
  }
}

// ─── DETALHE ─────────────────────────────────────────────────
function verChamado(id) {
  const c = chamados.find(x => x.id === id);
  if (!c) return;
  const t = TIPOS_CHAMADO[c.tipo]    || { rotulo: c.tipo };
  const s = STATUS_CHAMADO[c.status] || { rotulo: c.status, cor: 'inativo' };
  const itens = chamadoItens.filter(i => i.id_chamado === c.id)
                            .sort((a, b) => (a.ordem || 0) - (b.ordem || 0));

  document.getElementById('ver-chamado-titulo').textContent = `Chamado ${c.numero}`;
  document.getElementById('ver-chamado-corpo').innerHTML = `
    <div class="form-grid">
      <div class="form-group"><label>Tipo</label><p>${t.rotulo}</p></div>
      <div class="form-group"><label>Situação</label>
        <p><span class="badge badge-${s.cor}">${s.rotulo}</span></p></div>
      <div class="form-group"><label>Aberto em</label><p>${fmtData(c.criado_em)}</p></div>
      <div class="form-group"><label>Solicitante</label><p>${c.solicitante_nome || '–'}</p></div>
      <div class="form-group"><label>Data pedida</label><p>${c.data_solicitada ? fmtData(c.data_solicitada) : '–'}</p></div>
      <div class="form-group"><label>Data executada pela EWS</label>
        <p>${c.data_execucao ? `<strong>${fmtData(c.data_execucao)}</strong>` : '–'}</p></div>
    </div>
    <div class="form-group full"><label>Justificativa</label><p>${c.justificativa || '–'}</p></div>
    ${c.motivo_recusa ? `<div class="form-group full"><label>Motivo da recusa</label>
       <p style="color:#9b2c2c">${c.motivo_recusa}</p></div>` : ''}
    ${c.executado_por ? `<div class="form-group full"><label>Respondido por (EWS)</label>
       <p>${c.executado_por}</p></div>` : ''}
    <div class="form-group full"><label>Equipamentos</label>
      <table class="data-table"><thead><tr>
        <th>Equipamento</th><th>IMEI</th><th>Destino</th><th>Local</th><th>Cliente</th>
      </tr></thead><tbody>${itens.map(i => `<tr>
        <td><code>${i.serial || '–'}</code></td>
        <td>${i.imei || '–'}</td>
        <td>${i.imei_destino ? `<code>${i.imei_destino}</code>` : '–'}</td>
        <td>${i.local_nome || '–'}</td>
        <td>${i.cliente_nome || '–'}</td>
      </tr>`).join('')}</tbody></table>
    </div>
    ${c.status === 'aberto' ? `<div class="form-group full">
      <label>Link de confirmação da EWS</label>
      <div style="display:flex;gap:8px">
        <input type="text" readonly value="${linkChamado(c.token)}" id="ver-chamado-link" />
        <button class="btn btn-secondary" onclick="copiarLinkChamado('${c.id}')">
          <i class="fa-solid fa-copy"></i> Copiar</button>
      </div>
      <small style="color:#64748b">Abre sem senha e só dá acesso a este chamado.</small>
    </div>` : ''}`;
  abrirModal('modal-ver-chamado');
}

function copiarLinkChamado(id) {
  const c = chamados.find(x => x.id === id);
  if (!c) return;
  const url = linkChamado(c.token);
  navigator.clipboard.writeText(url)
    .then(() => showToast('Link copiado.'))
    .catch(() => window.prompt('Copie o link:', url));
}

// ─── RESPOSTA REGISTRADA PELA MECROC (retroativa) ────────────
function abrirRespostaManual(id) {
  const c = chamados.find(x => x.id === id);
  if (!c) return;
  document.getElementById('resp-chamado-id').value = id;
  document.getElementById('resp-chamado-numero').value = c.numero;
  document.getElementById('resp-chamado-data').value = hoje();
  document.getElementById('resp-chamado-quem').value = '';
  document.getElementById('resp-chamado-motivo').value = '';
  document.getElementById('resp-chamado-acao').value = 'executado';
  alternarCamposResposta();
  abrirModal('modal-resposta-chamado');
}

function alternarCamposResposta() {
  const acao = document.getElementById('resp-chamado-acao').value;
  document.getElementById('grupo-resp-data').style.display   = acao === 'executado' ? '' : 'none';
  document.getElementById('grupo-resp-motivo').style.display = acao === 'recusado'  ? '' : 'none';
}

async function salvarRespostaManual() {
  const id    = document.getElementById('resp-chamado-id').value;
  const acao  = document.getElementById('resp-chamado-acao').value;
  const data  = document.getElementById('resp-chamado-data').value;
  const quem  = document.getElementById('resp-chamado-quem').value.trim();
  const motivo= document.getElementById('resp-chamado-motivo').value.trim();

  if (!quem) return showToast('Diga quem da EWS respondeu.', 'error');
  if (acao === 'executado' && !data) return showToast('Informe a data real da execução.', 'error');
  if (acao === 'recusado'  && !motivo) return showToast('Informe o motivo da recusa.', 'error');

  const dados = acao === 'executado'
    ? { status: 'executado', data_execucao: data, executado_por: quem,
        respondido_em: new Date().toISOString() }
    : { status: 'recusado', motivo_recusa: motivo, executado_por: quem,
        respondido_em: new Date().toISOString() };

  try {
    await db.atualizarChamado(id, dados);
    if (acao === 'executado') await aplicarChamadoNoPlano(id, data);
    fecharModal('modal-resposta-chamado');
    await dbCarregar();
    renderTabelaChamados();
    showToast('Resposta da EWS registrada.');
  } catch (e) { /* erro já mostrado */ }
}

/**
 * Leva a data real confirmada pela EWS para o plano e para o histórico.
 * É aqui que o chamado deixa de ser papel e vira dado.
 */
async function aplicarChamadoNoPlano(idChamado, dataExec) {
  const c = chamados.find(x => x.id === idChamado);
  if (!c) return;
  const itens = chamadoItens.filter(i => i.id_chamado === idChamado);

  for (const it of itens) {
    const p = planos.find(x => x.id === it.id_plano);
    if (!p) continue;
    const novo = { ...p };

    if (c.tipo === 'ativacao') {
      novo.status = 'ativo';
      novo.data_ativacao = dataExec;
      // Equipamento novo: o ano grátis começa a contar agora
      if ((p.origem || 'instalado') === 'estoque') {
        const d = new Date(dataExec + 'T00:00:00Z');
        d.setUTCFullYear(d.getUTCFullYear() + 1);
        novo.fim_ano_gratis = d.toISOString().slice(0, 10);
      }
    } else if (c.tipo === 'suspensao') {
      novo.status = 'suspenso';
    } else if (c.tipo === 'reativacao') {
      novo.status = 'ativo';
    } else if (c.tipo === 'cancelamento') {
      novo.status = 'inativo';
    } else if (c.tipo === 'transferencia' && it.imei_destino) {
      novo.imei = it.imei_destino;
    }

    await db.salvarPlano(novo);
    await db.salvarEvento({
      id: gerarId(),
      id_local: null, id_instalacao: null,
      tipo_evento: c.tipo === 'ativacao'  ? 'ativacao_plano'
                 : c.tipo === 'suspensao' ? 'suspensao_plano'
                 : c.tipo === 'reativacao'? 'reativacao_plano'
                 : c.tipo === 'transferencia' ? 'transferencia_plano' : 'observacao',
      descricao: `Chamado ${c.numero} executado pela EWS. ${c.justificativa || ''}`.trim(),
      serial: it.serial || null,
      data_evento: dataExec,
      responsavel: c.executado_por || 'EWS',
    });
  }
}

async function cancelarChamado(id) {
  const c = chamados.find(x => x.id === id);
  if (!c) return;
  if (!confirm(`Cancelar o chamado ${c.numero}? A EWS não poderá mais confirmá-lo pelo link.`)) return;
  try {
    await db.atualizarChamado(id, { status: 'cancelado', respondido_em: new Date().toISOString() });
    await dbCarregar();
    renderTabelaChamados();
    showToast('Chamado cancelado.');
  } catch (e) { /* erro já mostrado */ }
}

window.renderTabelaChamados  = renderTabelaChamados;
window.abrirModalChamado     = abrirModalChamado;
window.atualizarCamposChamado= atualizarCamposChamado;
window.adicionarItemChamado  = adicionarItemChamado;
window.removerItemChamado    = removerItemChamado;
window.salvarChamado         = salvarChamado;
window.verChamado            = verChamado;
window.copiarLinkChamado     = copiarLinkChamado;
window.abrirRespostaManual   = abrirRespostaManual;
window.alternarCamposResposta= alternarCamposResposta;
window.mostrarDestinatario  = mostrarDestinatario;
window.salvarRespostaManual  = salvarRespostaManual;
window.cancelarChamado       = cancelarChamado;
