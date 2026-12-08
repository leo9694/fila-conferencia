async function consultarTaxasPorCte(fretes, executarConsulta) {
  const chaves = [...new Set(fretes.map((frete) => frete.CHAVEACESSO).filter((chave) => /^\d{44}$/.test(chave)))];
  if (!chaves.length) return new Map();

  try {
    const valores = await executarConsulta(`WITH XML_CTE AS (
      SELECT IX.CHAVEACESSO, IX.XML,
        ROW_NUMBER() OVER(PARTITION BY IX.CHAVEACESSO
          ORDER BY CASE WHEN IX.STATUS=2 THEN 0 ELSE 1 END, IX.NUARQUIVO DESC) RN
      FROM TGFIXN IX
      WHERE IX.TIPO='C' AND IX.XML IS NOT NULL
        AND IX.CHAVEACESSO IN (${chaves.map((chave) => `'${chave}'`).join(',')})
    )
    SELECT C.CHAVEACESSO, SUM(CASE WHEN REGEXP_LIKE(UPPER(TRIM(X.NOME)),
      '(^|[^A-Z0-9])T[.[:space:]-]*D[.[:space:]-]*E([^A-Z0-9]|$)|DIF(IC(ULDADE)?)?[.[:space:]]+(DE[[:space:]]+)?ENTR')
      THEN TO_NUMBER(TRIM(X.VALOR) DEFAULT NULL ON CONVERSION ERROR,
        '9999999999999D99', 'NLS_NUMERIC_CHARACTERS=''.,''') ELSE 0 END) VALOR_TDE,
      SUM(CASE WHEN REGEXP_LIKE(UPPER(TRIM(X.NOME)),
        '(^|[^A-Z0-9])T[.[:space:]-]*D[.[:space:]-]*A([^A-Z0-9]|$)|DIF(IC(ULDADE)?)?[.[:space:]]+(DE[[:space:]]+)?ACESSO')
      THEN TO_NUMBER(TRIM(X.VALOR) DEFAULT NULL ON CONVERSION ERROR,
        '9999999999999D99', 'NLS_NUMERIC_CHARACTERS=''.,''') ELSE 0 END) VALOR_TDA
    FROM XML_CTE C, XMLTABLE(
      '(/*:cteProc/*:CTe | /*:CTe)/*:infCte/*:vPrest/*:Comp'
      PASSING XMLTYPE(C.XML)
      COLUMNS NOME VARCHAR2(60) PATH '*:xNome', VALOR VARCHAR2(30) PATH '*:vComp'
    ) X WHERE C.RN=1
    GROUP BY C.CHAVEACESSO`);
    const centavos = (valor) => valor != null && Number.isFinite(Number(valor)) ? Math.round(Number(valor) * 100) : null;
    return new Map(valores.map(({ CHAVEACESSO, VALOR_TDE, VALOR_TDA }) =>
      [CHAVEACESSO, { tde: centavos(VALOR_TDE), tda: centavos(VALOR_TDA) }]));
  } catch (erro) {
    console.warn('Não foi possível consultar as taxas nos XMLs dos CT-es:', erro.message);
    return new Map();
  }
}

async function consultarTdePorCte(fretes, executarConsulta) {
  const taxas = await consultarTaxasPorCte(fretes, executarConsulta);
  return new Map([...taxas].filter(([, valor]) => valor.tde != null).map(([chave, valor]) => [chave, valor.tde]));
}

function classificarObservacaoCte(observacao) {
  const texto = String(observacao || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/\s+/g, ' ').trim();
  const devolucao = /^(?:DEVOLUCAO\b|RETORNO DE MERCADORIA\b)|\b(?:GERAD[OA]|EMITID[OA])\s+(?:COMO|PARA(?: A)?|POR)\s+DEVOLUCAO\b|\b(?:FRETE|CT-?E|CTRC|MOTIVO)\s*[: -]*(?:DE\s+)?DEVOLUCAO\b|\bREFERENTE A DEVOLUCAO\b/.test(texto);
  const taxa = (sigla, nome) => new RegExp(
    `(?:^|[;:.-]\\s*|\\b(?:COBRANCA|TAXA|REFERENTE|COMPLEMENTO)\\s+(?:DE|DA|A|AO)\\s+)(?:${sigla.split('').join('[. -]*')}\\b|${nome}\\b)`
  ).test(texto);
  return { devolucao, tde: taxa('TDE', 'DIFICULDADE (?:DE )?ENTREGA'), tda: taxa('TDA', 'DIFICULDADE (?:DE )?ACESSO') };
}

async function consultarObservacoesPorCte(chavesCte, executarConsulta) {
  const chaves = [...new Set(chavesCte)].filter((chave) => /^\d{44}$/.test(chave));
  const observacoes = new Map();
  for (let i = 0; i < chaves.length; i += 500) {
    const lote = chaves.slice(i, i + 500);
    const linhas = await executarConsulta(`WITH OBS_CTE AS (
      SELECT IX.CHAVEACESSO, IX.XML,
        ROW_NUMBER() OVER(PARTITION BY IX.CHAVEACESSO
          ORDER BY CASE WHEN IX.STATUS=2 THEN 0 ELSE 1 END, IX.NUARQUIVO DESC) RN
      FROM TGFIXN IX WHERE IX.TIPO='C' AND IX.XML IS NOT NULL
        AND IX.CHAVEACESSO IN (${lote.map((chave) => `'${chave}'`).join(',')})
    )
    SELECT C.CHAVEACESSO,X.OBS,X.OBS_COMPLEMENTAR,X.NATUREZA
    FROM OBS_CTE C, XMLTABLE('(/*:cteProc/*:CTe | /*:CTe)/*:infCte'
      PASSING XMLTYPE(C.XML)
      COLUMNS OBS VARCHAR2(4000) PATH '*:compl/*:xObs',
        OBS_COMPLEMENTAR VARCHAR2(4000) PATH 'substring(string-join(*:compl/*:ObsCont/*:xTexto/text(), " "), 1, 4000)',
        NATUREZA VARCHAR2(120) PATH '*:ide/*:natOp') X
    WHERE C.RN=1`);
    for (const linha of linhas) {
      const textos = [linha.OBS, linha.OBS_COMPLEMENTAR, linha.NATUREZA].map(classificarObservacaoCte);
      observacoes.set(linha.CHAVEACESSO, {
        devolucao: textos.some((t) => t.devolucao), tde: textos.some((t) => t.tde), tda: textos.some((t) => t.tda)
      });
    }
  }
  return observacoes;
}

module.exports = { consultarTdePorCte, consultarTaxasPorCte, consultarObservacoesPorCte, classificarObservacaoCte };
