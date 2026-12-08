# Entrega consultada no painel da nota

Na Análise de frete, o rastreamento aparece no painel aberto ao clicar na nota. Na Definição de frete, a grade lê o status salvo, e o botão **Atualizar rastreio** consulta todas as notas dos filtros informados, inclusive as de outras páginas.

O painel faz POST autenticado para `/api/transporte/analise-frete/notas/:nunota/rastreamento`. O servidor busca somente a chave dessa nota no Sankhya. O clique no indicador exibe a confirmação, previsão, última consulta e as ocorrências salvas. Notas entregues são lidas do armazenamento mesmo quando a confirmação antiga chegou sem histórico. Uma ausência de rastreamento confirmada pela SSW só encerra a consulta quando a nota tem mais de dois meses. Notas recentes sem histórico aparecem como **Não gerado** e podem ser consultadas novamente. Notas com ocorrências salvas aparecem como **Em andamento** até confirmação de entrega ou expiração. O intervalo mínimo entre consultas da mesma nota é de cinco minutos.

## Persistência e migração

Com `FRETE_RASTREAMENTO_DATABASE_URL` configurada, o app usa PostgreSQL. A tabela `public.frete_rastreamento` guarda um registro por ambiente Sankhya e hash da chave da NF-e. O registro inclui status, última consulta, resultado, previsão, evidência e ocorrências. Transações com lock por chave e uma reserva de 90 segundos impedem consultas simultâneas e permitem recuperar uma consulta interrompida. Sem a URL, o app usa o JSON local de rastreamento.

Use um banco dedicado e um usuário proprietário apenas desse banco no PostgreSQL da VPS. Com as dependências instaladas e a URL definida no `.env` do servidor, rode `node scripts/migrar-rastreamento-frete.js` no diretório do app. Durante a troca, interrompa o processo antigo que ainda grava no JSON e mantenha um backup do diretório `data/`.

A migração cria a tabela e importa os registros do ambiente corrente. Pode ser executada novamente sem sobrescrever o que já estiver no PostgreSQL. A origem JSON permanece disponível para backup. A operação fica restrita ao banco dedicado de rastreamento.

## Consulta individual e atualização em lote

O runtime habilita por padrão a consulta individual tanto em produção quanto localmente. Os lotes exigem PostgreSQL configurado. A agenda consulta as notas dos últimos dois meses corridos, incluindo o dia atual, às 05h e às 12h de Cuiabá. A tabela `public.frete_rastreamento_agenda` registra os horários executados. O lote processa uma chave de cada vez e para se a SSW retornar HTTP 403 ou 429. Para desligar o provedor, definir `SSW_RASTREAMENTO_ATIVO=false` no ambiente e reiniciar o processo. Também são aceitos `0` e `off`. Quando desligado, os estados salvos continuam disponíveis.

A engrenagem da Definição de frete mostra as 60 execuções automáticas mais recentes registradas em `public.frete_rastreamento_agenda_log`. Cada linha abre o resumo das quantidades de notas entregues, ignoradas, expiradas, não geradas e aguardando, além dos motivos de falha. Notas puladas por já estarem encerradas ou por terem sido consultadas recentemente entram em ignoradas. O acesso à tela e à rota de consulta é restrito à Diretoria. A tabela é criada pela migração de rastreamento e começa a registrar a partir da próxima execução automática.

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
