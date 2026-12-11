const { validarPeriodoTransporte } = require('./transporteDashboard');
const { calcularFormulaFrete } = require('./formulaFrete');
const { consultar, sqlEscopoNotas } = require('./analiseFreteConsulta');
const TOPS_FATURAMENTO = Object.freeze([35, 10]);

function filtrosAnalise(query) {
  const cliente = String(query.cliente ?? '').trim();
  if (cliente.length > 120 || (/^\d+$/.test(cliente) && (!Number.isSafeInteger(Number(cliente)) || Number(cliente) <= 0))) {
    throw new Error('Cliente inválido.');
  }
  const periodo = cliente ? {} : validarPeriodoTransporte(query.dataInicial, query.dataFinal);
  const pagina = Number(query.pagina || 1);
  const empresa = Number(query.empresa || 0);
  if (!Number.isSafeInteger(empresa) || empresa < 0) throw new Error('Empresa inválida.');
  const transportadoras = String(query.transportadora || '').split(',').filter((id) => id && id !== '0').map(Number);
  const cteEmitido = String(query.cteEmitido || 'todos').toLowerCase();
  const statusCte = String(query.statusCte || 'todos').toLowerCase();
  if (!Number.isSafeInteger(pagina) || pagina < 1 || pagina > 100000 || transportadoras.length > 50
    || transportadoras.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('Página ou transportadora inválida.');
  }
  if (!['todos', 'com', 'sem'].includes(cteEmitido) || !['todos', 'importado', 'pendente'].includes(statusCte)) {
    throw new Error('Filtro de CT-e inválido.');
  }
  const busca = String(query.busca || '').trim();
  if (busca.length > 120) throw new Error('Busca inválida: máximo de 120 caracteres.');
  return { ...periodo, cliente, pagina, empresa, transportadoras: [...new Set(transportadoras)], busca, cteEmitido,
    statusCte: cteEmitido === 'sem' ? 'todos' : statusCte };
}

function sqlPedidos(f) {
  const filtrosCte = [
    f.cteEmitido === 'com' ? `AND CTE.CHAVE_NFE IS NOT NULL` : '',
    f.cteEmitido === 'sem' ? `AND CTE.CHAVE_NFE IS NULL` : '',
    f.statusCte === 'importado' ? `AND CTE.IMPORTADO=1` : '',
    f.statusCte === 'pendente' ? `AND CTE.CHAVE_NFE IS NOT NULL AND CTE.IMPORTADO=0` : ''
  ].filter(Boolean).join('\n      ');
  return `WITH CTES_REFERENCIADOS AS (
    SELECT /*+ MATERIALIZE */ X.CHAVE_NFE, MAX(CASE WHEN IX.STATUS=2 THEN 1 ELSE 0 END) IMPORTADO
    FROM TGFIXN IX, XMLTABLE('/docsRef/chaveAcesso' PASSING XMLTYPE(IX.DOCSREF)
      COLUMNS CHAVE_NFE VARCHAR2(44) PATH '.') X
    WHERE IX.TIPO='C' AND IX.CHAVEACESSO IS NOT NULL AND IX.DOCSREF IS NOT NULL
    GROUP BY X.CHAVE_NFE
  )
  SELECT CAB.NUNOTA, CAB.NUMNOTA, CAB.CODEMP, NVL(EMP.NOMEFANTASIA,EMP.RAZAOSOCIAL) NOMEEMP, CAB.TIPMOV,
    TO_CHAR(CAB.DTNEG, 'YYYY-MM-DD') DATA_PEDIDO,
    PAR.CODPARC, PAR.NOMEPARC CLIENTE, NVL(CAB.CODPARCTRANSP,0) CODPARCTRANSP,
    NVL(TRA.NOMEPARC,'Sem transportadora') TRANSPORTADORA,
    CAB.VLRNOTA, CAB.VLRFRETE, CAB.CIF_FOB,
    CAB.PESOBRUTO PESO, CAB.QTDVOL, CID.NOMECID CIDADE,
    COUNT(*) OVER() TOTAL
    FROM TGFCAB CAB
    LEFT JOIN TGFPAR PAR ON PAR.CODPARC=CAB.CODPARC
    LEFT JOIN TGFPAR TRA ON TRA.CODPARC=CAB.CODPARCTRANSP
    LEFT JOIN TSICID CID ON CID.CODCID=PAR.CODCID
    LEFT JOIN TSIEMP EMP ON EMP.CODEMP=CAB.CODEMP
    LEFT JOIN TGFNFE NFE ON NFE.NUNOTA=CAB.NUNOTA
    LEFT JOIN CTES_REFERENCIADOS CTE ON CTE.CHAVE_NFE=NFE.CHAVENFE
    WHERE CAB.STATUSNOTA='L'
      AND CAB.TIPMOV='V' AND CAB.CODTIPOPER IN (${TOPS_FATURAMENTO.join(',')})
      ${sqlEscopoNotas(f)}
      ${f.transportadoras.length ? `AND CAB.CODPARCTRANSP IN (${f.transportadoras.join(',')})` : ''}
      ${filtrosCte}
    ORDER BY NVL(TRA.NOMEPARC,'Sem transportadora'), CAB.DTNEG DESC, CAB.NUNOTA DESC
    OFFSET ${(f.pagina - 1) * 10} ROWS FETCH NEXT 10 ROWS ONLY`;
}

