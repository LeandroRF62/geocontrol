/**
 * GeoControl – Camada de dados (Supabase)
 * 
 * Substitui o localStorage por chamadas ao Supabase.
 * O resto do app.js não precisa saber de SQL — usa só estas funções.
 */

// ── Configuração ─────────────────────────────────────────────
// Preencha com os valores do seu projeto Supabase:
//   Project Settings → API → Project URL e anon public key
const SUPABASE_URL = '__SUPABASE_URL__';
const SUPABASE_KEY = '__SUPABASE_ANON_KEY__';

// Inicialização defensiva: falha com mensagem clara em vez de quebrar o app
let _sb = null;
let _dbErro = null;

(function initSupabase(){
  if (typeof supabase === 'undefined' || !supabase.createClient) {
    _dbErro = 'A biblioteca do Supabase não carregou. Verifique sua conexão com a internet.';
    console.error('[GeoControl]', _dbErro);
    return;
  }
  if (SUPABASE_URL.includes('__') || SUPABASE_KEY.includes('__')) {
    _dbErro = 'Credenciais do Supabase não foram configuradas. Verifique os Secrets do GitHub (SUPABASE_URL e SUPABASE_ANON_KEY) e rode o workflow novamente.';
    console.error('[GeoControl]', _dbErro);
    return;
  }
  try {
    _sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    console.log('[GeoControl] Supabase conectado:', SUPABASE_URL);
  } catch (e) {
    _dbErro = 'Erro ao inicializar o Supabase: ' + e.message;
    console.error('[GeoControl]', _dbErro);
  }
})();

function _checkDb(){
  if (_dbErro) throw new Error(_dbErro);
  if (!_sb) throw new Error('Supabase não inicializado.');
}

// ── AUTENTICAÇÃO ─────────────────────────────────────────────
// usuarioAtual guarda { id, email, nome, nivel } depois do login.
let usuarioAtual = null;

const auth = {
  async entrar(email, senha) {
    _checkDb();
    const { data, error } = await _sb.auth.signInWithPassword({ email, password: senha });
    if (error) throw error;
    await auth.carregarPerfil();
    return data.user;
  },

  async sair() {
    _checkDb();
    await _sb.auth.signOut();
    usuarioAtual = null;
  },

  // Busca o perfil (nome e nível) do usuário logado
  async carregarPerfil() {
    _checkDb();
    const { data: { user } } = await _sb.auth.getUser();
    if (!user) { usuarioAtual = null; return null; }

    const { data: perfil, error } = await _sb
      .from('perfis').select('*').eq('id', user.id).single();

    if (error) {
      // Sem perfil o app não sabe o que liberar; trata como visualizador.
      console.warn('[GeoControl] Perfil não encontrado, assumindo visualizador:', error.message);
      usuarioAtual = { id: user.id, email: user.email,
                       nome: user.email.split('@')[0], nivel: 'visualizador' };
    } else {
      usuarioAtual = { id: user.id, email: user.email,
                       nome: perfil.nome || user.email.split('@')[0],
                       nivel: perfil.nivel || 'visualizador' };
    }
    window.usuarioAtual = usuarioAtual;
    return usuarioAtual;
  },

  // Existe sessão salva? (mantém o login entre visitas)
  async sessaoAtiva() {
    _checkDb();
    const { data: { session } } = await _sb.auth.getSession();
    if (!session) return false;
    await auth.carregarPerfil();
    return true;
  },

  async redefinirSenha(email) {
    _checkDb();
    const { error } = await _sb.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname
    });
    if (error) throw error;
  },

  // Helpers de permissão — a checagem real também está no banco (RLS)
  podeEditar()  { return ['admin','editor'].includes(usuarioAtual?.nivel); },
  podeExcluir() { return usuarioAtual?.nivel === 'admin'; },
  ehAdmin()     { return usuarioAtual?.nivel === 'admin'; },
};

