/* ============================================================
   GeoControl – Motor do ciclo de anuidades EWS
   ------------------------------------------------------------
   Regra acertada (16/12/2026):

   • Equipamento JÁ INSTALADO
     A anuidade corrente vai até a data já paga (pago_ate).
     Dali até a data de alinhamento cobra-se proporcional (a ponte).
     Depois disso, ano cheio todo dia 1º de janeiro.

   • Equipamento NOVO EM ESTOQUE
     Vem com 12 meses de anuidade grátis, contados da ATIVAÇÃO.
     Projeta-se um ano à frente da ativação (fim do ano grátis).
     Do fim do ano grátis até a data de alinhamento cobra-se
     proporcional. Depois, ano cheio.

   • Princípio: nunca cortar o ano grátis para trás; sempre
     fazer a ponte para a frente.

   A data de alinhamento é configurável (anual 31/12 ou
   semestral 30/06 e 31/12) para não travar o código numa
   regra só enquanto a MecRoc fecha isso com a EWS.
============================================================ */
'use strict';

// Configuração padrão. Sobrescrita pelo que vier da tabela `configuracoes`.
let cicloConfig = {
  ciclo_tipo:         'anual',
  valor_anuidade_usd: 308.00,
  meses_gratis_novo:  12,
};

function aplicarConfigCiclo(linhas) {
  (linhas || []).forEach(l => {
    if (l.chave === 'ciclo_tipo')         cicloConfig.ciclo_tipo = l.valor || 'anual';
    if (l.chave === 'valor_anuidade_usd') cicloConfig.valor_anuidade_usd = parseFloat(l.valor) || 308;
    if (l.chave === 'meses_gratis_novo')  cicloConfig.meses_gratis_novo = parseInt(l.valor, 10) || 12;
  });
}

// ─── Utilitários de data (sem fuso, trabalhando em UTC) ──────
function _d(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  const [a, m, d] = String(v).slice(0, 10).split('-').map(Number);
  if (!a || !m || !d) return null;
  return new Date(Date.UTC(a, m - 1, d));
}

function _iso(dt) {
  return dt ? dt.toISOString().slice(0, 10) : null;
}

function _dias(de, ate) {
  if (!de || !ate) return null;
  return Math.round((ate - de) / 86400000);
}

function _somaMeses(dt, n) {
  if (!dt) return null;
  const r = new Date(dt.getTime());
  const diaOrig = r.getUTCDate();
  r.setUTCMonth(r.getUTCMonth() + n);
  // 29/02 + 12 meses não existe em ano comum: recua para o último dia do mês
  if (r.getUTCDate() !== diaOrig) r.setUTCDate(0);
  return r;
}

/**
 * Primeira data de alinhamento ESTRITAMENTE posterior a dataBase.
 * anual     → 31/12
 * semestral → 30/06 e 31/12
 */
function proximoAlinhamento(dataBase, tipo) {
  const base = _d(dataBase);
  if (!base) return null;
  const t = tipo || cicloConfig.ciclo_tipo;
  const ano = base.getUTCFullYear();

  const candidatos = t === 'semestral'
    ? [new Date(Date.UTC(ano, 5, 30)), new Date(Date.UTC(ano, 11, 31)),
       new Date(Date.UTC(ano + 1, 5, 30)), new Date(Date.UTC(ano + 1, 11, 31))]
    : [new Date(Date.UTC(ano, 11, 31)), new Date(Date.UTC(ano + 1, 11, 31))];

  return candidatos.find(c => c > base) || null;
}

/**
 * Calcula a situação de ciclo de um plano.
 * Devolve sempre o mesmo formato, para a tabela e os relatórios.
 */