function sqlFretesReais(ids) {
  if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Pedidos inválidos.');
  return `WITH NOTAS AS (
    SELECT C.NUNOTA PEDIDO, C.NUNOTA, N.CHAVENFE
    FROM TGFCAB C JOIN TGFNFE N ON N.NUNOTA=C.NUNOTA
    WHERE C.NUNOTA IN (${ids.join(',')}) AND C.TIPMOV='V' AND C.CODTIPOPER IN (${TOPS_FATURAMENTO.join(',')})
  ), ARQUIVOS AS (
    SELECT IX.CHAVEACESSO, IX.NUMNOTA, IX.CODPARC, IX.XNOMEEMIT, IX.VLRNOTA, IX.STATUS STATUS_IMPORTACAO, IX.DOCSREF,
      ROW_NUMBER() OVER(PARTITION BY IX.CHAVEACESSO ORDER BY IX.NUARQUIVO DESC) RN
    FROM TGFIXN IX WHERE IX.TIPO='C' AND IX.CHAVEACESSO IS NOT NULL
      AND EXISTS (SELECT 1 FROM NOTAS N WHERE INSTR(IX.DOCSREF,N.CHAVENFE)>0)
  ), REFERENCIAS AS (
    SELECT DISTINCT A.CHAVEACESSO, A.NUMNOTA, A.CODPARC, A.XNOMEEMIT, A.VLRNOTA, A.STATUS_IMPORTACAO, X.CHAVE
    FROM ARQUIVOS A, XMLTABLE('/docsRef/chaveAcesso' PASSING XMLTYPE(A.DOCSREF)
      COLUMNS CHAVE VARCHAR2(44) PATH '.') X WHERE A.RN=1
  ), NOTAS_CTE AS (
    SELECT R.CHAVEACESSO, R.NUMNOTA, R.XNOMEEMIT, R.VLRNOTA, R.STATUS_IMPORTACAO, N.NUNOTA,
      NVL(NULLIF(C.PESOBRUTO,0),NVL(NULLIF(C.PESO,0),1)) PESO_NOTA
    FROM REFERENCIAS R JOIN TGFNFE N ON N.CHAVENFE=R.CHAVE
    JOIN TGFCAB C ON C.NUNOTA=N.NUNOTA
  ), PESOS_CTE AS (
    SELECT N.*, SUM(N.PESO_NOTA) OVER(PARTITION BY N.CHAVEACESSO) PESO_TOTAL_CTE,
      COUNT(*) OVER(PARTITION BY N.CHAVEACESSO) QTD_NOTAS_CTE
    FROM NOTAS_CTE N
  ), VINCULOS AS (
    SELECT P.*, P.NUNOTA PEDIDO, P.PESO_NOTA PESO_PEDIDO
    FROM PESOS_CTE P
  ), RATEIOS AS (
    SELECT V.*, SUM(V.PESO_PEDIDO) OVER(PARTITION BY V.CHAVEACESSO,V.NUNOTA) PESO_TOTAL_PEDIDOS_NOTA,
      COUNT(*) OVER(PARTITION BY V.CHAVEACESSO,V.NUNOTA) QTD_PEDIDOS_NOTA
    FROM VINCULOS V
  )
  SELECT DISTINCT N.PEDIDO, R.CHAVEACESSO, R.NUMNOTA NUM_CTE, R.XNOMEEMIT TRANSPORTADORA_CTE, R.STATUS_IMPORTACAO,
    R.VLRNOTA FRETE_CTE_TOTAL,
    ROUND(R.VLRNOTA * (R.PESO_NOTA / R.PESO_TOTAL_CTE) *
      (R.PESO_PEDIDO / R.PESO_TOTAL_PEDIDOS_NOTA), 2) FRETE_REAL,
    CASE WHEN R.QTD_NOTAS_CTE>1 OR R.QTD_PEDIDOS_NOTA>1 THEN 1 ELSE 0 END COMPARTILHADO
  FROM NOTAS N JOIN RATEIOS R ON R.NUNOTA=N.NUNOTA AND R.PEDIDO=N.PEDIDO`;
}

function compararFrete(pedido, registros, simulacoes) {
  const ctes = [...new Map(registros.map((r) => [r.CHAVEACESSO, r])).values()];
  const valoresValidos = ctes.every((r) => r.FRETE_REAL != null && Number.isFinite(Number(r.FRETE_REAL)));
  const compartilhado = ctes.some((r) => Number(r.COMPARTILHADO) === 1);
  const real = ctes.length && valoresValidos ? ctes.reduce((s, r) => s + Number(r.FRETE_REAL), 0) : null;
  const diferenca = (sugerido) => real !== null && sugerido != null ? Math.round((real - sugerido) * 100) / 100 : null;
  return { ...pedido, ctes, compartilhado, real,
    simulacoes: simulacoes.map((s) => ({ ...s, diferenca: diferenca(s.valor) })) };
}

