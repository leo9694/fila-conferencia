# NS Logística

![Fila de conferência, gestão de fretes e atendimento pelo WhatsApp](docs/images/ns-logistica-frete-whatsapp.png)

O **NS Logística** é um painel web de estoque, fretes e atendimento com **integração em tempo real com o ERP Sankhya**. A integração funciona nos dois sentidos. A equipe consulta pedidos, itens e saldos diretamente no ERP e, ao finalizar a conferência pelo painel, registra o resultado e solicita a confirmação da nota no próprio Sankhya.

Quando a **Loja Ipê** pergunta pelo WhatsApp se a mercadoria já saiu para entrega, o atendente pode verificar a conferência e a ordem de carga no mesmo painel em que consulta o rastreio da transportadora. O exemplo abaixo acompanha essa venda desde a separação até a resposta ao cliente.

[Estoque](#estoque) · [Frete](#frete) · [Comunicação](#comunicação) · [Arquitetura](#arquitetura) · [Instalação e testes](#instalação-e-configuração)

> A capa é ilustrativa. As capturas de tela mostram componentes da interface renderizados localmente com dados fictícios. Nenhuma mensagem ou chamada foi realizada.

```mermaid
flowchart LR
    A[Pedido da Loja Ipê] --> B[Separação e conferência]
    B --> C{Itens conferem?}
    C -->|Revisar| B
    C -->|Sim| D[Confirmação no Sankhya]
    D --> E[Romaneio e aviso por e-mail]
    E --> F[Rastreio da entrega]
    F -. Consulta do atendente .-> G[Resposta no WhatsApp]
```

## Estoque

### Fila de conferência

A fila organiza os documentos de entrada e saída por etapa. A equipe pode filtrar por período, empresa ou situação, abrir um pedido e imprimir a lista de produtos para a separação. Na saída, a venda e a bonificação vinculada aparecem juntas, mesmo quando são liberadas em momentos diferentes.

Na **Loja Ipê**, as duas notas já estão separadas. O próximo passo é conferir se os produtos que vão nas caixas correspondem aos itens de cada nota.

![Fila com a venda e a bonificação da Loja Ipê seguidas de uma nova venda](docs/images/fila.png)

#### Conferência item a item

O conferente lê o código de barras ou digita o código do produto, informa a quantidade e verifica o lote quando há controle. A tela mantém os itens pendentes à esquerda e os conferidos à direita. Se houver uma leitura incorreta, o operador pode devolver o item à lista de pendências.

Na nota 101, **18 das 24 unidades** já foram conferidas. Faltam seis unidades de sementes de girassol do lote A. Enquanto essa diferença estiver em aberto, o botão **Confirmar conferência** permanece desabilitado.

![Conferência da Loja Ipê com um produto pendente e dois conferidos](docs/images/conferencia.png)

#### Finalização e faturamento no Sankhya

Depois de conferir as seis unidades restantes, o operador seleciona **Confirmar conferência** e informa como a mercadoria foi embalada. Neste exemplo, as 24 unidades seguem em **dois volumes**.

| 1. Informar os volumes | 2. Conferir o resultado |
| --- | --- |
| ![Dois volumes informados antes de confirmar e faturar](docs/images/volumes.png) | ![Nota confirmada no Sankhya com acesso ao DANFE, ao boleto e à impressão de etiquetas](docs/images/faturamento.png) |

Ao clicar em **Confirmar e faturar**, o sistema finaliza a conferência e solicita ao Sankhya a confirmação da nota de venda que já estava na fila. Após a confirmação, o painel exibe o resultado do faturamento. A equipe pode imprimir as etiquetas dos volumes e abrir o DANFE e o boleto quando disponíveis.

Se a conexão cair durante a confirmação, o painel consulta a situação da venda antes de orientar uma nova tentativa. Assim, a equipe pode recuperar o resultado de uma operação que o ERP já concluiu.

### Contagem de estoque

O operador escolhe a empresa, o local e os produtos que entram no inventário. Antes de iniciar, pode conferir quantos produtos, posições e unidades serão contados. O saldo de referência fica registrado para a comparação com a contagem física.

<details>
<summary>Ver filtros e prévia da contagem</summary>

![Configuração da contagem por marca, grupo, lote e saldo](docs/images/contagem.png)

</details>

### Ajuste individual

Quando a divergência envolve apenas um produto, o operador abre uma contagem específica. Pode escolher um local, incluir a posição sem local definido ou consultar todos os locais com aquele produto.

![Ajuste de um produto com todos os locais selecionados](docs/images/ajuste.png)

### Fabricação e validade

A equipe identifica o lote e a posição de estoque antes de corrigir as datas. O painel impede salvar uma validade anterior à fabricação.

<details>
<summary>Ver manutenção das datas por lote</summary>

![Posição de estoque com campos de fabricação e validade](docs/images/validade.png)

</details>

### Histórico de movimentações

A consulta por produto, período e empresa mostra os documentos de entrada e saída. Ao abrir uma linha, o operador investiga a movimentação. Pedidos pendentes também podem aparecer, por isso a quantidade do documento nem sempre representa uma alteração de saldo.

<details>
<summary>Ver entradas e saídas de um produto</summary>

![Histórico de compra e venda do produto no período selecionado](docs/images/movimentos.png)

</details>

## Frete

### Definição de frete

O painel compara as tarifas disponíveis para o destino e mostra o histórico dos últimos três pedidos do cliente. Antes de confirmar a nota, o usuário pode aplicar a transportadora escolhida à venda e ao cadastro do parceiro.

![Duas tabelas de frete com valores sugeridos para a Loja Ipê](docs/images/definicao.png)

### Romaneio de cargas

A expedição seleciona as transportadoras, revisa as notas faturadas e confere os volumes antes de gerar a ordem de carga. A venda e a bonificação da Loja Ipê seguem no mesmo romaneio.

<details>
<summary>Ver seleção de notas para a carga</summary>

![Romaneio com as duas notas da Loja Ipê selecionadas](docs/images/romaneio.png)

</details>

### E-mail automático de frete

Ao detectar a ordem de carga, a automação envia o aviso de saída conforme o modelo configurado. O histórico permite identificar devoluções, consultar o motivo da falha e reenviar para outro endereço. O status **Enviado** registra o envio e pode ser atualizado se houver uma devolução.

![Histórico de avisos com um envio e uma devolução](docs/images/email.png)

### Consulta de CT-e e cobranças adicionais

A análise compara o frete sugerido com o valor cobrado no Conhecimento de Transporte Eletrônico (CT-e). A equipe pode filtrar por cliente, transportadora ou situação do documento, consultar TDE e TDA e exportar a seleção para Excel.

![Análise de frete com custo sugerido, taxas, custo real e diferença](docs/images/analise.png)

**Por que o frete do Mercado Jardim ficou mais caro?** A cotação foi de R$ 42,00. Um CT-e adicional de R$ 15,00 por dificuldade de entrega elevou o custo para R$ 57,00. O painel permite abrir cada documento para verificar a cobrança. CT-es cancelados e devoluções identificadas ficam fora da soma do frete de saída.

<details>
<summary>Ver o CT-e original e o adicional de TDE</summary>

![Detalhes da venda com os dois CT-es e acesso à nota fiscal, ao XML e ao boleto](docs/images/cte.png)

</details>

### Custo de frete sobre o faturamento

O gráfico da esquerda mostra quanto do faturamento das vendas com CT-e foi gasto em frete. O da direita divide o custo total entre as transportadoras. Neste exemplo, R$ 95,00 de frete sobre R$ 850,00 em vendas representam **11,18% do faturamento**.

![Comparação entre custo sobre faturamento e participação das transportadoras no frete](docs/images/graficos.png)

### Rastreio de entregas

A integração com a SSW registra as ocorrências para consulta no painel. A equipe pode acompanhar a previsão, a última atualização e a confirmação de entrega. Na venda da Loja Ipê, a saída para entrega ocorreu pela manhã e a confirmação chegou à tarde.

![Linha do tempo da emissão do documento até a entrega confirmada](docs/images/rastreio.png)

## Comunicação

### Atendimento pelo WhatsApp

O atendente assume a conversa, consulta o cadastro vinculado ao Sankhya e pode transferir o atendimento para outra pessoa. O chat aceita texto, imagens, documentos e áudio. No exemplo, a equipe consulta o rastreio antes de responder à Loja Ipê.

![Conversa fictícia sobre a saída para entrega do pedido](docs/images/whatsapp.png)

### Modelos de mensagem

A equipe pesquisa modelos aprovados, preenche os campos variáveis e revisa o conteúdo antes do envio.

<details>
<summary>Ver a personalização de uma mensagem</summary>

![Modelo de acompanhamento com o nome fictício do cliente](docs/images/modelos.png)

</details>

### Ligações pelo WhatsApp

O atendente pode receber chamadas, iniciar ligações quando autorizado, silenciar o microfone e consultar o histórico. A disponibilidade depende da configuração do serviço de telefonia e das permissões do navegador.

<img src="docs/images/ligacao.png" alt="Chamada recebida da Loja Ipê com opções de atender e recusar" width="360">

## Arquitetura

O frontend usa **HTML, CSS e JavaScript**. O backend em **Node.js e Express** valida a sessão e coordena as integrações. O navegador recebe eventos do atendimento em tempo real sem precisar das credenciais dos serviços externos.

| Integração | Como funciona |
| --- | --- |
| Sankhya | Consulta pedidos, itens e saldos, registra a conferência e confirma documentos de entrada e saída. |
| Frete | O servidor consulta a SSW, guarda o histórico em PostgreSQL ou em arquivo local e executa atualizações agendadas. O envio dos avisos usa SMTP. |
| WhatsApp | O servidor consulta o histórico por HTTP, recebe atualizações por Socket.IO e repassa eventos à sessão do navegador via SSE. |

## Instalação e configuração

Use Node.js com suporte a `node:test` e npm. Os testes abaixo foram verificados com Node.js 24. Na raiz de uma cópia isolada, instale as dependências fixadas no arquivo de lock.

```sh
npm ci
```

Para trabalhar somente com os testes abaixo, dispense o arquivo de ambiente. Para iniciar o painel, crie um `.env` privado a partir de [`.env.example`](.env.example), preservando qualquer configuração existente. O exemplo usa endereços locais fictícios e deixa as credenciais em branco.

```dotenv
NODE_ENV=development
SANKHYA_API_BASE_URL=http://127.0.0.1:9101
SANKHYA_OM_BASE_URL=http://127.0.0.1:9102
WHATSAPP_API_URL=http://127.0.0.1:9103
```

Esses endereços pressupõem simuladores fornecidos separadamente. Configure um segredo de sessão exclusivo e credenciais de teste compatíveis com os simuladores. Mantenha os segredos fora do Git.

## Testes locais

Execute as verificações abaixo com as dependências instaladas. Elas simulam as respostas externas e dispensam o servidor em execução.

```sh
node test/conferenciaSaidaNota.test.js
node test/conferenciaResposta.test.js
node test/impressaoNotaSaida.test.js
node test/freteRastreamentoSsw.test.js
```

- **Fila** — diferencia ausência de notas de indisponibilidade do ERP.
- **Confirmação** — verifica a recuperação após perda de resposta sem reenviar a confirmação.
- **Documentos** — recompõe um XML sintético em blocos, verifica o conteúdo e o download e trata a ausência do documento.
- **Rastreamento** — simula ocorrências, respostas indisponíveis e divergências entre a nota consultada e a recebida.

## Execução e limites

O Express serve a interface diretamente, sem etapa de compilação. Execute o comando abaixo apenas em ambiente isolado, com armazenamento descartável, saída de rede restrita aos simuladores e integrações revisadas.

```sh
npm start
```

A inicialização pode preparar o armazenamento e iniciar rotinas de e-mail e rastreamento. O comando `npm run start:local` identifica o ambiente da telefonia e também inicializa o servidor completo. O projeto não inclui um modo de demonstração autônomo. Os testes locais verificam o comportamento diante de respostas simuladas e não validam permissões, conectividade ou regras de uma instalação real.
