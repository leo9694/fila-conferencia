const { consultarTaxasPorCte } = require('./tdeCte');
const { TOPS_FATURAMENTO, sqlRotasFrete, sqlSimulacoes, simularTabelas, sqlFretesReais, compararFrete } = require('./analiseFrete');
const { sqlEscopoNotas } = require('./analiseFreteConsulta');
const { validarPeriodoTransporte } = require('./transporteDashboard');
const { lerColunas, compararColuna } = require('./analiseFreteColunas');
const { textosRastreio, statusRastreioNota, sqlCargaRastreio, sqlEntregaPropria } = require('./freteRastreamento');

const tamanhoPagina = 30;
const statusNotas = "'A','P','L'";
const alteracoesPorParceiro = new Set();
const moeda = (v) => v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const numero = (v) => v == null ? '—' : Number(v).toLocaleString('pt-BR');
const tabelaFrete = (coluna) => typeof coluna === 'string' && /^tabela:[1-9]\d{0,14}$/.test(coluna);
const camposGrade = {
  nota: (n) => Number(n.NUMNOTA) > 0 ? String(n.NUMNOTA) : '—',
  rastreio: (n, status) => textosRastreio[status || statusRastreioNota(n)],
  cliente: (n) => [n.CODPARC, n.CLIENTE].filter(Boolean).join(' - ') || '—',
  data: (n) => n.DATA_FATURAMENTO || '—',
  destino: (n) => [n.CIDADE, n.UF].filter(Boolean).join(' / ') || '—',
  venda: (n) => moeda(n.VLRNOTA),
  peso: (n) => numero(n.PESO),
  volumes: (n) => numero(n.QTDVOL)
};

function podeAlterarTransportadora(nota) {
  return ['A', 'P'].includes(nota.STATUSNOTA) && !(Number(nota.ORDEMCARGA) > 0);
}

function sqlTransportadoras() {
  return `JOIN TGFCFP CFP ON CFP.NUCFR=T.NUCFR
    JOIN TGFPAR TRA ON TRA.CODPARC=CFP.CODPARC AND TRA.ATIVO='S' AND TRA.TRANSPORTADORA='S'`;
}

function filtrosDefinicaoFrete(query) {
  const cliente = String(query.cliente ?? '').trim();
  const empresa = Number(query.empresa || 0);
  const pagina = Number(query.pagina || 1);
  if (cliente.length > 120 || (/^\d+$/.test(cliente) && (!Number.isSafeInteger(Number(cliente)) || Number(cliente) <= 0))) {
    throw new Error('Informe um código ou nome de parceiro válido.');
  }
  if (!Number.isSafeInteger(empresa) || empresa < 0) throw new Error('Informe uma empresa válida.');
  if (!Number.isSafeInteger(pagina) || pagina < 1 || pagina > 100000) throw new Error('Página inválida.');
  const grade = lerColunas(query, (coluna) => Object.hasOwn(camposGrade, coluna) || tabelaFrete(coluna));
  return { ...validarPeriodoTransporte(query.dataInicial, query.dataFinal), cliente, empresa, pagina, grade };
}

function sqlNotas(filtros, incluirCarga = false) {
  return `FROM TGFCAB CAB
    LEFT JOIN TGFPAR PAR ON PAR.CODPARC=CAB.CODPARC
    ${incluirCarga ? sqlCargaRastreio() : ''}
    WHERE CAB.TIPMOV='V' AND CAB.STATUSNOTA IN (${statusNotas}) AND CAB.CODTIPOPER IN (${TOPS_FATURAMENTO.join(',')})
      ${sqlEscopoNotas({ ...filtros, cliente: '' })}
      ${filtros.cliente ? sqlEscopoNotas(filtros) : ''}
      ${filtros.empresa ? `AND CAB.CODEMP=${filtros.empresa}` : ''}`;
}

const chaveNota = `(SELECT MAX(NFE.CHAVENFE) FROM TGFNFE NFE WHERE NFE.NUNOTA=CAB.NUNOTA)`;

