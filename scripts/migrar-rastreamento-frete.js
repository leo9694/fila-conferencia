require('dotenv').config({ quiet: true });
const { migrarRastreamento, fecharArmazenamento } = require('../api/freteRastreamentoRuntime');
migrarRastreamento()
  .then(({ importados }) => console.log(importados == null ? 'Armazenamento local de rastreamento pronto.'
    : `PostgreSQL de rastreamento pronto. Registros importados: ${importados}.`))
  .catch(() => {
    console.error('Migração de rastreamento não concluída. Verifique o acesso ao banco e o arquivo local.');
    process.exitCode = 1;
  })
  .finally(fecharArmazenamento);