// ── Estado em memória (espelho dos dados) ────────────────────
// As variáveis globais do app.js continuam existindo.
// db.carregar() as preenche; db.salvar() empurra mudanças.

// ── CARREGAR todos os dados ───────────────────────────────────
async function dbCarregar() {
  _checkDb();
  const res = await Promise.all([
    _sb.from('clientes').select('*').order('nome'),
    _sb.from('equipamentos').select('*').order('serial'),
    _sb.from('planos').select('*').order('codigo_plano'),
    _sb.from('locais').select('*').order('nome'),
    _sb.from('instalacoes').select('*'),
    _sb.from('eventos').select('*').order('data_evento', { ascending: false }),
    _sb.from('configuracoes').select('*'),
    _sb.from('chamados').select('*').order('criado_em', { ascending: false }),
    _sb.from('chamado_itens').select('*'),
  ]);

  // Se alguma consulta falhou, mostra o erro real (ex.: tabela não existe, RLS bloqueando)
  const falha = res.find(r => r.error);
  if (falha) throw new Error(falha.error.message);

  const [{ data: cls }, { data: eqs }, { data: pls },
         { data: lcs }, { data: ins }, { data: evs },
         { data: cfg }, { data: chs }, { data: cits }] = res;

  // Mapeia de volta para os nomes que o app usa
  clientes      = cls || [];
  equipCadastro = (eqs || []).map(e => ({ ...e }));
  planos        = pls || [];
  locais        = lcs || [];
  instalacoes   = ins || [];
  eventos       = evs || [];
  configs       = cfg  || [];
  chamados      = chs  || [];
  chamadoItens  = cits || [];

  // A política de ciclo vem do banco, não fica travada no código
  if (window.aplicarConfigCiclo) aplicarConfigCiclo(configs);
}

// Chaves estrangeiras: '' precisa virar null antes de ir ao Postgres.
// Vale para toda gravação, não só na importação — ex.: eventos de plano
// gravam id_local:'' e id_instalacao:''.
const _FKS = ['id_cliente', 'id_local', 'id_plano', 'id_instalacao'];
function _normalizarFks(registro) {
  const out = { ...registro };
  for (const fk of _FKS) {
    // Só mexe em chaves que o registro já possui — adicionar uma coluna
    // que a tabela não tem faz o Supabase recusar o INSERT.
    if (fk in out && out[fk] === '') out[fk] = null;
  }
  return out;
}

// ── UPSERT genérico ──────────────────────────────────────────
async function dbUpsert(tabela, registro) {
  _checkDb();
  const { error } = await _sb.from(tabela).upsert(_normalizarFks(registro), { onConflict: 'id' });
  if (error) { showToast(`Erro ao salvar: ${error.message}`, 'error'); throw error; }
}

// ── DELETE genérico ──────────────────────────────────────────
async function dbDelete(tabela, id) {
  _checkDb();
  const { error } = await _sb.from(tabela).delete().eq('id', id);
  if (error) { showToast(`Erro ao excluir: ${error.message}`, 'error'); throw error; }
}

// ── DELETE por campo ─────────────────────────────────────────
async function dbDeleteWhere(tabela, campo, valor) {
  _checkDb();
  const { error } = await _sb.from(tabela).delete().eq(campo, valor);
  if (error) { showToast(`Erro ao excluir: ${error.message}`, 'error'); throw error; }
}

// ── Helpers por entidade ─────────────────────────────────────