async function listarNotasRastreamento(filtros, executarConsulta, obterStatus) {
  if (filtros.grade?.filtros.length) {
    const { notas } = await selecionarGrade(filtros, executarConsulta, obterStatus);
    return notas;
  }
  const notas = [];
  for (let ultimoId = 0; ;) {
    const lote = await executarConsulta(`SELECT CAB.NUNOTA, ${chaveNota} CHAVE_RASTREIO,
      TO_CHAR(CAB.DTNEG,'YYYY-MM-DD') DATA_RASTREIO, ${sqlEntregaPropria()} ENTREGA_PROPRIA
      ${sqlNotas(filtros, true)} AND CAB.NUNOTA>${ultimoId}
      ORDER BY CAB.NUNOTA FETCH NEXT 500 ROWS ONLY`);
    notas.push(...lote);
    if (lote.length < 500) return notas;
    const proximoId = Number(lote.at(-1).NUNOTA);
    if (!Number.isSafeInteger(proximoId) || proximoId <= ultimoId) throw new Error('Nota inválida no lote de rastreamento.');
    ultimoId = proximoId;
  }
}

function sqlGrade(filtros, offset, limite) {
  return `WITH NOTAS AS (
    SELECT CAB.NUNOTA, CAB.NUMNOTA, CAB.CODEMP, CAB.ORDEMCARGA, CAB.CODPARC, CAB.DTNEG, CAB.DTFATUR,
      CAB.VLRNOTA, CAB.PESOBRUTO PESO, CAB.QTDVOL, CAB.STATUSNOTA, CAB.CODPARCTRANSP,
      COALESCE(PAR.NOMEPARC, PAR.RAZAOSOCIAL) CLIENTE, PAR.CODCID, COUNT(*) OVER () TOTAL_NOTAS,
      ${chaveNota} CHAVE_RASTREIO
    ${sqlNotas(filtros)}
    ORDER BY CAB.DTNEG DESC, CAB.NUNOTA DESC
    OFFSET ${offset} ROWS FETCH NEXT ${limite} ROWS ONLY
  )
  SELECT N.NUNOTA, N.NUMNOTA, N.ORDEMCARGA, N.CODPARC, N.CLIENTE, CID.NOMECID CIDADE, UF.UF,
    N.VLRNOTA, N.PESO, N.QTDVOL, TO_CHAR(N.DTNEG,'DD/MM/YYYY') DATA_NOTA,
    TO_CHAR(N.DTFATUR,'DD/MM/YYYY') DATA_FATURAMENTO,
    N.TOTAL_NOTAS, N.CHAVE_RASTREIO, TO_CHAR(N.DTNEG,'YYYY-MM-DD') DATA_RASTREIO,
    N.STATUSNOTA, N.CODPARCTRANSP, COALESCE(TRN.NOMEPARC, TRN.RAZAOSOCIAL) TRANSPORTADORA_NOTA,
    COALESCE(TRA.NOMEPARC, TRA.RAZAOSOCIAL) TRANSPORTADORA_CARGA, ${sqlEntregaPropria('N')} ENTREGA_PROPRIA
  FROM NOTAS N LEFT JOIN TSICID CID ON CID.CODCID=N.CODCID
  LEFT JOIN TSIUFS UF ON UF.CODUF=CID.UF
  ${sqlCargaRastreio('N')}
  LEFT JOIN TGFPAR TRA ON TRA.CODPARC=ORD.CODPARCTRANSP
  LEFT JOIN TGFPAR TRN ON TRN.CODPARC=N.CODPARCTRANSP
  ORDER BY N.DTNEG DESC, N.NUNOTA DESC`;
}

async function obterSugestoes(notas, executarConsulta) {
  const sugestoes = new Map();
  for (let i = 0; i < notas.length; i += 500) {
    const ids = notas.slice(i, i + 500).map((nota) => Number(nota.NUNOTA));
    const rotas = await executarConsulta(sqlSimulacoes(ids, { porTransportadora: false }));
    const porNota = new Map(ids.map((id) => [id, []]));
    for (const rota of rotas) porNota.get(Number(rota.NUNOTA))?.push(rota);
    for (const [id, registros] of porNota) {
      sugestoes.set(id, simularTabelas(registros).map(({ codigo, valor, regiao }) => ({ codigo, valor, regiao })));
    }
  }
  return sugestoes;
}

