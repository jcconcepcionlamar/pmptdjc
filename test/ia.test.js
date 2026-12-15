const assert = require('assert');
const express = require('express');
const ia = require('../ia');
delete process.env.ANTHROPIC_API_KEY; delete process.env.IA_API_KEY; process.env.ENV_FILE = 'nul';

let tickets = [];
const db = () => ({ query: async sql => ({ rows: /FROM jira_issues/.test(sql) ? tickets : [] }) });
const app = express().use(express.json(), (q, _s, n) => { q.user = { rol: 'gerencia' }; n(); }, ia({ db, requireRole: () => (_q, _s, next) => next() }));
const srv = app.listen(0, async () => {
  const ask = pregunta => fetch(`http://localhost:${srv.address().port}/api/ia/preguntar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pregunta }) }).then(r => r.json());
  assert.match((await ask('  ')).error, /Escriba/);
  assert.match((await ask('hola')).error, /sincronice/);
  tickets = [{ clave: 'SOP-1', resumen: 'x', asignado: 'Ana', prioridad: 'High', dias: 1 }];
  assert.match((await ask('hola')).error, /clave de la IA/);
  console.log('ia: OK'); srv.close();
});
