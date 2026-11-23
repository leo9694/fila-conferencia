# Entrega consultada no painel da nota

O status de entrega aparece somente no painel aberto ao clicar na nota em Análise de frete. Não há coluna nova, varredura das notas, tarefa de 08h/17h nem consulta ao renderizar ou exportar a grade. Esta escolha segue a última orientação do usuário.

O painel faz POST autenticado para `/api/transporte/analise-frete/notas/:nunota/rastreamento`. O servidor busca somente a chave dessa nota no Sankhya. Não aceita chave, URL, cookies ou credenciais do navegador. Falta de chave válida mantém PENDENTE; entregas confirmadas com histórico salvo não são consultadas novamente. A faixa mostra somente o indicador clicável. Ao clicar, outro painel exibe confirmação, previsão, cliente, destino, transportadora, última consulta e cada ocorrência com data, unidade e descrição. O histórico recebido na consulta inicial é reutilizado sem nova chamada. Para confirmações antigas sem histórico, somente o clique solicita a rota autenticada POST `/api/transporte/analise-frete/notas/:nunota/rastreamento/detalhes`, recuperando as ocorrências uma vez; falhas preservam a confirmação e respeitam o intervalo de cinco minutos para nova tentativa. Reaberturas reutilizam a última consulta por cinco minutos. Locks de arquivo e marcações de consulta impedem duplicidades entre instâncias que compartilhem o mesmo diretório de dados.

## Persistência e migração

O aplicativo existente usa JSON local para seus estados operacionais. A migração aditiva v1 cria exclusivamente `data/frete-rastreamento-<namespace>.json`, separado por ambiente Sankhya/cliente, sem alterar tabelas fiscais, fretes, cadastros ou arquivos anteriores. Escrita por arquivo temporário + rename atômico, permissões 0600 onde suportadas. Sem registros antigos comprovados: leitura retorna PENDENTE por padrão. Registro inclui status, confirmadoEm, ultimaConsultaEm, resultadoUltimaConsulta, previsaoEntrega, provedor, evidência de confirmação e ocorrências completas. Os campos de histórico são aditivos e opcionais no schema v1; registros anteriores continuam válidos.

Antes da implantação, manter o diretório `data/` persistente na VPS e incluído no backup. A migração é idempotente e executada no início do servidor; também pode ser executada com `node scripts/migrar-rastreamento-frete.js`, carregando antes o ambiente correto, como no processo habitual do aplicativo. Não usa SQL nem migrações na base de produção do Sankhya.

Testes executam a migração apenas em diretórios temporários. A migração de produção deve ocorrer na implantação; não foi executada durante o desenvolvimento. Se um processo morrer no meio da gravação/consulta, o sistema falha de forma conservadora: não retira automaticamente lock ou marcação `consultando` de outro processo. Após comprovar que nenhum processo usa o estado, o administrador deve fazer backup e recuperar o lock/marcação interrompidos antes de retomar. Nunca remover um lock de processo ativo.

## Consulta individual ativa em produção e local

Por solicitação expressa do usuário, o runtime habilita por padrão a consulta individual tanto em produção quanto localmente. Ela acontece somente ao abrir a nota ou solicitar o histórico antigo ausente; não há agendamento, consulta de toda a grade ou rotina em lote. O cache de cinco minutos, a deduplicação e a preservação de entregas confirmadas continuam valendo. A inicialização não faz requisições à SSW. Para desligar o provedor, definir `SSW_RASTREAMENTO_ATIVO=false` no ambiente e reiniciar o processo; também são aceitos `0` e `off`. Quando desligado, os estados salvos continuam disponíveis. Nenhum `.env`, credencial ou servidor VPS foi alterado no desenvolvimento; a ativação passa a valer na implantação do código.

O teste local de 23/11/2026 confirmou HTTP200 no formulário, POST com `danfe` e GET do detalhe. O POST envia `urlori` vazio e a chave da nota no campo `danfe`; a resposta contém um input `DOCUMENTID` com os parâmetros codificados `id` e `md`. O adaptador os decodifica sem executar JavaScript, aceita tokens base64 e monta GET `/2/SSWDetalhado`. A correlação exige que o detalhe repita a chave completa ou que venha desse DOCUMENTID e mostre número fiscal correspondente à chave enviada. Não calcula id/md a partir da NF-e. O transporte Node HTTPS é direto, sem browser, cookies, login, proxy ou retry. Só aceita origem HTTPS SSW e os dois caminhos validados, sem redirects, com limite de resposta e timeout absoluto de15s por requisição. Não usa serviço de terceiros. HTTP403 interrompe a operação, sem contornar o bloqueio.

Pendências de homologação e operação contínua (a ativação solicitada não substitui autorização da SSW):

1. Confirmar autorização de acesso com a SSW/transportadora e o canal suportado.
2. Confirmar oficialmente o contrato DANFE para automação e os limites de uso. O campo `danfe`, DOCUMENTID e detalhe foram tecnicamente validados localmente; HTTP200 não estabelece autorização para uso contínuo em produção. Não são solicitadas credenciais individuais de transportadoras.
3. Validar a correlação do DOCUMENTID com a NF-e em mais cenários. O detalhe real não repete a chave de44dígitos, mas mostra o número fiscal; respostas divergentes são rejeitadas.
4. Validar casos reais de entrega final e confirmar o fuso das datas. O HTML atual tem linhas `mb-4 background-*` e espaçadores `height-*`, datas DD/MM/AA e previsão DD/MM/AA. O parser separa os espaçadores e usa explicitamente America/Cuiaba (UTC-4) para datas sem offset neste teste local; esse fuso ainda precisa de confirmação oficial. Datas inválidas/futuras não confirmam entrega.
5. Manter o transporte HTTPS exclusivamente no servidor, os testes com respostas sanitizadas e o tratamento conservador de bloqueios, sem retries ou contorno. A SSW pode recusar consultas mesmo com a funcionalidade habilitada; a tela mantém a confirmação previamente salva e informa a falha nos detalhes.