async function selecionarGrade(filtros, executarConsulta, obterStatus) {
  const { filtros: filtrosColunas, ordem, opcoes } = filtros.grade;
  const notas = [];
  for (let offset = 0; ; offset += 500) {
    const lote = await executarConsulta(sqlGrade(filtros, offset, 500));
    notas.push(...lote);
    if (lote.length < 500) break;
  }
  const usadas = opcoes ? [opcoes] : [...filtrosColunas.map(([coluna]) => coluna), ordem?.coluna];
  const [sugestoes, rastreamentos] = await Promise.all([
    usadas.some(tabelaFrete) ? obterSugestoes(notas, executarConsulta) : null,
    usadas.includes('rastreio') ? obterStatus(notas) : null
  ]);
  const valor = (nota, coluna) => {
    if (!tabelaFrete(coluna)) return camposGrade[coluna](nota, rastreamentos?.get(nota.NUNOTA));
    const sugestao = sugestoes.get(Number(nota.NUNOTA))?.find((s) => String(s.codigo) === coluna.slice(7));
    return sugestao ? (sugestao.valor == null ? 'Indisponível' : moeda(sugestao.valor)) : '—';
  };
  const comparar = (coluna, a, b) => compararColuna(tabelaFrete(coluna) ? 'venda' : coluna, a, b);
  if (opcoes) return { valores: [...new Set(notas.map((nota) => valor(nota, opcoes)))].sort((a, b) => comparar(opcoes, a, b)) };
  const selecionadas = notas.filter((nota) => filtrosColunas.every(([coluna, valores]) => valores.has(valor(nota, coluna))));
  if (ordem) {
    const chaves = new Map(selecionadas.map((nota) => [nota, valor(nota, ordem.coluna)]));
    selecionadas.sort((a, b) => comparar(ordem.coluna, chaves.get(a), chaves.get(b)) * (ordem.direcao === 'asc' ? 1 : -1));
  }
  return { notas: selecionadas, sugestoes, rastreamentos };
}

async function consultarDefinicaoFrete(filtros, executarConsulta, obterStatus = async () => new Map()) {
  let { pagina } = filtros;
  let notas, total, temMais, sugestoesSalvas, rastreamentosSalvos;
  const grade = filtros.grade;
  if (grade && (grade.filtros.length || grade.ordem || grade.opcoes)) {
    const selecao = await selecionarGrade(filtros, executarConsulta, obterStatus);
    if (grade.opcoes) return selecao;
    total = selecao.notas.length;
    pagina = Math.min(pagina, Math.max(1, Math.ceil(total / tamanhoPagina)));
    notas = selecao.notas.slice((pagina - 1) * tamanhoPagina, pagina * tamanhoPagina);
    temMais = pagina * tamanhoPagina < total;
    sugestoesSalvas = selecao.sugestoes;
    rastreamentosSalvos = selecao.rastreamentos;
  } else {
    const registros = await executarConsulta(sqlGrade(filtros, (pagina - 1) * tamanhoPagina, tamanhoPagina + 1));
    notas = registros.slice(0, tamanhoPagina);
    total = Number(notas[0]?.TOTAL_NOTAS || 0);
    temMais = registros.length > tamanhoPagina;
  }
  if (!notas.length && !grade?.filtros.length && !grade?.ordem) {
    const totais = pagina > 1 ? await executarConsulta(`SELECT COUNT(*) TOTAL_NOTAS ${sqlNotas(filtros)}`) : [];
    return { pagina, total: Number(totais[0]?.TOTAL_NOTAS || 0), temMais: false, colunas: [], linhas: [] };
  }
  const [tabelas, sugestoes, rastreamentos] = await Promise.all([
    executarConsulta(`WITH DESTINOS AS (
      SELECT DISTINCT CAB.CODEMP, CAB.CODPARC ${sqlNotas(filtros)}
    )
    SELECT DISTINCT T.NUCFR, T.DESCRCALCFRET
    ${sqlRotasFrete({ porTransportadora: false, porDestinos: true })}
    ORDER BY T.NUCFR`),
    sugestoesSalvas || obterSugestoes(notas, executarConsulta),
    rastreamentosSalvos || obterStatus(notas)
  ]);
  const colunas = tabelas.map((tabela) => ({ codigo: tabela.NUCFR, nome: tabela.DESCRCALCFRET }));
  const linhas = notas.map((registro) => {
    const { TOTAL_NOTAS, CHAVE_RASTREIO, DATA_RASTREIO, ...nota } = registro;
    return {
      ...nota,
      rastreamento: rastreamentos.get(nota.NUNOTA) || statusRastreioNota(registro),
      sugestoes: sugestoes.get(Number(nota.NUNOTA)) || []
    };
  });
  const codigos = [...new Set(linhas.filter(podeAlterarTransportadora).flatMap((nota) =>
    nota.sugestoes.filter((sugestao) => sugestao.valor != null).map((sugestao) => Number(sugestao.codigo))))];
  const transportadoras = codigos.length ? await executarConsulta(`SELECT DISTINCT T.NUCFR, TRA.CODPARC,
    COALESCE(TRA.NOMEPARC, TRA.RAZAOSOCIAL) TRANSPORTADORA
    FROM TGFCFR T ${sqlTransportadoras()}
    WHERE T.NUCFR IN (${codigos.join(',')}) ORDER BY T.NUCFR, TRA.CODPARC`) : [];
  return { pagina, total, temMais, colunas, linhas, transportadoras };
}