// CLIENTES
const db = {
  async salvarCliente(dados) {
    await dbUpsert('clientes', dados);
  },
  async excluirCliente(id) {
    await dbDelete('clientes', id);
  },

  // EQUIPAMENTOS
  async salvarEquipamento(dados) {
    await dbUpsert('equipamentos', dados);
  },
  async excluirEquipamento(id) {
    await dbDelete('equipamentos', id);
  },

  // PLANOS
  async salvarPlano(dados) {
    await dbUpsert('planos', dados);
  },
  async excluirPlano(id) {
    await dbDelete('planos', id);
  },

  // LOCAIS
  async salvarLocal(dados) {
    await dbUpsert('locais', dados);
  },
  async excluirLocal(id) {
    // Exclui instalações e eventos vinculados em cascata
    const ids = instalacoes.filter(i => i.id_local === id).map(i => i.id);
    for (const iid of ids) {
      await dbDeleteWhere('eventos', 'id_instalacao', iid);
      await dbDelete('instalacoes', iid);
    }
    await dbDeleteWhere('eventos', 'id_local', id);
    await dbDelete('locais', id);
  },

  // INSTALAÇÕES
  async salvarInstalacao(dados) {
    await dbUpsert('instalacoes', dados);
  },
  async excluirInstalacao(id) {
    await dbDeleteWhere('eventos', 'id_instalacao', id);
    await dbDelete('instalacoes', id);
  },

  // EVENTOS
  async salvarEvento(dados) {
    await dbUpsert('eventos', dados);
  },

  // CONFIGURAÇÕES
  async salvarConfig(chave, valor) {
    _checkDb();
    const { error } = await _sb.from('configuracoes')
      .upsert({ chave, valor, atualizado_em: new Date().toISOString() }, { onConflict: 'chave' });
    if (error) { showToast(`Erro ao salvar configuração: ${error.message}`, 'error'); throw error; }
  },

  // Substitui todo o controle de planos pela base conferida.
  // Solta os vínculos antes, senão a FK de instalacoes barra o delete,
  // e reconecta pelo serial depois.
  async substituirPlanos(lista) {
    _checkDb();

    const { error: e0 } = await _sb.from('instalacoes')
      .update({ id_plano: null }).not('id_plano', 'is', null);
    if (e0) { showToast(`Erro ao soltar vínculos: ${e0.message}`, 'error'); throw e0; }

    const { error: e1 } = await _sb.from('planos').delete().neq('id', 'noop');
    if (e1) { showToast(`Erro ao limpar planos: ${e1.message}`, 'error'); throw e1; }

    // Em lotes, para não estourar o limite da requisição
    const LOTE = 100;
    for (let i = 0; i < lista.length; i += LOTE) {
      const { error } = await _sb.from('planos').insert(lista.slice(i, i + LOTE));
      if (error) {
        showToast(`Erro no lote ${i / LOTE + 1}: ${error.message}`, 'error');
        throw error;
      }
    }

    // Reconecta as instalações pelo serial do equipamento
    const { data: pls } = await _sb.from('planos').select('id, serial_atual');
    const porSerial = {};
    (pls || []).forEach(p => { if (p.serial_atual) porSerial[p.serial_atual] = p.id; });

    const { data: ins } = await _sb.from('instalacoes').select('id, serial');
    let religados = 0;
    for (const i of (ins || [])) {
      const idp = porSerial[i.serial];
      if (!idp) continue;
      const { error } = await _sb.from('instalacoes').update({ id_plano: idp }).eq('id', i.id);
      if (!error) religados++;
    }

    return { total: lista.length, religados };
  },

  // CHAMADOS
  // O número e o token são gerados pelo banco, por isso o insert devolve a linha.
  async abrirChamado(cabecalho, itens) {
    _checkDb();
    const { data, error } = await _sb.from('chamados').insert(cabecalho).select().single();
    if (error) { showToast(`Erro ao abrir chamado: ${error.message}`, 'error'); throw error; }

    if (itens && itens.length) {
      const linhas = itens.map((it, i) => ({ ...it, id_chamado: data.id, ordem: i }));
      const { error: e2 } = await _sb.from('chamado_itens').insert(linhas);
      if (e2) {
        // Sem os itens o chamado não diz nada à EWS: desfaz para não deixar lixo
        await _sb.from('chamados').delete().eq('id', data.id);
        showToast(`Erro ao gravar os equipamentos do chamado: ${e2.message}`, 'error');
        throw e2;
      }
    }
    return data;
  },

  async atualizarChamado(id, dados) {
    _checkDb();
    const { error } = await _sb.from('chamados').update(dados).eq('id', id);
    if (error) { showToast(`Erro ao atualizar chamado: ${error.message}`, 'error'); throw error; }
  },

  async excluirChamado(id) {
    await dbDelete('chamados', id);
  },

  // Dispara o e-mail para a EWS pela Edge Function.
  // Devolve { ok } ou { erro } — quem chama decide o que mostrar.
  async enviarEmailChamado(idChamado) {
    _checkDb();
    try {
      const { data, error } = await _sb.functions.invoke('enviar-chamado', {
        body: { id_chamado: idChamado },
      });
      if (error) {
        // O cliente do Supabase devolve só "non-2xx status code" e descarta
        // o corpo. O motivo real está na resposta, e é ele que interessa:
        // "e-mail do suporte da EWS não configurado", o que o Resend recusou, etc.
        try {
          const corpo = await error.context.json();
          if (corpo && corpo.erro) return { erro: corpo.erro };
        } catch (_) { /* resposta sem JSON: fica a mensagem genérica */ }
        return { erro: error.message };
      }
      return data || { ok: true };
    } catch (e) {
      return { erro: e.message };
    }
  },

  // BATCH (para importarJSON)
  async importarTudo({ clientes: cls, equipCadastro: eqs, planos: pls, locais: lcs, instalacoes: ins, eventos: evs }) {
    _checkDb();

    // O app usa '' para "sem vínculo", mas no Postgres uma chave estrangeira
    // só aceita null. Reaproveita o normalizador global, que mexe apenas
    // nas chaves presentes no registro.
    const limpar = (registros) => (registros || []).map(_normalizarFks);

    // Apaga tudo antes de reimportar
    await _sb.from('eventos').delete().neq('id', 'noop');
    await _sb.from('instalacoes').delete().neq('id', 'noop');
    await _sb.from('locais').delete().neq('id', 'noop');
    await _sb.from('planos').delete().neq('id', 'noop');
    await _sb.from('equipamentos').delete().neq('id', 'noop');
    await _sb.from('clientes').delete().neq('id', 'noop');

    // Insere em ordem de dependência e reporta erro por tabela.
    // Sem isto, um erro (ex.: coluna inexistente) passaria despercebido
    // e a tabela ficaria vazia sem nenhum aviso.
    const passos = [
      ['clientes',     limpar(cls)],
      ['equipamentos', limpar(eqs).map(e => ({ id: e.id, serial: e.serial, tipo: e.tipo, modelo: e.modelo, observacoes: e.observacoes || '' }))],
      ['planos',       limpar(pls)],
      ['locais',       limpar(lcs)],
      ['instalacoes',  limpar(ins)],
      ['eventos',      limpar(evs)],
    ];

    for (const [tabela, registros] of passos) {
      if (!registros?.length) continue;
      const { error } = await _sb.from(tabela).insert(registros);
      if (error) {
        throw new Error(`Falha ao importar "${tabela}" (${registros.length} registros): ${error.message}`);
      }
      console.log(`[GeoControl] ${tabela}: ${registros.length} registros importados`);
    }
  },

  async limparTudo() {
    _checkDb();
    await _sb.from('eventos').delete().neq('id', 'noop');
    await _sb.from('instalacoes').delete().neq('id', 'noop');
    await _sb.from('locais').delete().neq('id', 'noop');
    await _sb.from('planos').delete().neq('id', 'noop');
    await _sb.from('equipamentos').delete().neq('id', 'noop');
    await _sb.from('clientes').delete().neq('id', 'noop');
  },
};

// ── Exporta explicitamente no escopo global ──────────────────
// `const` no topo de um script não vira propriedade de window,
// então declaramos aqui para garantir que app.js enxergue tudo.
window.db           = db;
window.auth         = auth;
window.dbCarregar   = dbCarregar;
window.dbUpsert     = dbUpsert;
window.dbDelete     = dbDelete;
window.usuarioAtual = usuarioAtual;