O parser reconhece `background` entre as classes das linhas, data/local/situação em três células e previsão separada. Também lê o formato antigo da referência. Entrega parcial, tentativa, previsão, rota, cancelamento ou HTML alterado não confirmam entrega. Somente uma ocorrência classificada como ENTREGA_CONFIRMADA, explicitamente confirmada e datada, recebida por provedor habilitado, pode persistir ENTREGUE. O histórico completo é exibido somente ao clicar no status, com textos tratados como texto simples, sem executar HTML da SSW. A lógica de estado permite novos provedores.

## Arquivos e validação

| Arquivo | Responsabilidade |
| --- | --- |
| frontend/analise-frete.js | Abre a consulta individual no painel; cancela atualização visual obsoleta; mantém entrega conhecida em falhas. |
| frontend/transporte-dashboard.css | Indicadores amarelo/verde e disposição adaptável no painel. |
| routes.js | Rotas autenticadas de disponibilidade e consulta por número único da nota. |
| server.js | Migração local aditiva na inicialização; nenhum timer de rastreamento. |
| api/freteRastreamento.js | Estados independentes do provedor, validação da chave, consulta individual, cache e irreversibilidade da entrega. |
| api/freteRastreamentoStore.js | Estado JSON por ambiente, migração v1, lock e escrita atômica. |
| api/freteRastreamentoSsw.js | Contrato POST DANFE, extração segura de id/md, parser conservador e erros HTTP. |
| api/freteRastreamentoRuntime.js | Composição do serviço, consulta individual ativa em produção/local e chave de desativação. |
| api/freteRastreamentoHttp.js | Transporte HTTPS direto e restrito ao fluxo DANFE validado. |
| scripts/migrar-rastreamento-frete.js | Comando de migração idempotente. |
| test/freteRastreamento.test.js | Persistência, ausência de NF-e, falhas, cache, concorrência e confirmação. |
| test/freteRastreamentoSsw.test.js | HTML, links, POST/GET simulado, 403, indisponibilidade e correlação da NF-e. |
| test/freteRastreamentoPainel.test.js | Ausência de chamadas na grade, abertura individual, troca de nota e falha após confirmação. |
| test/freteRastreamentoLocal.test.js | Ativação em produção/local, desativação explícita e rejeição de destinos HTTP inesperados. |

Validação atual: 32 testes específicos de rastreamento passaram. A suíte completa teve 716 testes, 711 aprovados e as mesmas 5 falhas preexistentes (4 em analiseFretePlanilha.test.js e 1 em conferenciaParceiroFrontend.test.js). As quatro falhas da grade foram reproduzidas com o arquivo frontend de HEAD, anterior às mudanças. Testes automatizados usam serviços simulados e não acessam SSW nem produção. O painel foi renderizado com dados sintéticos e resposta HTTP simulada, em desktop e viewport estreito. Em validação manual autorizada, o serviço real local fez POST200 e GET200 para a chave fornecida pelo usuário, reconheceu oito ocorrências, manteve PENDENTE e mostrou previsão25/11/2026 e última ocorrência MERCADORIA EM CONFERENCIA NO CLIENTE. O armazenamento dessa validação foi temporário, removido após o teste; não houve gravação na produção ou VPS.

## Referência técnica e licença

Teste pontual local autorizado em 23/11/2026: selecionadas 200 notas distintas com carga e NF-e válida, uma nota por vez, com intervalo de um segundo e sem cache. Houve 157 tentativas em 260,38 segundos, média de 654 ms por tentativa (sem a pausa): 82 entregas confirmadas, 70 rastreamentos sem confirmação de entrega, quatro respostas não interpretadas e uma bloqueada. A SSW retornou 308 respostas HTTP 200 e um HTTP 403 com desafio de acesso; o teste parou imediatamente e as 43 notas restantes não foram consultadas. Um teste posterior com dez notas de agosto retornou 20 respostas HTTP 200, todas entregues, média de 620 ms por nota e 15,28 segundos no total. Isso não estabelece limite autorizado nem demonstra a causa ou duração do bloqueio. Os relatórios privados, chaves e scripts pontuais em `tmp/` não fazem parte do código publicado. Nenhum estado operacional foi atualizado por esses testes.

Repositório estudado: https://github.com/marcosoleniuk/api-rastreios-ssw-spring-boot

Foram lidos RastreioSSWServices.java, Rastreamento.java, ObjetoRastreamento.java, RestreioSSWController.java e ExtrairURLFromOnclick.java. A referência usa GET por CPF, `a.email`, onclick para detalhe e `tr[class^=background]`; não demonstra POST por chave DANFE, homologação, nem derivação de id/md. O arquivo LICENSE do repositório contém Apache-2.0; o README menciona MIT, mas essa menção diverge do arquivo de licença. A implementação Node.js é original, sem copiar código Java, configuração CORS, autenticação ou banco de terceiros. Não foi instalado Java, Spring Boot ou nova dependência npm.