async function alterarTransportadoraDefinicaoFrete(dados, { executarConsulta, atualizarRegistro, salvarRegistro }) {
  const ids = [dados.nunota, dados.tabela, dados.transportadora].map(Number);
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw Object.assign(new Error('Nota, tabela ou transportadora inválida.'), { statusCode: 400 });
  }
  const [nunota, tabela, transportadora] = ids;
  const consultarNota = async () => (await executarConsulta(`SELECT CAB.CODPARC, CAB.STATUSNOTA, CAB.ORDEMCARGA,
    CAB.CODPARCTRANSP, CPL.CODPARC COMPLEMENTO, CPL.CODPARCTRANSP PREFERENCIAL
    FROM TGFCAB CAB LEFT JOIN TGFCPL CPL ON CPL.CODPARC=CAB.CODPARC
    WHERE CAB.NUNOTA=${nunota} AND CAB.TIPMOV='V' AND CAB.CODTIPOPER IN (${TOPS_FATURAMENTO.join(',')})`))[0];
  const nota = await consultarNota();
  if (!nota || !podeAlterarTransportadora(nota)) {
    throw Object.assign(new Error('A nota precisa estar sem confirmação e sem ordem de carga.'), { statusCode: 409 });
  }
  const parceiro = Number(nota.CODPARC);
  if (alteracoesPorParceiro.has(parceiro)) {
    throw Object.assign(new Error('Já existe uma alteração de transportadora para este parceiro.'), { statusCode: 409 });
  }
  alteracoesPorParceiro.add(parceiro);
  try {
    const [rotas, opcoes] = await Promise.all([
      executarConsulta(sqlSimulacoes([nunota], { porTransportadora: false })),
      executarConsulta(`SELECT COALESCE(TRA.NOMEPARC, TRA.RAZAOSOCIAL) TRANSPORTADORA
        FROM TGFCFR T ${sqlTransportadoras()} WHERE T.NUCFR=${tabela} AND TRA.CODPARC=${transportadora}`)
    ]);
    if (!opcoes.length || !simularTabelas(rotas).some((opcao) => Number(opcao.codigo) === tabela && opcao.valor != null)) {
      throw Object.assign(new Error('A transportadora não está disponível para esta sugestão.'), { statusCode: 409 });
    }
    const atual = await consultarNota();
    if (!atual || !podeAlterarTransportadora(atual) || Number(atual.CODPARC) !== parceiro) {
      throw Object.assign(new Error('A nota mudou no Sankhya. Atualize a consulta.'), { statusCode: 409 });
    }
    const campos = { CODPARCTRANSP: transportadora };
    if (Number(atual.CODPARCTRANSP) !== transportadora) {
      await atualizarRegistro('CabecalhoNota', { NUNOTA: nunota }, campos);
    }
    try {
      if (Number(atual.PREFERENCIAL) !== transportadora) {
        if (atual.COMPLEMENTO != null) await atualizarRegistro('ComplementoParc', { CODPARC: parceiro }, campos);
        else await salvarRegistro('ComplementoParc', { CODPARC: parceiro, ...campos });
      }
    } catch (erro) {
      console.error('Erro ao salvar transportadora preferencial:', erro.message);
      return { codigo: transportadora, nome: opcoes[0].TRANSPORTADORA, preferencialAtualizada: false };
    }
    return { codigo: transportadora, nome: opcoes[0].TRANSPORTADORA, preferencialAtualizada: true };
  } finally {
    alteracoesPorParceiro.delete(parceiro);
  }
}

