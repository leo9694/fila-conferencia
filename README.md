# Conferência de pedidos e atendimento integrado

Quando a conexão cai durante a confirmação de uma venda, a equipe precisa saber se o ERP já registrou a operação antes de tentar de novo. Este painel reúne a conferência de mercadorias, a consulta ao Sankhya e o atendimento por WhatsApp.

Imagine o **pedido Ipê**, de uma loja fictícia. A equipe confere as caixas e confirma a saída. A conexão cai antes de mostrar a resposta. O painel consulta a situação da venda. Se encontrar a confirmação, recupera o resultado. Se a situação continuar incerta, orienta a equipe a verificar a operação antes de repetir a ação. O atendente pode então responder ao cliente com base no que foi verificado.

## Fluxo do pedido Ipê

```mermaid
flowchart TD
    A[Pedido Ipê com nota liberada] --> B[Fila de saída]
    B --> C[Conferir itens, quantidades e lotes]
    C --> D{Há divergência?}
    D -->|Sim| E[Revisar a conferência]
    E --> C
    D -->|Não| F[Solicitar confirmação ao Sankhya]
    F -->|Sucesso| G[Exibir confirmação]
    F -->|Resposta perdida| H[Consultar situação da venda]
    H -->|Confirmada| G
    H -->|Inconclusiva| I[Solicitar verificação à equipe]
    G -.-> J[Atendente consulta o contexto e responde pelo WhatsApp]
```

A linha pontilhada representa uma ação humana. A conclusão da conferência, por si só, não envia uma mensagem ao cliente.

## Como as partes se conectam

| Camada | Responsabilidade |
| --- | --- |
| Interface em HTML, CSS e JavaScript | Exibe a fila, registra leituras, mostra divergências e mantém as conversas do atendimento. |
| Node.js e Express | Servem os arquivos estáticos, validam a sessão e coordenam as operações permitidas para cada usuário. |
| Integração com o Sankhya | Consulta documentos e itens, verifica a situação da conferência e solicita a confirmação da nota de saída. |
| Atendimento por WhatsApp | O servidor associa conversas a cadastros quando há correspondência. Consulta o histórico por HTTP, recebe eventos via Socket.IO e os repassa ao navegador por SSE. |

Uma consulta bem-sucedida sem pedidos devolve uma lista vazia. Uma falha do ERP devolve um erro. Essa distinção evita que uma indisponibilidade pareça o fim do trabalho da equipe.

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
