const { randomUUID } = require('node:crypto');
const { lerColunas, valoresColuna, compararColuna, simuladas } = require('./analiseFreteColunas');
const { consultarTaxasPorCte, consultarObservacoesPorCte } = require('./tdeCte');
const { resumirCtes } = require('./analiseFreteGraficos');
const { textosRastreio, statusRastreioNota, sqlCargaRastreio, sqlEntregaPropria } = require('./freteRastreamento');
const caches = new WeakMap();
const TAMANHO_PAGINA = 30;
const normalizar = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const centavos = (v) => v != null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) : null;

function sqlEscopoNotas(f) {
  if (!f.cliente) {
    return `AND CAB.DTNEG >= TO_DATE('${f.inicio}','YYYY-MM-DD')
      AND CAB.DTNEG < TO_DATE('${f.fim}','YYYY-MM-DD')+1`;
  }
  if (/^\d+$/.test(f.cliente)) return `AND CAB.CODPARC = ${Number(f.cliente)}`;
  const termo = f.cliente.replace(/[\\%_]/g, '\\$&').replace(/'/g, "''");
  return `AND (UPPER(PAR.NOMEPARC) LIKE UPPER('%${termo}%') ESCAPE '\\'
      OR UPPER(PAR.RAZAOSOCIAL) LIKE UPPER('%${termo}%') ESCAPE '\\')`;
}

function sqlBase(f, offset) {
  return `WITH NOTAS AS (
    SELECT CAB.NUNOTA,CAB.NUMNOTA,CAB.CODTIPOPER,CAB.CODEMP,CAB.ORDEMCARGA,
      NVL(EMP.NOMEFANTASIA,EMP.RAZAOSOCIAL) NOMEEMP,
      TO_CHAR(CAB.DTNEG,'YYYY-MM-DD') DATA_PEDIDO,
      CAB.CODPARC,PAR.NOMEPARC CLIENTE,CID.NOMECID CIDADE,
      CAB.CODPARCTRANSP,TRA.NOMEPARC TRANSPORTADORA,CAB.CIF_FOB,
      CAB.VLRNOTA,CAB.VLRFRETE,CAB.PESOBRUTO PESO,CAB.M3,CAB.QTDVOL,NFE.CHAVENFE,
      ${sqlEntregaPropria()} ENTREGA_PROPRIA
    FROM TGFCAB CAB
    LEFT JOIN TGFPAR PAR ON PAR.CODPARC=CAB.CODPARC
    LEFT JOIN TSICID CID ON CID.CODCID=PAR.CODCID
    LEFT JOIN TGFPAR TRA ON TRA.CODPARC=CAB.CODPARCTRANSP
    LEFT JOIN TSIEMP EMP ON EMP.CODEMP=CAB.CODEMP
    LEFT JOIN TGFNFE NFE ON NFE.NUNOTA=CAB.NUNOTA
    ${sqlCargaRastreio()}
    WHERE CAB.CODTIPOPER IN (35,10) AND CAB.TIPMOV='V' AND CAB.STATUSNOTA='L'
      ${sqlEscopoNotas(f)}
  ), ARQUIVOS AS (
    SELECT IX.CHAVEACESSO,IX.NUMNOTA NUM_CTE,IX.XNOMEEMIT TRANSPORTADORA_CTE,
      IX.VLRNOTA FRETE_CTE_TOTAL,IX.STATUS STATUS_IMPORTACAO,IX.DOCSREF,
      IX.SITUACAOCTE,IX.TIPOCTE,IX.DHEMISS,
      ROW_NUMBER() OVER(PARTITION BY IX.CHAVEACESSO ORDER BY IX.NUARQUIVO DESC) RN
    FROM TGFIXN IX WHERE IX.TIPO='C' AND IX.CHAVEACESSO IS NOT NULL AND IX.DOCSREF IS NOT NULL
  ), REFERENCIAS AS (
    SELECT /*+ MATERIALIZE */ DISTINCT A.CHAVEACESSO,A.NUM_CTE,A.TRANSPORTADORA_CTE,
      A.FRETE_CTE_TOTAL,A.STATUS_IMPORTACAO,A.SITUACAOCTE,A.TIPOCTE,
      TO_CHAR(A.DHEMISS,'YYYY-MM-DD HH24:MI:SS') EMISSAO_CTE,X.CHAVE,
      COUNT(DISTINCT X.CHAVE) OVER(PARTITION BY A.CHAVEACESSO) REFERENCIAS_TOTAL,
      DENSE_RANK() OVER(PARTITION BY A.CHAVEACESSO ORDER BY X.CHAVE) REFERENCIA_ORDEM
    FROM ARQUIVOS A, XMLTABLE('/docsRef/chaveAcesso' PASSING XMLTYPE(A.DOCSREF)
      COLUMNS CHAVE VARCHAR2(44) PATH '.') X WHERE A.RN=1
      AND SUBSTR(X.CHAVE,21,2) IN ('55','65')
  )
  SELECT N.*,R.CHAVEACESSO,R.NUM_CTE,R.TRANSPORTADORA_CTE,R.FRETE_CTE_TOTAL,
    R.STATUS_IMPORTACAO,R.SITUACAOCTE,R.TIPOCTE,R.EMISSAO_CTE,R.REFERENCIAS_TOTAL,R.REFERENCIA_ORDEM
  FROM NOTAS N LEFT JOIN REFERENCIAS R ON R.CHAVE=N.CHAVENFE
  ORDER BY N.NUNOTA DESC,R.EMISSAO_CTE,R.CHAVEACESSO
  OFFSET ${offset} ROWS FETCH NEXT 1000 ROWS ONLY`;
}

async function incluirComplementares(registros, executeQuery) {
  const originais = new Map();
  const diretos = new Set();
  for (const nota of registros) {
    if (!/^\d{44}$/.test(nota.CHAVEACESSO || '')) continue;
    if (!originais.has(nota.CHAVEACESSO)) originais.set(nota.CHAVEACESSO, []);
    originais.get(nota.CHAVEACESSO).push(nota);
    diretos.add(`${nota.CHAVEACESSO}:${nota.NUNOTA}`);
  }
  if (!originais.size) return;
  const complementares = await executeQuery(`WITH XML_COMPLEMENTARES AS (
    SELECT I.CHAVEACESSO,I.NUMNOTA NUM_CTE,I.XNOMEEMIT TRANSPORTADORA_CTE,
      I.VLRNOTA FRETE_CTE_TOTAL,I.STATUS STATUS_IMPORTACAO,I.SITUACAOCTE,I.TIPOCTE,
      TO_CHAR(I.DHEMISS,'YYYY-MM-DD HH24:MI:SS') EMISSAO_CTE,I.XML,
      ROW_NUMBER() OVER(PARTITION BY I.CHAVEACESSO ORDER BY I.NUARQUIVO DESC) RN
    FROM TGFIXN I WHERE I.TIPO='C' AND I.TIPOCTE='1' AND I.CHAVEACESSO IS NOT NULL
  )
  SELECT A.CHAVEACESSO,A.NUM_CTE,A.TRANSPORTADORA_CTE,A.FRETE_CTE_TOTAL,A.STATUS_IMPORTACAO,
    A.SITUACAOCTE,A.TIPOCTE,A.EMISSAO_CTE,X.CHAVE_ORIGINAL
  FROM XML_COMPLEMENTARES A, XMLTABLE('(/*:cteProc/*:CTe | /*:CTe)/*:infCte/*:infCteComp'
    PASSING XMLTYPE(A.XML) COLUMNS CHAVE_ORIGINAL VARCHAR2(44) PATH '*:chCTe') X
  WHERE A.RN=1 AND NVL(A.SITUACAOCTE,'A')<>'C' AND A.XML IS NOT NULL`);
  for (const { CHAVE_ORIGINAL, ...cte } of complementares) {
    for (const nota of originais.get(CHAVE_ORIGINAL) || []) {
      if (!diretos.has(`${cte.CHAVEACESSO}:${nota.NUNOTA}`)) registros.push({ ...nota, ...cte });
    }
  }
}

function agrupar(registros, observacoes = new Map()) {
  const porNota = new Map();
  for (const r of registros) {
    const id = Number(r.NUNOTA);
    if (!porNota.has(id)) porNota.set(id, { nota: r, ctes: new Map() });
    if (r.CHAVEACESSO && r.SITUACAOCTE !== 'C') porNota.get(id).ctes.set(r.CHAVEACESSO, r);
  }
  const grupos = new Map();
  const chavesAdicionais = new Set();
  for (const { nota, ctes } of porNota.values()) {
    const documentos = [...ctes.values()].sort((a, b) => String(a.EMISSAO_CTE || '').localeCompare(String(b.EMISSAO_CTE || ''))
      || String(a.CHAVEACESSO).localeCompare(String(b.CHAVEACESSO)));
    const principal = documentos.find((cte) => Number(cte.TIPOCTE) !== 1 && !observacoes.get(cte.CHAVEACESSO)?.devolucao) || null;
    const adicionais = documentos.filter((cte) => cte !== principal);
    for (const cte of adicionais) chavesAdicionais.add(cte.CHAVEACESSO);
    const chave = principal?.CHAVEACESSO || `nota:${nota.NUNOTA}`;
    if (!grupos.has(chave)) grupos.set(chave, { chave, cte: principal, notas: [], observacoes });
    grupos.get(chave).notas.push({ ...(principal || nota), adicionais });
  }
  return [...grupos.values()].map((g) => ({ ...g, ratearPrincipal: chavesAdicionais.has(g.cte?.CHAVEACESSO) }));
}

function documentosGrupo(grupo) {
  const docs = new Map();
  const adicionar = (cte, nota, ratear) => {
    const chave = cte.CHAVEACESSO;
    if (!docs.has(chave)) docs.set(chave, { cte, notas: [], parcelas: [] });
    const doc = docs.get(chave);
    doc.notas.push(nota);
    if (ratear) doc.parcelas.push([Number(cte.REFERENCIA_ORDEM) || 1, Number(cte.REFERENCIAS_TOTAL) || 1]);
  };
  for (const nota of grupo.notas) {
    if (grupo.cte) adicionar(grupo.ratearPrincipal ? nota : grupo.cte, nota, grupo.ratearPrincipal);
    for (const cte of nota.adicionais || []) adicionar(cte, nota, true);
  }
  return [...docs.values()];
}

function valorDocumento(doc, valor) {
  const total = centavos(valor);
  if (total == null) return null;
  if (!doc.parcelas.length) return total / 100;
  // As diferenças acumuladas distribuem os centavos sem arredondar cada parcela para cima.
  return doc.parcelas.reduce((s, [ordem, quantidade]) => s +
    Math.round(total * ordem / quantidade) - Math.round(total * (ordem - 1) / quantidade), 0) / 100;
}

function valorReal(grupo) {
  const valores = documentosFrete(grupo).map((doc) => valorDocumento(doc, doc.cte.FRETE_CTE_TOTAL));
  return valores.length && valores.every((v) => v != null)
    ? valores.reduce((s, v) => s + centavos(v), 0) / 100 : null;
}

function documentosFrete(grupo) {
  return documentosGrupo(grupo).filter(({ cte }) => !grupo.observacoes?.get(cte.CHAVEACESSO)?.devolucao);
}

function tiposAdicional(taxas, observacao) {
  if (observacao?.devolucao) return ['DEVOLUÇÃO'];
  const tipos = [];
  if (taxas?.tde > 0 || observacao?.tde) tipos.push('TDE');
  if (taxas?.tda > 0 || observacao?.tda) tipos.push('TDA');
  return tipos.length ? tipos : ['OUTROS'];
}

function taxaConsolidada(grupo, taxas, tipo) {
  const total = documentosFrete(grupo).reduce((s, doc) =>
    s + (centavos(valorDocumento(doc, taxas.get(doc.cte.CHAVEACESSO)?.[tipo])) || 0), 0);
  return total > 0 ? total / 100 : null;
}

function graficosPorDocumento(grupos, taxas) {
  const docs = new Map();
  for (const grupo of grupos) {
    const documentos = documentosFrete(grupo);
    if (!documentos.length) {
      docs.set(grupo.chave, { cte: null, notas: grupo.notas });
      continue;
    }
    for (const doc of documentos) {
      const chave = doc.cte.CHAVEACESSO;
      if (!docs.has(chave)) docs.set(chave, { cte: doc.cte, notas: [], parcelas: [] });
      const total = docs.get(chave);
      total.notas.push(...doc.notas);
      total.parcelas.push(...doc.parcelas);
    }
  }
  const dados = [...docs.values()].map((doc) => doc.cte ? {
    ...doc, cte: { ...doc.cte, FRETE_CTE_TOTAL: valorDocumento(doc, doc.cte.FRETE_CTE_TOTAL) }
  } : doc);
  return resumirCtes(dados, (doc) => {
    const valores = taxas.get(doc.cte.CHAVEACESSO);
    return { ...valores, tde: valorDocumento(doc, valores?.tde), tda: valorDocumento(doc, valores?.tda) };
  });
}

function filtrar(grupos, f) {
  const termo = normalizar(f.busca).trim();
  return grupos.filter((g) => {
    if (f.transportadoras.length && !g.notas.some((n) => f.transportadoras.includes(Number(n.CODPARCTRANSP)))) return false;
    const docs = documentosGrupo(g);
    if (f.cteEmitido === 'com' && !docs.length || f.cteEmitido === 'sem' && docs.length) return false;
    if (f.statusCte === 'importado' && !docs.some(({ cte }) => Number(cte.STATUS_IMPORTACAO) === 2)) return false;
    if (f.statusCte === 'pendente' && !docs.some(({ cte }) => Number(cte.STATUS_IMPORTACAO) !== 2)) return false;
    return !termo || g.notas.some((n) => [n.CODPARC,n.CLIENTE,n.CIDADE,n.NUMNOTA,n.NUNOTA,g.cte?.NUM_CTE,
      ...(n.adicionais || []).map((cte) => cte.NUM_CTE)]
      .some((v) => normalizar(v).includes(termo)));
  });
}

function simularCargaConsolidada(notas, simulacoes, simularTabelas) {
  if (notas.length === 1) return simularTabelas(simulacoes.get(Number(notas[0].NUNOTA)) || []);
  const registrosPorNota = notas.map((nota) => simulacoes.get(Number(nota.NUNOTA)) || []);
  const tabelasComuns = [...new Set(registrosPorNota[0].map((r) => String(r.NUCFR)))]
    .filter((codigo) => registrosPorNota.every((registros) => registros.some((r) => String(r.NUCFR) === codigo)));
  const campoSomado = (campo) => notas.reduce((total, nota, indice) => {
    const valor = nota[campo] ?? registrosPorNota[indice][0]?.[campo];
    return total + Number(valor || 0);
  }, 0);
  const totais = { VLRNOTA: campoSomado('VLRNOTA'), PESO: campoSomado('PESO'), M3: campoSomado('M3') };
  const resultado = [];
  const camposConfiguracao = ['CODEVENTO','FORMULA','VALOR','PERCENTUAL','VLRMIN','DISTANCIA','TEMPO','REGIAO'];
  for (const codigo of tabelasComuns) {
    const rotas = registrosPorNota.map((registros) => registros.filter((r) => String(r.NUCFR) === codigo)
      .sort((a, b) => Number(a.CODEVENTO) - Number(b.CODEVENTO)));
    const assinatura = (lista) => JSON.stringify(lista.map((r) => camposConfiguracao.map((campo) => r[campo] ?? null)));
    if (rotas.some((lista) => assinatura(lista) !== assinatura(rotas[0]))) {
      const base = rotas[0][0];
      resultado.push({ codigo: base.NUCFR, tabela: base.DESCRCALCFRET, regiao: base.REGIAO, valor: null, eventos: [], erro: true });
      continue;
    }
    resultado.push(...simularTabelas(rotas[0].map((r) => ({ ...r, ...totais }))));
  }
  return resultado;
}

function consolidar(g, simulacoes, simularTabelas) {
  const notas = g.notas;
  const notasDetalhes = [...notas].sort((a, b) => Number(b.NUNOTA) - Number(a.NUNOTA));
  const lista = (campo) => [...new Set(notas.map((n) => n[campo]).filter((v) => v != null))].join(' · ');
  const soma = (campo) => notas.reduce((s,n) => s + Number(n[campo] || 0),0);
  const c = g.cte;
  // Não comparar o custo integral de um CT-e com apenas parte das notas selecionadas pelo período.
  const incompleto = c && new Set(notas.map((n) => n.CHAVENFE)).size < Number(c.REFERENCIAS_TOTAL);
  const real = valorReal(g);
  const sugestoes = simularCargaConsolidada(notas, simulacoes, simularTabelas).map((s) => ({ ...s,
    diferenca: !incompleto && real != null && s.valor != null ? Math.round((real-s.valor)*100)/100 : null }));
  const { adicionais, ...notaBase } = notas[0];
  return { ...notaBase, agrupadoCte: notas.length > 1,
    NUNOTA: lista('NUNOTA'), NUMNOTA: lista('NUMNOTA'), CODEMP: lista('CODEMP'), NOMEEMP: lista('NOMEEMP'),
    CODPARC: lista('CODPARC'), CLIENTE: lista('CLIENTE'), CIDADE: lista('CIDADE'), CIF_FOB: lista('CIF_FOB'),
    VLRNOTA: soma('VLRNOTA'), VLRFRETE: soma('VLRFRETE'), PESO: soma('PESO'), QTDVOL: soma('QTDVOL'),
    notasDetalhes,
    real, compartilhado: false, grupoIncompleto: Boolean(incompleto),
    ctes: c ? [{ ...c, FRETE_REAL: c.FRETE_CTE_TOTAL }] : [], simulacoes: sugestoes };
}

async function carregarSimulacoes(grupos, cache, executeQuery, sqlSimulacoes) {
  const ids = new Set(grupos.flatMap((g) => g.notas.map((n) => Number(n.NUNOTA))));
  const faltam = [...ids].filter((id) => !cache.has(id));
  for (let i = 0; i < faltam.length; i += 500) {
    const bloco = faltam.slice(i, i + 500);
    const dados = await executeQuery(sqlSimulacoes(bloco));
    const porNota = new Map(bloco.map((id) => [id, []]));
    for (const registro of dados) porNota.get(Number(registro.NUNOTA))?.push(registro);
    for (const [id, registros] of porNota) cache.set(id, registros);
  }
}

async function carregarTde(grupos, cache, executeQuery) {
  const faltantes = new Map();
  for (const grupo of grupos) {
    for (const { cte } of documentosFrete(grupo)) {
      if (/^\d{44}$/.test(cte.CHAVEACESSO) && !cache.has(cte.CHAVEACESSO)) {
        faltantes.set(cte.CHAVEACESSO, { cte, obs: grupo.observacoes?.get(cte.CHAVEACESSO) });
      }
    }
  }
  const chaves = [...faltantes.keys()];
  for (let i = 0; i < chaves.length; i += 500) {
    const lote = chaves.slice(i, i + 500);
    const valores = await consultarTaxasPorCte(lote.map((CHAVEACESSO) => ({ CHAVEACESSO })), executeQuery);
    for (const chave of lote) {
      const { cte, obs } = faltantes.get(chave);
      const taxas = { ...valores.get(chave) };
      // Sem uma taxa discriminada, o valor integral só é atribuível quando a observação identifica uma única taxa.
      if (obs && obs.tde !== obs.tda && !(taxas.tde > 0 || taxas.tda > 0)) {
        const tipo = obs.tde ? 'tde' : 'tda';
        taxas[tipo] = centavos(cte.FRETE_CTE_TOTAL);
      }
      cache.set(chave, { tde: taxas.tde > 0 ? taxas.tde / 100 : null, tda: taxas.tda > 0 ? taxas.tda / 100 : null,
        tdeDisponivel: taxas?.tde != null, tdaDisponivel: taxas?.tda != null });
    }
  }
}

async function consultar(f, query, executeQuery, sqlSimulacoes, simularTabelas, obterStatusRastreio = async () => new Map()) {
  const { filtros, ordem, opcoes } = lerColunas(query);
  if (!caches.has(executeQuery)) caches.set(executeQuery, new Map());
  const cache = caches.get(executeQuery);
  const chave = f.cliente ? `cliente:${f.cliente}` : `periodo:${f.inicio}:${f.fim}`;
  const agora = Date.now();
  for (const [k,v] of cache) if (agora-v.criado > 600000) cache.delete(k);
  let entrada = cache.get(chave);
  if (query.consultaId && (!entrada || entrada.id !== query.consultaId)) {
    throw new Error('Consulta expirada. Clique em Consultar para atualizar os dados.');
  }
  if (!entrada || (!query.consultaId && agora-entrada.criado > 60000)) {
    entrada = { id: randomUUID(), criado: agora, simulacoes: new Map(), tdes: new Map() };
    entrada.promise = (async () => {
      const registros = [];
      for (let offset = 0; ; offset += 1000) {
        const lote = await executeQuery(sqlBase(f,offset));
        registros.push(...lote);
        if (lote.length < 1000) break;
      }
      await incluirComplementares(registros, executeQuery);
      const grupos = agrupar(registros);
      const adicionais = grupos.flatMap((grupo) => grupo.notas.flatMap((nota) =>
        nota.adicionais.map((cte) => cte.CHAVEACESSO)));
      entrada.observacoes = await consultarObservacoesPorCte(adicionais, executeQuery);
      return entrada.observacoes.size ? agrupar(registros, entrada.observacoes) : grupos;
    })();
    if (cache.size >= 8) cache.delete(cache.keys().next().value);
    cache.set(chave,entrada);
  }
  let grupos;
  try { grupos = await entrada.promise; } catch (e) { if (cache.get(chave) === entrada) cache.delete(chave); throw e; }
  const empresas = [...new Map(grupos.flatMap((g) => g.notas).filter((n) => n.CODEMP != null)
    .map((n) => [Number(n.CODEMP), { codEmp: Number(n.CODEMP), nome: n.NOMEEMP || `Empresa ${n.CODEMP}` }])).values()]
    .sort((a,b) => a.codEmp-b.codEmp);
  const gruposEmpresa = f.empresa ? grupos.map((g) => ({ ...g, notas: g.notas.filter((n) => Number(n.CODEMP) === f.empresa) }))
    .filter((g) => g.notas.length) : grupos;
  const base = filtrar(gruposEmpresa, f);
  const usados = opcoes ? [opcoes] : [...filtros.map(([coluna]) => coluna), ordem?.coluna];
  const notaRastreio = (nota) => ({ NUNOTA: nota.NUNOTA, CHAVE_RASTREIO: nota.CHAVENFE,
    DATA_RASTREIO: nota.DATA_PEDIDO, ENTREGA_PROPRIA: nota.ENTREGA_PROPRIA });
  const carregarRastreio = (gruposDaConsulta) => obterStatusRastreio(gruposDaConsulta.flatMap((grupo) =>
    grupo.notas.map(notaRastreio)));
  const usaFiltroRastreio = usados.includes('rastreio');
  let rastreamentos = usaFiltroRastreio ? await carregarRastreio(base) : new Map();
  const statusNota = (nota) => rastreamentos ? rastreamentos.get(nota.NUNOTA) || statusRastreioNota(notaRastreio(nota)) : null;
  const valorTde = (grupo) => taxaConsolidada(grupo, entrada.tdes, 'tde');
  const valorTda = (grupo) => taxaConsolidada(grupo, entrada.tdes, 'tda');
  const tipos = (cte) => tiposAdicional(entrada.tdes.get(cte.CHAVEACESSO), entrada.observacoes.get(cte.CHAVEACESSO));
  if (usados.some((coluna) => ['tde', 'tda', 'cteAdicional'].includes(coluna))) await carregarTde(base, entrada.tdes, executeQuery);
  if (usados.some((coluna) => simuladas.has(coluna))) {
    await carregarSimulacoes(base, entrada.simulacoes, executeQuery, sqlSimulacoes);
  }
  const consolidados = new Map();
  const obterConsolidado = (grupo) => {
    if (!consolidados.has(grupo)) consolidados.set(grupo, consolidar(grupo, entrada.simulacoes, simularTabelas));
    return consolidados.get(grupo);
  };
  const valores = (grupo, coluna) => coluna === 'rastreio'
    ? grupo.notas.map((nota) => textosRastreio[statusNota(nota)])
    : valoresColuna(grupo, coluna, obterConsolidado, valorTde, valorTda, valorReal, tipos);
  const montarLinha = (grupo) => {
    const linha = obterConsolidado(grupo);
    return { ...linha, valorTde: valorTde(grupo), valorTda: valorTda(grupo),
      notasDetalhes: linha.notasDetalhes.map((nota) => ({ ...nota, rastreamento: statusNota(nota), adicionais: (nota.adicionais || []).map((cte) => ({
        CHAVEACESSO: cte.CHAVEACESSO, NUM_CTE: cte.NUM_CTE, tipos: tipos(cte),
        TRANSPORTADORA_CTE: cte.TRANSPORTADORA_CTE, FRETE_CTE_TOTAL: cte.FRETE_CTE_TOTAL,
        STATUS_IMPORTACAO: cte.STATUS_IMPORTACAO
      })) })) };
  };
  if (opcoes) {
    return { valores: [...new Set(base.flatMap((grupo) => valores(grupo, opcoes)))]
      .sort((a, b) => compararColuna(opcoes, a, b)) };
  }
  const selecionados = base.filter((grupo) => filtros.every(([coluna, marcados]) =>
    valores(grupo, coluna).some((valor) => marcados.has(valor))));
  if (ordem) {
    const chaves = new Map(selecionados.map((grupo) => [grupo, valores(grupo, ordem.coluna)[0] || '—']));
    selecionados.sort((a, b) => compararColuna(ordem.coluna, chaves.get(a), chaves.get(b))
      * (ordem.direcao === 'asc' ? 1 : -1));
  }
  if (query.graficos === true) {
    await carregarTde(selecionados, entrada.tdes, executeQuery);
    return { graficos: graficosPorDocumento(selecionados, entrada.tdes) };
  }
  if (query.exportar === true) {
    await Promise.all([
      carregarSimulacoes(selecionados, entrada.simulacoes, executeQuery, sqlSimulacoes),
      carregarTde(selecionados, entrada.tdes, executeQuery)
    ]);
    return { linhas: selecionados.map(montarLinha) };
  }
  const pagina = Math.min(f.pagina,Math.max(1,Math.ceil(selecionados.length/TAMANHO_PAGINA)));
  const lote = selecionados.slice((pagina-1)*TAMANHO_PAGINA,pagina*TAMANHO_PAGINA);
  const [, , statusPagina] = await Promise.all([
    carregarSimulacoes(lote, entrada.simulacoes, executeQuery, sqlSimulacoes),
    carregarTde(lote, entrada.tdes, executeQuery),
    usaFiltroRastreio ? rastreamentos : carregarRastreio(lote).catch(() => {
      console.warn('Não foi possível carregar o status de rastreio da análise de frete.');
      return null;
    })
  ]);
  rastreamentos = statusPagina;
  const transportadoras = [...new Map(grupos.flatMap((g) => g.notas).filter((n) => n.CODPARCTRANSP)
    .map((n) => [n.CODPARCTRANSP,{ CODPARC:n.CODPARCTRANSP,NOMEPARC:n.TRANSPORTADORA }])).values()]
    .sort((a,b) => String(a.NOMEPARC).localeCompare(String(b.NOMEPARC)));
  return { linhas:lote.map(montarLinha), transportadoras, empresas,
    total:selecionados.length,pagina,tamanhoPagina:TAMANHO_PAGINA,consultaId:entrada.id };
}

module.exports = { consultar, sqlBase, sqlEscopoNotas, agrupar, filtrar, consolidar };