function sqlRotasFrete({ porTransportadora, porDestinos = false }) {
  return `FROM ${porDestinos ? 'DESTINOS' : 'TGFCAB'} CAB
    JOIN TGFPAR PAR ON PAR.CODPARC=CAB.CODPARC
    JOIN TSIEMP EMP ON EMP.CODEMP=CAB.CODEMP
    JOIN TSICID ORI ON ORI.CODCID=EMP.CODCID
    JOIN TSICID DES ON DES.CODCID=PAR.CODCID
    ${porTransportadora
    ? `JOIN TGFCFP P ON P.CODPARC=CAB.CODPARCTRANSP
    JOIN TGFCFR T ON T.NUCFR=P.NUCFR
    JOIN TGFRCF R ON R.NUCFR=T.NUCFR AND R.OBRIGATORIO='S'`
    : `JOIN TGFRCF R ON R.OBRIGATORIO='S'
    JOIN TGFCFR T ON T.NUCFR=R.NUCFR`}
    LEFT JOIN TGFCFRC RD ON RD.NUCFR=R.NUCFR AND RD.CODREG=R.CODREGDEST
    WHERE NVL(T.SERVICOECT,0)=0
      AND (NVL(R.CODCIDORIG,0)=0 OR R.CODCIDORIG=EMP.CODCID)
      AND (NVL(R.CODCIDDEST,0)=0 OR R.CODCIDDEST=PAR.CODCID)
      AND (NVL(R.CODPARCORIG,0)=0 OR R.CODPARCORIG=EMP.CODPARC)
      AND (NVL(R.CODPARCDEST,0)=0 OR R.CODPARCDEST=PAR.CODPARC)
      AND (NVL(R.UFORIG,0)=0 OR R.UFORIG=ORI.UF)
      AND (NVL(R.UFDEST,0)=0 OR R.UFDEST=DES.UF)
      AND (NVL(R.CODREGORIG,0)=0 OR EXISTS (SELECT 1 FROM TGFCFC F
        WHERE F.NUCFR=R.NUCFR AND F.CODREG=R.CODREGORIG AND F.CODCID=EMP.CODCID))
      AND (NVL(R.CODREGDEST,0)=0 OR EXISTS (SELECT 1 FROM TGFCFC F
        WHERE F.NUCFR=R.NUCFR AND F.CODREG=R.CODREGDEST AND F.CODCID=PAR.CODCID))`;
}

function sqlSimulacoes(ids, { porTransportadora = true } = {}) {
  if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Pedidos inválidos.');
  return `SELECT CAB.NUNOTA, T.NUCFR, T.DESCRCALCFRET, R.CODEVENTO, R.FORMULA,
    R.VALOR, R.PERCENTUAL, R.VLRMIN, R.DISTANCIA, R.TEMPO,
    CAB.VLRNOTA, CAB.PESOBRUTO PESO, CAB.M3, RD.NOMEREG REGIAO
    ${sqlRotasFrete({ porTransportadora })}
      AND CAB.NUNOTA IN (${ids.join(',')}) AND CAB.CODTIPOPER IN (${TOPS_FATURAMENTO.join(',')})`;
}

function simularTabelas(registros) {
  const tabelas = new Map();
  for (const r of registros) {
    const chave = String(r.NUCFR);
    if (!tabelas.has(chave)) tabelas.set(chave, { codigo: r.NUCFR, tabela: r.DESCRCALCFRET,
      regiao: r.REGIAO, valor: 0, eventos: [], erro: false });
    const tabela = tabelas.get(chave);
    try {
      // Duas rotas do mesmo evento tornam a seleção ambígua: não inventar precedência.
      if (tabela.eventos.includes(r.CODEVENTO)) throw new Error('Rotas sobrepostas.');
      tabela.eventos.push(r.CODEVENTO);
      tabela.valor += calcularFormulaFrete(r.FORMULA, {
        VALOR: r.VALOR, PERCENTUAL: r.PERCENTUAL, VLRMIN: r.VLRMIN,
        DISTANCIA: r.DISTANCIA, TEMPO: r.TEMPO, VLRNOTA: r.VLRNOTA, PESO: r.PESO, M3: r.M3
      });
    } catch { tabela.erro = true; }
  }
  return [...tabelas.values()].map((t) => ({ ...t, valor: t.erro ? null : Math.round(t.valor * 100) / 100 }));
}

async function carregarAnaliseFrete(query, executeQuery, obterStatusRastreio) {
  const filtros = filtrosAnalise(query);
  return consultar(filtros, query, executeQuery, sqlSimulacoes, simularTabelas, obterStatusRastreio);
}

module.exports = { TOPS_FATURAMENTO, carregarAnaliseFrete, compararFrete, filtrosAnalise, sqlPedidos, sqlFretesReais, sqlRotasFrete, sqlSimulacoes, simularTabelas };
