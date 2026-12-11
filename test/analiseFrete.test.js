const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularFormulaFrete } = require('../api/formulaFrete');
const { filtrosAnalise, sqlPedidos, sqlSimulacoes, sqlFretesReais, simularTabelas, compararFrete, carregarAnaliseFrete } = require('../api/analiseFrete');

const formula = `IF((VLRNOTA*PERCENTUAL/100)>(PESO/1000*VALOR),
  IF((VLRNOTA*PERCENTUAL/100)>VLRMIN,(VLRNOTA*PERCENTUAL/100),VLRMIN),
  IF((PESO/1000*VALOR)>VLRMIN,(PESO/1000*VALOR),VLRMIN))
  +(VLRNOTA*1/100)+(IF((PESO/100)>TRUNC(PESO/100,0),TRUNC(PESO/100,0)+1,TRUNC(PESO/100,0))*2.05)`;
const rota = { NUNOTA: 10, NUCFR: 5, DESCRCALCFRET: 'CARVALIMA', REGIAO: 'R6', CODEVENTO: 2,
  FORMULA: formula, VALOR: 807.53, PERCENTUAL: 2, VLRMIN: 60.57, PESO: 10, VLRNOTA: 400 };

test('calcula fórmula cadastrada com mínimo, percentual e pedágio por fração', () => {
  assert.equal(simularTabelas([rota])[0].valor, 66.62);
  assert.equal(simularTabelas([{ ...rota, PESO: 1000 }])[0].valor, 832.03);
  assert.equal(simularTabelas([{ ...rota, PESO: 100, VLRNOTA: 10000 }])[0].valor, 302.05);
});

test('não executa código e não substitui fórmulas desconhecidas por estimativas', () => {
  for (const texto of ['process.exit()', '1;2', 'UNSUPPORTED(1)', '1/0', 'PESO+NAOEXISTE']) {
    assert.throws(() => calcularFormulaFrete(texto, { PESO: 10 }));
  }
  assert.equal(simularTabelas([{ ...rota, FORMULA: 'EVENTO(1)' }])[0].valor, null);
  assert.equal(simularTabelas([rota, rota])[0].valor, null);
});

test('mantém tabelas alternativas separadas e soma eventos de cada tabela', () => {
  const resultado = simularTabelas([rota, { ...rota, CODEVENTO: 3, FORMULA: '10' }, { ...rota, NUCFR: 6, FORMULA: '40' }]);
  assert.equal(resultado[0].valor, 76.62);
  assert.equal(resultado[1].valor, 40);
});