function calcularCiclo(plano, cfg) {
  const c = cfg || cicloConfig;
  const valorAno = parseFloat(plano.valor_anual_usd) || c.valor_anuidade_usd;
  const origem = plano.origem || 'instalado';

  const out = {
    origem,
    situacao:        'indefinida', // estoque | gratis | ponte | anual | indefinida
    inicioCobranca:  null,  // quando a MecRoc passa a pagar
    fimAnoGratis:    null,
    alinhamento:     null,  // data em que o ciclo passa a bater com os demais
    diasPonte:       null,
    valorPonte:      null,  // US$ proporcional até o alinhamento
    valorAnual:      valorAno,
    proximaCobranca: null,
    rotulo:          '–',
  };

  // ── De quando começa a contar a cobrança ───────────────────
  // Precedência, da mais forte para a mais fraca:
  //   1. fim do ano grátis, se houver (os "Prepaid" da EWS), mesmo
  //      em equipamento já instalado;
  //   2. data já paga, mesmo em equipamento de estoque: se a EWS
  //      está cobrando, o custo tem de aparecer, ainda que a
  //      cobrança seja indevida e esteja marcada para questionar;
  //   3. equipamento novo ativado: um ano a partir da ativação.
  const pago = plano.pago_ate || plano.data_vencimento_ews;

  if (plano.fim_ano_gratis) {
    out.fimAnoGratis = _iso(_d(plano.fim_ano_gratis));
    out.inicioCobranca = out.fimAnoGratis;
  } else if (pago) {
    out.inicioCobranca = _iso(_d(pago));
  } else if (origem === 'estoque' && plano.data_ativacao) {
    const fim = _somaMeses(_d(plano.data_ativacao), c.meses_gratis_novo);
    out.fimAnoGratis = _iso(fim);
    out.inicioCobranca = _iso(fim);
  } else if (origem === 'estoque') {
    out.situacao = 'estoque';
    out.valorPonte = 0;
    out.rotulo = 'Em estoque, sem custo até a ativação';
    return out;
  }

  if (!out.inicioCobranca) {
    // Instalado, mas sem nenhuma data de cobrança conhecida: é o caso
    // dos que não constam na fatura da EWS (retirados, descontinuados,
    // em manutenção ou sem plano contratado). Não é erro de cadastro.
    out.situacao = 'sem_cobranca';
    out.valorPonte = 0;
    out.rotulo = 'Sem cobrança conhecida. Não consta na fatura da EWS.';
    return out;
  }

  // ── Ponte proporcional até o alinhamento ───────────────────
  const inicio = _d(out.inicioCobranca);
  const alvo = proximoAlinhamento(inicio, c.ciclo_tipo);
  out.alinhamento = _iso(alvo);
  out.diasPonte = _dias(inicio, alvo);
  // A ponte nunca custa mais que um ano cheio: se o início já bate com uma
  // data de alinhamento, o equipamento está alinhado e paga o ano inteiro.
  out.jaAlinhado = out.diasPonte >= 365;
  out.valorPonte = out.jaAlinhado
    ? valorAno
    : Math.round((valorAno * out.diasPonte / 365) * 100) / 100;

  const hoje = _d(new Date().toISOString().slice(0, 10));

  if (out.jaAlinhado) {
    out.situacao = 'anual';
    out.proximaCobranca = out.inicioCobranca;
    out.rotulo = `Alinhado, ano cheio a partir de ${fmtBR(out.inicioCobranca)}`;
  } else if (out.fimAnoGratis && hoje < inicio) {
    out.situacao = 'gratis';
    out.proximaCobranca = out.inicioCobranca;
    out.rotulo = `Ano grátis até ${fmtBR(out.inicioCobranca)}`;
  } else if (hoje <= alvo) {
    out.situacao = 'ponte';
    out.proximaCobranca = out.inicioCobranca;
    out.rotulo = `Ponte de ${out.diasPonte} dias até ${fmtBR(out.alinhamento)}`;
  } else {
    out.situacao = 'anual';
    const ano = hoje.getUTCFullYear();
    out.proximaCobranca = _iso(new Date(Date.UTC(ano + 1, 0, 1)));
    out.rotulo = 'Ciclo anual, cobrança em 1º de janeiro';
  }

  return out;
}

function fmtBR(iso) {
  if (!iso) return '–';
  const [a, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}

function fmtUSD(v) {
  if (v === null || v === undefined) return '–';
  return 'US$ ' + Number(v).toLocaleString('pt-BR', {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });
}

/**
 * Soma o que a ponte vai custar, para o painel.
 */
function totalPonte(lista) {
  return (lista || []).reduce((s, p) => {
    const c = calcularCiclo(p);
    return s + (c.situacao === 'ponte' || c.situacao === 'gratis' ? (c.valorPonte || 0) : 0);
  }, 0);
}

window.cicloConfig        = cicloConfig;
window.aplicarConfigCiclo = aplicarConfigCiclo;
window.calcularCiclo      = calcularCiclo;
window.proximoAlinhamento = proximoAlinhamento;
window.totalPonte         = totalPonte;
window.fmtBR              = fmtBR;
window.fmtUSD             = fmtUSD;