async function consultarHistoricoDefinicaoFrete(nunota, executarConsulta) {
  const pedidos = await executarConsulta(`SELECT CAB.NUNOTA, CAB.NUMNOTA, CAB.VLRNOTA,
    COALESCE(TRA.NOMEPARC, TRA.RAZAOSOCIAL) TRANSPORTADORA,
    TO_CHAR(CAB.DTNEG,'DD/MM/YYYY') DATA_NOTA
    FROM TGFCAB ATUAL JOIN TGFCAB CAB ON CAB.CODPARC=ATUAL.CODPARC
    LEFT JOIN TGFPAR TRA ON TRA.CODPARC=CAB.CODPARCTRANSP
    WHERE ATUAL.NUNOTA=${nunota} AND ATUAL.TIPMOV='V' AND ATUAL.STATUSNOTA IN (${statusNotas})
      AND ATUAL.CODTIPOPER IN (${TOPS_FATURAMENTO.join(',')})
      AND CAB.TIPMOV='V' AND CAB.STATUSNOTA='L' AND CAB.CODTIPOPER=35
      AND (CAB.DTNEG < ATUAL.DTNEG OR (CAB.DTNEG=ATUAL.DTNEG AND CAB.NUNOTA < ATUAL.NUNOTA))
    ORDER BY CAB.DTNEG DESC, CAB.NUNOTA DESC
    FETCH FIRST 3 ROWS ONLY`);
  if (!pedidos.length) return [];

  const ids = pedidos.map((pedido) => Number(pedido.NUNOTA));
  const [{ fretes, taxasPorCte }, rotas] = await Promise.all([
    executarConsulta(sqlFretesReais(ids)).then(async (fretes) => ({
      fretes, taxasPorCte: await consultarTaxasPorCte(fretes, executarConsulta)
    })),
    executarConsulta(sqlSimulacoes(ids, { porTransportadora: false }))
  ]);
  return pedidos.map((pedido) => {
    const id = Number(pedido.NUNOTA);
    const registros = fretes.filter((frete) => Number(frete.PEDIDO) === id);
    const sugestoes = simularTabelas(rotas.filter((rota) => Number(rota.NUNOTA) === id))
      .map(({ codigo, tabela, valor }) => ({ codigo, nome: tabela, valor }));
    const { real, ctes } = compararFrete(pedido, registros, []);
    const documentosCte = ctes.filter(({ CHAVEACESSO }) => /^\d{44}$/.test(CHAVEACESSO))
      .map(({ CHAVEACESSO, NUM_CTE }) => ({ chave: CHAVEACESSO, numero: NUM_CTE }));
    const todosDetalhados = ctes.length > 0 && ctes.every((cte) => taxasPorCte.get(cte.CHAVEACESSO)?.tde != null);
    const totalTde = ctes.reduce((total, cte) => total + (taxasPorCte.get(cte.CHAVEACESSO)?.tde || 0), 0);
    const tdaDetalhada = ctes.length > 0 && ctes.every((cte) => taxasPorCte.get(cte.CHAVEACESSO)?.tda != null);
    const totalTda = ctes.reduce((total, cte) => total + (taxasPorCte.get(cte.CHAVEACESSO)?.tda || 0), 0);
    return { ...pedido, freteReal: real, documentosCte, sugestoes,
      temTde: totalTde > 0 ? true : todosDetalhados ? false : null,
      valorTde: todosDetalhados && totalTde > 0 ? totalTde / 100 : null,
      valorTda: tdaDetalhada && totalTda > 0 ? totalTda / 100 : null };
  });
}

module.exports = { filtrosDefinicaoFrete, consultarDefinicaoFrete, consultarHistoricoDefinicaoFrete,
  alterarTransportadoraDefinicaoFrete, listarNotasRastreamento };
