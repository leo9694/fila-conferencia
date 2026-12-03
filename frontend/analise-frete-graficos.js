(function () {
  const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const numero = (v) => Number(v || 0).toLocaleString('pt-BR');
  const percentual = (v, total) => `${(total > 0 ? v / total * 100 : 0).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  const pesoFrete = (dados) => dados.faturado > 0 && dados.fretesSemValor === 0
    ? dados.frete / dados.faturado * 100 : null;
  const formatarPesoFrete = (valor) => valor == null ? '—'
    : valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  const cores = { tde: '#087f6d', tda: '#df9438', ambas: '#5379b3', sem: '#b7ccc6', desconhecido: '#d8dee4' };
  let dialogo;
  let corpo;
  let requisicao;
  const criar = (tag, classe, texto) => {
    const el = document.createElement(tag);
    if (classe) el.className = classe;
    if (texto != null) el.textContent = texto;
    return el;
  };
  function cartao(titulo) {
    const secao = criar('section', 'frete-graficos-cartao');
    secao.append(criar('h3', '', titulo));
    return secao;
  }
  function barra(nome, valor, maximo, cor, formatar = moeda) {
    const linha = criar('div', 'frete-graficos-barra');
    const rotulo = criar('div', 'frete-graficos-barra-rotulo');
    rotulo.append(criar('span', '', nome), criar('strong', '', formatar(valor)));
    const trilho = criar('div', 'frete-graficos-trilho');
    const medida = criar('div');
    medida.style.width = `${Math.max(0, Math.min(100, maximo > 0 ? valor / maximo * 100 : 0))}%`;
    medida.style.background = cor;
    trilho.append(medida);
    linha.title = `${nome}: ${formatar(valor)}`;
    linha.append(rotulo, trilho);
    return linha;
  }
  function renderizar(r) {
    corpo.replaceChildren();
    if (!r.totalCtes) {
      corpo.append(criar('p', 'frete-graficos-vazio', 'Nenhum CT-e nos filtros atuais.'));
      return;
    }
    const indicadores = criar('div', 'frete-graficos-indicadores');
    for (const [titulo, valor, detalhe, tipo] of [
      ['Total faturado', moeda(r.faturado), 'Notas de venda com CT-e', ''],
      ['CT-es analisados', numero(r.totalCtes), r.notasSemCte ? `${numero(r.notasSemCte)} notas sem CT-e` : '', ''],
      ['Frete total', r.fretesSemValor < r.totalCtes ? moeda(r.frete) : '—',
        r.fretesSemValor ? `${numero(r.fretesSemValor)} sem valor de frete`
          : pesoFrete(r) == null ? '' : `${formatarPesoFrete(pesoFrete(r))} do faturamento`, ''],
      ...['tde', 'tda'].map((tipo) => {
        const taxa = r[tipo];
        const detalhe = taxa.conhecidos
          ? taxa.quantidade ? `${numero(taxa.quantidade)} CT-es · média ${moeda(taxa.valor / taxa.quantidade)}` : 'Sem cobranças identificadas'
          : 'Dados indisponíveis';
        return [`Total ${tipo.toUpperCase()}`, taxa.conhecidos ? moeda(taxa.valor) : '—', detalhe, `is-${tipo}`];
      })
    ]) {
      const item = criar('div', `frete-graficos-indicador ${tipo}`);
      item.append(criar('span', '', titulo), criar('strong', '', valor));
      if (detalhe) item.append(criar('small', '', detalhe));
      indicadores.append(item);
    }
    corpo.append(indicadores);
    const custos = cartao('Frete sobre o faturamento');
    const total = pesoFrete(r);
    custos.append(criar('p', 'frete-graficos-ajuda',
      'O percentual indica quanto se gasta com frete a cada R$ 100 faturados. O total usa todas as notas de venda da seleção com CT-e. Cada transportadora usa o faturamento das notas vinculadas a ela, por isso pode ficar acima ou abaixo do total.'));
    if (total == null) custos.append(criar('p', 'frete-graficos-ajuda', 'Percentual geral indisponível para esta seleção.'));
    const emissores = r.transportadoras.map(t => ({ ...t, percentual: pesoFrete(t) }))
      .filter(t => t.percentual != null).sort((a, b) => b.percentual - a.percentual).slice(0, 8);
    const linhas = total == null ? emissores : [
      { nome: 'Total da seleção', percentual: total, frete: r.frete, faturado: r.faturado, geral: true }, ...emissores
    ];
    if (linhas.length) {
      const comparacao = criar('div', 'frete-graficos-custos');
      const escala = Math.max(0, ...linhas.map(t => t.percentual));
      for (const t of linhas) {
        const linha = barra(t.nome, t.percentual, escala, t.geral ? cores.ambas : cores.tde, formatarPesoFrete);
        linha.append(criar('small', 'frete-graficos-custos-base', `${moeda(t.frete)} de frete sobre ${moeda(t.faturado)} faturados`));
        comparacao.append(linha);
      }
      custos.append(comparacao);
    }
    if (!emissores.length) {
      custos.append(criar('p', 'frete-graficos-vazio', 'Nenhuma transportadora com base para calcular o percentual.'));
    }
    corpo.append(custos);
    const grade = criar('div', 'frete-graficos-grade');
    const incidencia = cartao('Frequência das taxas');
    const itens = [
      ['Somente TDE', r.incidencia.somenteTde, cores.tde], ['Somente TDA', r.incidencia.somenteTda, cores.tda],
      ['TDE e TDA', r.incidencia.ambas, cores.ambas], ['Sem TDE/TDA', r.incidencia.semTaxas, cores.sem],
      ['Dados indisponíveis', r.incidencia.indisponivel, cores.desconhecido]
    ];
    let acumulado = 0;
    const faixas = itens.map(([, valor, cor]) => {
      const inicio = acumulado; acumulado += valor / r.totalCtes * 100;
      return `${cor} ${inicio}% ${acumulado}%`;
    });
    const distribuicao = criar('div', 'frete-graficos-distribuicao');
    const donut = criar('div', 'frete-graficos-donut');
    donut.style.background = `conic-gradient(${faixas.join(',')})`;
    donut.setAttribute('role', 'img');
    donut.setAttribute('aria-label', itens.map(([nome, valor]) => `${nome}: ${numero(valor)} CT-es`).join('; '));
    const centro = criar('div'); centro.append(criar('strong', '', numero(r.totalCtes)), criar('small', '', 'CT-es'));
    donut.append(centro);
    const legenda = criar('div', 'frete-graficos-legenda');
    for (const [nome, valor, cor] of itens) {
      const item = criar('div');
      const ponto = criar('i'); ponto.style.background = cor;
      item.append(ponto, criar('span', '', nome), criar('strong', '', `${numero(valor)} · ${percentual(valor, r.totalCtes)}`));
      item.title = `${nome}: ${numero(valor)} CT-es`; legenda.append(item);
    }
    distribuicao.append(donut, legenda); incidencia.append(distribuicao);
    const composicao = cartao('Participação no frete');
    if (r.composicao.ctes && r.composicao.frete > 0) {
      composicao.append(criar('p', 'frete-graficos-ajuda', `${numero(r.composicao.ctes)} CT-es na base de cálculo`));
      const trilho = criar('div', 'frete-graficos-composicao');
      const legendaComposicao = criar('div', 'frete-graficos-legenda');
      for (const [nome, valor, cor] of [['TDE', r.composicao.tde, cores.tde], ['TDA', r.composicao.tda, cores.tda], ['Demais componentes', r.composicao.outros, cores.sem]]) {
        const segmento = criar('span'); segmento.style.width = `${valor / r.composicao.frete * 100}%`;
        segmento.style.background = cor; segmento.title = `${nome}: ${moeda(valor)} · ${percentual(valor, r.composicao.frete)}`;
        trilho.append(segmento);
        const item = criar('div');
        const ponto = criar('i'); ponto.style.background = cor;
        item.append(ponto, criar('span', '', nome), criar('strong', '', `${moeda(valor)} · ${percentual(valor, r.composicao.frete)}`));
        legendaComposicao.append(item);
      }
      composicao.append(trilho, legendaComposicao);
    } else composicao.append(criar('p', 'frete-graficos-vazio', 'Composição do frete indisponível.'));
    grade.append(incidencia, composicao);
    corpo.append(grade);
    const ranking = criar('section', 'frete-graficos-cartao');
    const topoRanking = criar('header', 'frete-graficos-cartao-topo');
    topoRanking.append(criar('h3', '', 'Taxas por transportadora'));
    const botoes = criar('div', 'frete-graficos-alternar');
    const grafico = criar('div', 'frete-graficos-ranking');
    const valor = criar('button', '', 'Valores (R$)'); valor.type = 'button';
    const quantidade = criar('button', '', 'Quantidade'); quantidade.type = 'button';
    const desenhar = (porQuantidade) => {
      valor.setAttribute('aria-pressed', String(!porQuantidade)); quantidade.setAttribute('aria-pressed', String(porQuantidade));
      const campo = porQuantidade ? 'quantidade' : 'valor';
      const lista = [...r.transportadoras].sort((a, b) => (b.tde[campo] + b.tda[campo]) - (a.tde[campo] + a.tda[campo])).slice(0, 8);
      const maximo = Math.max(0, ...lista.flatMap(t => [t.tde[campo], t.tda[campo]]));
      grafico.replaceChildren();
      for (const t of lista) {
        const item = criar('div', 'frete-graficos-ranking-item'); item.append(criar('h4', '', t.nome));
        for (const tipo of ['tde', 'tda']) {
          const formatar = t[tipo].conhecidos ? (porQuantidade ? numero : moeda) : () => '—';
          item.append(barra(tipo.toUpperCase(), t[tipo][campo], maximo, cores[tipo], formatar));
        }
        grafico.append(item);
      }
    };
    valor.addEventListener('click', () => desenhar(false)); quantidade.addEventListener('click', () => desenhar(true));
    botoes.append(valor, quantidade);
    topoRanking.append(botoes);
    ranking.append(topoRanking, grafico);
    desenhar(false);
    corpo.append(ranking);
    const detalhe = cartao('Resumo por transportadora');
    const scroll = criar('div', 'frete-graficos-tabela-wrap');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', 'Resumo por transportadora');
    const tabela = criar('table'); const head = criar('thead'); const linha = criar('tr');
    for (const titulo of ['Transportadora', 'Valor faturado', 'CT-es', 'Frete', 'Frete / faturamento', 'TDE', 'TDA']) {
      const th = criar('th', '', titulo); th.scope = 'col'; linha.append(th);
    }
    head.append(linha); tabela.append(head); const body = criar('tbody');
    for (const t of r.transportadoras) {
      const tr = criar('tr');
      const emissor = criar('th', '', t.nome); emissor.scope = 'row';
      tr.append(emissor, criar('td', '', moeda(t.faturado)), criar('td', '', numero(t.ctes)),
        criar('td', '', t.fretesSemValor < t.ctes ? moeda(t.frete) : '—'),
        criar('td', '', formatarPesoFrete(pesoFrete(t))));
      for (const taxa of [t.tde, t.tda]) {
        const celula = criar('td');
        celula.append(criar('strong', '', taxa.conhecidos ? moeda(taxa.valor) : '—'));
        celula.append(criar('small', '', taxa.conhecidos
          ? `${numero(taxa.quantidade)}/${numero(taxa.conhecidos)} · ${percentual(taxa.quantidade, taxa.conhecidos)}`
          : 'Indisponível'));
        tr.append(celula);
      }
      body.append(tr);
    }
    tabela.append(body); scroll.append(tabela); detalhe.append(scroll); corpo.append(detalhe);
    const leitura = criar('details', 'frete-graficos-leitura');
    leitura.append(criar('summary', '', 'Como ler os dados'),
      criar('p', '', 'Frete / faturamento divide o custo integral dos CT-es pelo valor das notas de venda vinculadas na seleção. O percentual exige faturamento positivo e valor de frete em todos os CT-es da base. O gráfico mostra até oito transportadoras com os maiores percentuais.'),
      criar('p', '', 'O faturamento soma as notas de venda da seleção com CT-e. Uma nota conta uma vez no total e uma vez por transportadora vinculada, por isso a soma das linhas pode superar o total.'),
      criar('p', '', `XMLs disponíveis: TDE ${numero(r.tde.conhecidos)}/${numero(r.totalCtes)} · TDA ${numero(r.tda.conhecidos)}/${numero(r.totalCtes)}. Os percentuais da tabela usam os XMLs disponíveis para cada taxa.`),
      criar('p', '', 'Cada CT-e conta uma vez pelo frete integral, mesmo se incluir notas fora dos filtros. TDE e TDA fazem parte do frete. A composição considera CT-es com as duas taxas conhecidas e compatíveis com o valor do frete. O gráfico de transportadoras mostra até oito emissores por métrica.'));
    corpo.append(leitura);
  }
  function fechar() { requisicao?.abort(); if (dialogo?.open) dialogo.close(); }
  async function abrir(parametros) {
    requisicao?.abort(); const atual = new AbortController(); requisicao = atual;
    if (!dialogo) {
      dialogo = criar('dialog', 'frete-graficos-dialogo'); dialogo.setAttribute('aria-labelledby', 'frete-graficos-titulo');
      const topo = criar('header');
      const titulo = criar('h2', '', 'Análise dos CT-es'); titulo.id = 'frete-graficos-titulo';
      const sair = criar('button', '', 'Fechar'); sair.type = 'button'; sair.addEventListener('click', fechar);
      topo.append(titulo, sair); corpo = criar('div', 'frete-graficos-corpo');
      dialogo.append(topo, corpo); document.body.append(dialogo);
      dialogo.addEventListener('close', () => requisicao?.abort());
    }
    const carregando = criar('p', 'frete-graficos-vazio', 'Carregando gráficos…');
    carregando.setAttribute('role', 'status');
    corpo.replaceChildren(carregando);
    if (!dialogo.open) dialogo.showModal();
    try {
      const resposta = await fetch('/api/transporte/analise-frete/graficos', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parametros), signal: atual.signal });
      const dados = await resposta.json();
      if (!resposta.ok) throw new Error(dados.erro || 'Não foi possível gerar os gráficos. Consulte novamente os dados.');
      if (!atual.signal.aborted && requisicao === atual) renderizar(dados.graficos);
    } catch (erro) {
      if (!atual.signal.aborted && requisicao === atual) {
        const aviso = criar('p', 'frete-graficos-vazio', erro.message);
        aviso.setAttribute('role', 'alert');
        corpo.replaceChildren(aviso);
      }
    }
  }
  window.AnaliseFreteGraficos = { abrir, fechar };
}());
