// Autoprueba: node test/llm.test.js
const assert = require('assert');
const llm = require('../llm');
const ok = body => async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const falla = (status, body) => async () => ({ ok: false, status, text: async () => JSON.stringify(body) });

(async () => {
  // Anthropic (formato Messages) y compatibilidad con la configuración anterior
  let c = llm.configurar({}, { ANTHROPIC_API_KEY: 'sk-ant-secreta', ANTHROPIC_MODEL: 'claude-x' });
  assert.deepStrictEqual([c.proveedor, c.formato, c.modelo], ['anthropic', 'anthropic', 'claude-x']);
  let q = llm.peticion(c, 'sistema', 'hola', 100);
  assert.strictEqual(q.url, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(q.headers['x-api-key'], 'sk-ant-secreta');
  assert.strictEqual(q.body.system, 'sistema');
  assert.strictEqual(await llm.completar('s', 'u', { over: { IA_API_KEY: 'k' }, fetchFn: ok({ content: [{ type: 'text', text: ' Hola ' }] }) }), 'Hola');

  // OpenAI y compatibles: solo clave y modelo; el proveedor define la dirección
  c = llm.configurar({ IA_PROVIDER: 'openai', IA_API_KEY: 'sk-oa' }, {});
  q = llm.peticion(c, 's', 'u', 50);
  assert.strictEqual(q.url, 'https://api.openai.com/v1/chat/completions');
  assert.strictEqual(q.headers.authorization, 'Bearer sk-oa');
  assert.strictEqual(q.body.max_completion_tokens, 50);
  assert.deepStrictEqual(q.body.messages.map(m => m.role), ['system', 'user']);
  assert.strictEqual(llm.peticion(llm.configurar({ IA_PROVIDER: 'groq', IA_API_KEY: 'g' }, {}), 's', 'u', 5).body.max_tokens, 5);
  assert.strictEqual(await llm.completar('s', 'u', { over: { IA_PROVIDER: 'google', IA_API_KEY: 'g' }, fetchFn: ok({ choices: [{ message: { content: 'Listo' } }] }) }), 'Listo');

  // Servidor propio sin clave (Ollama) y dirección personalizada con /chat/completions incluido
  assert.strictEqual(llm.peticion(llm.configurar({ IA_PROVIDER: 'ollama' }, {}), 's', 'u', 5).headers.authorization, undefined);
  c = llm.configurar({ IA_PROVIDER: 'custom', IA_BASE_URL: 'https://ia.empresa.do/v1/chat/completions/', IA_MODEL: 'm' }, {});
  assert.strictEqual(llm.peticion(c, 's', 'u', 5).url, 'https://ia.empresa.do/v1/chat/completions');

  // Validaciones y mensajes sin filtrar la clave
  assert.throws(() => llm.configurar({ IA_PROVIDER: 'openai' }, {}), /clave/);
  assert.throws(() => llm.configurar({ IA_PROVIDER: 'custom', IA_MODEL: 'm' }, {}), /dirección/);
  assert.throws(() => llm.configurar({ IA_PROVIDER: 'nada' }, {}), /desconocido/);
  await assert.rejects(llm.completar('s', 'u', { over: { IA_API_KEY: 'sk-secreta' }, fetchFn: falla(401, { error: { message: 'bad key sk-secreta' } }) }), e => /no es válida/.test(e.message) && !e.message.includes('sk-secreta'));
  await assert.rejects(llm.completar('s', 'u', { over: { IA_API_KEY: 'k' }, fetchFn: ok({ choices: [{ message: { content: '' } }] }) }), /vacío/);
  assert.match(await llm.probar({ IA_API_KEY: 'k' }, { fetchFn: ok({ content: [{ type: 'text', text: 'OK' }] }) }), /Conexión correcta con Anthropic/);
  console.log('llm: pruebas OK');
})().catch(e => { console.error(e); process.exit(1); });
