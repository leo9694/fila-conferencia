require('dotenv').config({ quiet: true });
const { migrarRastreamento } = require('../api/freteRastreamentoRuntime');
migrarRastreamento().then(() => console.log('Rastreamento de frete: schema local v1 pronto. Automação desativada.'))
  .catch(() => { console.error('Migração não concluída. Verifique o armazenamento e os locks de rastreamento.'); process.exitCode = 1; });