test('rejeita filtros e identificadores inválidos antes do SQL', () => {
  assert.throws(() => filtrosAnalise({ dataInicial: '2026-02-30', dataFinal: '2026-03-01' }));
  assert.throws(() => filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-02', transportadora: '1 OR 1=1' }));
  assert.deepEqual(filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-02', transportadora: '644,770,644' }).transportadoras, [644, 770]);
  assert.throws(() => filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-02', cteEmitido: 'emitido' }));
  assert.throws(() => sqlSimulacoes(['1 OR 1=1']));
  assert.throws(() => sqlFretesReais([NaN]));
  for (const empresa of ['1 OR 1=1', '-1', '1.5', 'Infinity']) {
    assert.throws(() => filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-02', empresa }), /Empresa inválida/);
  }
  assert.equal(filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-02', empresa: '6' }).empresa, 6);
});

test('filtra empresa antes de paginar e não mistura notas e totais de outra empresa no CT-e', async () => {
  const q = { dataInicial: '2026-01-01', dataFinal: '2026-01-31' };
  const notas = Array.from({ length: 65 }, (_, i) => ({ NUNOTA: i + 1, NUMNOTA: 100 + i,
    CODEMP: i < 35 ? 1 : 6, NOMEEMP: i < 35 ? 'MATRIZ' : 'FILIAL', VLRNOTA: 10, PESO: 1,
    ...(i === 0 || i === 64 ? { CHAVEACESSO: 'cte', CHAVENFE: String(i), NUM_CTE: 999,
      STATUS_IMPORTACAO: 2, REFERENCIAS_TOTAL: 2, FRETE_CTE_TOTAL: 50 } : {}) }));
  let bases = 0;
  const executar = async (sql) => {
    if (sql.startsWith('WITH NOTAS')) { bases++; return notas; }
    return [];
  };
  const todas = await carregarAnaliseFrete(q, executar);
  const filtro = { ...q, consultaId: todas.consultaId, empresa: '1' };
  const matriz = await carregarAnaliseFrete(filtro, executar);
  assert.deepEqual(matriz.empresas, [{ codEmp: 1, nome: 'MATRIZ' }, { codEmp: 6, nome: 'FILIAL' }]);
  assert.equal(matriz.total, 35);
  assert.equal(matriz.linhas.length, 30);
  assert.ok(matriz.linhas.every((n) => n.notasDetalhes.every((d) => d.CODEMP === 1)));
  const compartilhado = matriz.linhas.find((n) => n.ctes.length);
  assert.equal(compartilhado.VLRNOTA, 10);
  assert.equal(compartilhado.grupoIncompleto, true);
  const segunda = await carregarAnaliseFrete({ ...filtro, pagina: 2 }, executar);
  assert.equal(segunda.linhas.length, 5);
  const filial = await carregarAnaliseFrete({ ...filtro, empresa: '6' }, executar);
  assert.equal(filial.total, 30);
  assert.ok(filial.linhas.every((n) => n.notasDetalhes.every((d) => d.CODEMP === 6)));
  const novamente = await carregarAnaliseFrete({ ...filtro, empresa: '' }, executar);
  assert.equal(novamente.total, 64);
  const vazio = await carregarAnaliseFrete({ ...filtro, empresa: '99' }, executar);
  assert.equal(vazio.total, 0);
  assert.equal(vazio.pagina, 1);
  assert.equal(vazio.linhas.length, 0);
  assert.equal(bases, 1);
});

test('busca histórico por cliente sem datas e separa o cache por cliente', async () => {
  const consultas = [];
  const executar = async (sql) => {
    consultas.push(sql);
    return [];
  };
  const primeiro = await carregarAnaliseFrete({ cliente: '1977' }, executar);
  assert.match(consultas[0], /AND CAB\.CODPARC = 1977/);
  assert.doesNotMatch(consultas[0], /CAB\.DTNEG\s*(?:>=|<)\s*TO_DATE/);
  await assert.rejects(carregarAnaliseFrete({ cliente: '1978', consultaId: primeiro.consultaId }, executar), /expirada/);
  await carregarAnaliseFrete({ cliente: "D'Ávila_%" }, executar);
  assert.match(consultas[1], /PAR\.NOMEPARC.*D''Ávila\\_\\%/);
  assert.match(consultas[1], /PAR\.RAZAOSOCIAL/);
});

test('restringe sugestão pela transportadora, região da tabela e cidades da rota', () => {
  const sql = sqlSimulacoes([10]);
  assert.match(sql, /P.CODPARC=CAB.CODPARCTRANSP/);
  assert.match(sql, /F.NUCFR=R.NUCFR AND F.CODREG=R.CODREGDEST/);
  assert.match(sql, /CAB.PESOBRUTO PESO/);
  assert.match(sqlFretesReais([10]), /STATUS_IMPORTACAO/);
  assert.doesNotMatch(sqlFretesReais([10]), /CASE WHEN R\.STATUS_IMPORTACAO=2/);
  assert.match(sqlPedidos(filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-31' })), /PAR.CODPARC, PAR.NOMEPARC CLIENTE/);
  assert.match(sqlPedidos(filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-31' })), /NVL\(EMP.NOMEFANTASIA,EMP.RAZAOSOCIAL\) NOMEEMP/);
  assert.match(sqlPedidos(filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-31' })), /CAB.CODTIPOPER IN \(35,10\)/);
  assert.match(sqlPedidos(filtrosAnalise({ dataInicial: '2026-01-01', dataFinal: '2026-01-31', cteEmitido: 'com', statusCte: 'importado' })), /CASE WHEN IX.STATUS=2/);
});

test('deduplica CT-e, calcula diferença real menos sugerido e não confunde ausência com zero', () => {
  const cte = { CHAVEACESSO: 'chave', FRETE_REAL: 70, COMPARTILHADO: 0 };
  const resultado = compararFrete({}, [cte, cte], [{ valor: 66.62 }]);
  assert.equal(resultado.real, 70);
  assert.equal(resultado.simulacoes[0].diferenca, 3.38);
  assert.equal(compararFrete({}, [], [{ valor: 66.62 }]).simulacoes[0].diferenca, null);
  assert.equal(compararFrete({}, [{ ...cte, FRETE_REAL: null }], [{ valor: 10 }]).real, null);
  assert.equal(compararFrete({}, [{ ...cte, FRETE_REAL: 0 }], [{ valor: 10 }]).simulacoes[0].diferenca, -10);
});

test('usa somente a parcela por peso do CT-e compartilhado em cada pedido', () => {
  const resultado = compararFrete({}, [{ CHAVEACESSO: 'x', FRETE_CTE_TOTAL: 200, FRETE_REAL: 80, COMPARTILHADO: 1 }], [{ valor: 50 }]);
  assert.equal(resultado.real, 80);
  assert.equal(resultado.simulacoes[0].diferenca, 30);
  assert.equal(resultado.ctes[0].FRETE_CTE_TOTAL, 200);
});

test('carrega página com consultas em lote e sem acessar estimativa histórica', async () => {
  const respostas = [[{ NUNOTA: 10, CODPARCTRANSP: 644, TRANSPORTADORA: 'CARVALIMA' }], [rota]];
  let chamadas = 0;
  const resultado = await carregarAnaliseFrete({ dataInicial: '2026-01-01', dataFinal: '2026-01-31' }, async (sql) => {
    assert.match(sql, /^SELECT|^WITH/);
    return respostas[chamadas++];
  });
  assert.equal(chamadas, 2);
  assert.equal(resultado.linhas[0].simulacoes[0].valor, 66.62);
  assert.equal(resultado.transportadoras.length, 1);
});

test('agrupa antes de paginar, pesquisa todo o conjunto e reutiliza páginas', async () => {
  const q = { dataInicial: '2026-01-01', dataFinal: '2026-01-31' };
  const notas = Array.from({ length: 65 }, (_, i) => ({ NUNOTA: i + 1, NUMNOTA: i + 100,
    CODPARC: 654, CLIENTE: 'João', CIDADE: 'Cuiabá', VLRNOTA: 10, PESO: .123,
    ...(i === 0 || i === 64 ? { CHAVEACESSO: 'cte', NUM_CTE: 999, STATUS_IMPORTACAO: 0,
      REFERENCIAS_TOTAL: 2, CHAVENFE: String(i), FRETE_CTE_TOTAL: 50 } : {}) }));
  let bases = 0;
  let consultas = 0;
  const executar = async (sql) => {
    consultas++;
    if (sql.startsWith('WITH NOTAS')) { bases++; return notas; }
    return [];
  };
  const primeira = await carregarAnaliseFrete(q, executar);
  assert.equal(primeira.total, 64);
  assert.equal(primeira.tamanhoPagina, 30);
  assert.equal(primeira.linhas.length, 30);
  assert.equal(primeira.linhas[0].NUNOTA, '1 · 65');
  assert.equal(primeira.linhas[0].VLRNOTA, 20);
  assert.equal(primeira.linhas[0].PESO, .246);
  assert.deepEqual(primeira.linhas[0].notasDetalhes.map((n) => n.NUNOTA), [65, 1]);
  const segunda = await carregarAnaliseFrete({ ...q, pagina: 2, consultaId: primeira.consultaId }, executar);
  assert.equal(segunda.linhas.length, 30);
  const ultima = await carregarAnaliseFrete({ ...q, pagina: 999, consultaId: primeira.consultaId }, executar);
  assert.equal(ultima.pagina, 3);
  assert.equal(ultima.linhas.length, 4);
  assert.equal(new Set([...primeira.linhas, ...segunda.linhas, ...ultima.linhas].map((n) => n.NUNOTA)).size, 64);
  const antes = consultas;
  await carregarAnaliseFrete({ ...q, consultaId: primeira.consultaId }, executar);
  assert.equal(consultas, antes);
  for (const busca of ['999', '164', 'joao', 'cuiaba', '654']) {
    const r = await carregarAnaliseFrete({ ...q, busca, consultaId: primeira.consultaId }, executar);
    assert.ok(r.total > 0);
    if (busca === '164') assert.equal(r.linhas[0].NUNOTA, '1 · 65');
  }
  assert.equal(bases, 1);
  await assert.rejects(carregarAnaliseFrete({ ...q, consultaId: 'expirada' }, executar), /expirada/);
});

test('simula uma única carga com os dados somados das notas e não soma sugestões individuais', () => {
  const { consolidar } = require('../api/analiseFreteConsulta');
  const g = { cte: { FRETE_CTE_TOTAL: 100, REFERENCIAS_TOTAL: 3 },
    notas: [{ NUNOTA: 1, CHAVENFE: 'a', VLRNOTA: 400, PESO: 10 },
      { NUNOTA: 2, CHAVENFE: 'b', VLRNOTA: 400, PESO: 10 }] };
  const dados = new Map([[1, [rota, { ...rota, NUCFR: 6 }]], [2, [rota, { ...rota, NUCFR: 6 }]]]);
  const r = consolidar(g, dados, simularTabelas);
  assert.equal(r.simulacoes.length, 2);
  assert.equal(r.simulacoes[0].valor, 70.62);
  assert.equal(r.simulacoes[0].diferenca, null);
});

test('status salvo é lido em lote por página e os filtros abrangem toda a seleção', async () => {
  const q = { dataInicial: '2026-01-01', dataFinal: '2026-01-31' };
  const notas = Array.from({ length: 31 }, (_, i) => ({
    NUNOTA: i + 1, NUMNOTA: i + 1, CHAVENFE: `chave-${i + 1}`, DATA_PEDIDO: q.dataInicial,
    ENTREGA_PROPRIA: i === 1 ? 1 : 0
  }));
  const executar = async (sql) => sql.startsWith('WITH NOTAS') ? notas : [];
  const carregarStatus = async (lote) => {
    consultas.push(lote.length);
    assert.deepEqual(lote[0], { NUNOTA: 1, CHAVE_RASTREIO: 'chave-1', DATA_RASTREIO: q.dataInicial, ENTREGA_PROPRIA: 0 });
    return new Map(lote.filter(({ NUNOTA }) => [1, 31].includes(NUNOTA))
      .map(({ NUNOTA }) => [NUNOTA, NUNOTA === 31 ? 'ENTREGUE' : 'EM_ANDAMENTO']));
  };
  const consultas = [];
  const primeira = await carregarAnaliseFrete(q, executar, carregarStatus);
  assert.equal(primeira.linhas[0].notasDetalhes[0].rastreamento, 'EM_ANDAMENTO');
  assert.equal(primeira.linhas[1].notasDetalhes[0].rastreamento, 'NAO_GERADO');
  const contexto = { ...q, consultaId: primeira.consultaId };
  const opcoes = await carregarAnaliseFrete({ ...contexto, opcoesColuna: 'rastreio' }, executar, carregarStatus);
  assert.deepEqual(opcoes.valores, ['Em andamento', 'Entregue', 'Não gerado', 'Sem chave de NF-e']);
  const filtrada = await carregarAnaliseFrete(
    { ...contexto, filtrosColunas: { rastreio: ['Entregue'] } }, executar, carregarStatus
  );
  assert.equal(filtrada.total, 1);
  assert.equal(filtrada.linhas[0].notasDetalhes[0].NUNOTA, 31);
  assert.equal(filtrada.linhas[0].notasDetalhes[0].rastreamento, 'ENTREGUE');
  assert.deepEqual(consultas, [30, 31, 31]);
});

test('opções, filtros e ordenação de coluna incluem notas além da primeira página', async () => {
  const q = { dataInicial: '2026-01-01', dataFinal: '2026-01-31' };
  const notas = Array.from({ length: 65 }, (_, i) => ({
    NUNOTA: i + 1, NUMNOTA: i + 1, CIDADE: i === 64 ? 'Destino da última página' : 'Outro destino'
  }));
  let bases = 0;
  let simulacoes = 0;
  const executar = async (sql) => {
    if (sql.startsWith('WITH NOTAS')) { bases++; return notas; }
    simulacoes++;
    return [];
  };
  const primeira = await carregarAnaliseFrete(q, executar);
  const contexto = { ...q, consultaId: primeira.consultaId };
  const antes = simulacoes;
  const opcoes = await carregarAnaliseFrete({ ...contexto, opcoesColuna: 'destino' }, executar);
  assert.deepEqual(opcoes.valores, ['Destino da última página', 'Outro destino']);
  assert.equal(simulacoes, antes);
  const filtrada = await carregarAnaliseFrete({
    ...contexto, filtrosColunas: { destino: ['Destino da última página'] }, pagina: 2
  }, executar);
  assert.equal(filtrada.total, 1);
  assert.equal(filtrada.pagina, 1);
  assert.equal(filtrada.linhas[0].NUMNOTA, '65');
  const ordenada = await carregarAnaliseFrete({ ...contexto, ordemColuna: { coluna: 'nota', direcao: 'desc' } }, executar);
  assert.equal(ordenada.linhas[0].NUMNOTA, '65');
  assert.equal(ordenada.linhas.length, 30);
  const exportada = await carregarAnaliseFrete({
    ...contexto, exportar: true, filtrosColunas: { destino: ['Outro destino'] },
    ordemColuna: { coluna: 'nota', direcao: 'desc' }
  }, executar);
  assert.equal(exportada.linhas.length, 64);
  assert.equal(exportada.linhas[0].NUMNOTA, '64');
  assert.equal(exportada.linhas.at(-1).NUMNOTA, '1');
  const { gerarAnaliseFreteExcel } = require('../api/analiseFreteExcel');
  const xlsx = gerarAnaliseFreteExcel(exportada.linhas);
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');
  assert.match(xlsx.toString('utf8'), /<autoFilter ref="A1:P65"/);
  assert.doesNotMatch(xlsx.toString('utf8'), /Destino da última página/);
  assert.equal(bases, 1);
});

test('mostra e filtra a TDE pelo CT-e, inclusive fora da primeira página', async () => {
  const q = { dataInicial: '2026-01-01', dataFinal: '2026-01-31' };
  const chave = '1'.repeat(44);
  const notas = Array.from({ length: 31 }, (_, i) => ({ NUNOTA: i + 1, NUMNOTA: i + 1 }));
  Object.assign(notas[30], { CHAVEACESSO: chave, NUM_CTE: 123, FRETE_CTE_TOTAL: 300 });
  let consultasXml = 0;
  const executar = async (sql) => {
    if (sql.startsWith('WITH NOTAS')) return notas;
    if (!sql.startsWith('WITH XML_CTE')) return [];
    consultasXml++;
    assert.ok(sql.includes(chave));
    return [{ CHAVEACESSO: chave, VALOR_TDE: 42.5 }];
  };
  const primeira = await carregarAnaliseFrete(q, executar);
  assert.equal(consultasXml, 0);
  assert.equal(primeira.linhas[0].valorTde, null);
  const contexto = { ...q, consultaId: primeira.consultaId };
  const { valores } = await carregarAnaliseFrete({ ...contexto, opcoesColuna: 'tde' }, executar);
  assert.equal(valores.length, 2);
  assert.equal(valores[0], '—');
  const filtrada = await carregarAnaliseFrete({ ...contexto, filtrosColunas: { tde: [valores[1]] } }, executar);
  assert.equal(filtrada.total, 1);
  assert.equal(filtrada.linhas[0].valorTde, 42.5);
  assert.equal(filtrada.linhas[0].real, 300);
  assert.equal(consultasXml, 1);
});

test('marca TDA somente quando cobrada e filtra e ordena em todas as páginas sem repetir consulta de taxas', async () => {
  const q = { dataInicial: '2026-01-01', dataFinal: '2026-01-31' };
  const chave = '2'.repeat(44);
  const notas = Array.from({ length: 31 }, (_, i) => ({ NUNOTA: i + 1, NUMNOTA: i + 1 }));
  Object.assign(notas[30], { CHAVEACESSO: chave, NUM_CTE: 321, FRETE_CTE_TOTAL: 300 });
  let consultasXml = 0;
  const executar = async (sql) => {
    if (sql.startsWith('WITH NOTAS')) return notas;
    if (!sql.startsWith('WITH XML_CTE')) return [];
    consultasXml++;
    assert.match(sql, /VALOR_TDE/);
    assert.match(sql, /VALOR_TDA/);
    return [{ CHAVEACESSO: chave, VALOR_TDE: 25, VALOR_TDA: 80 }];
  };
  const primeira = await carregarAnaliseFrete(q, executar);
  const contexto = { ...q, consultaId: primeira.consultaId };
  assert.equal(primeira.linhas[0].valorTda, null);
  const { valores } = await carregarAnaliseFrete({ ...contexto, opcoesColuna: 'tda' }, executar);
  assert.equal(valores[0], '—');
  assert.match(valores[1], /80,00/);
  const filtrada = await carregarAnaliseFrete({ ...contexto, filtrosColunas: { tda: [valores[1]] } }, executar);
  assert.equal(filtrada.total, 1);
  assert.equal(filtrada.linhas[0].valorTda, 80);
  assert.equal(filtrada.linhas[0].valorTde, 25);
  const ordenada = await carregarAnaliseFrete({ ...contexto, ordemColuna: { coluna: 'tda', direcao: 'desc' } }, executar);
  assert.equal(ordenada.linhas[0].NUMNOTA, '31');
  const exportada = await carregarAnaliseFrete({ ...contexto, exportar: true, filtrosColunas: { tda: [valores[1]] } }, executar);
  const { gerarAnaliseFreteExcel } = require('../api/analiseFreteExcel');
  const xml = gerarAnaliseFreteExcel(exportada.linhas).toString('utf8');
  assert.match(xml, /<c r="N2"[^>]*><v>80<\/v>/);
  assert.match(xml, /<c r="O2"[^>]*><v>300<\/v>/);
  assert.equal(consultasXml, 1);
});
