// Asistente de IA con cualquier proveedor: solo se necesitan la clave de API y los datos de conexión.
//   IA_PROVIDER  anthropic | openai | google | mistral | groq | deepseek | openrouter | ollama | custom
//   IA_API_KEY   clave del proveedor (en Ollama local puede ir vacía)
//   IA_MODEL     nombre del modelo (hay uno sugerido por proveedor)
//   IA_BASE_URL  dirección de la API (solo en «custom», o para cambiar la de un proveedor)
// Dos formatos cubren casi todo: «anthropic» (Messages) y «openai» (chat/completions, que usan los demás).
// Compatibilidad: si solo existe ANTHROPIC_API_KEY, se usa Anthropic como antes.
const PROVEEDORES = {
  anthropic: { nombre: 'Anthropic (Claude)', formato: 'anthropic', base: 'https://api.anthropic.com', modelo: 'claude-opus-5-5' },
  openai: { nombre: 'OpenAI (ChatGPT)', formato: 'openai', base: 'https://api.openai.com/v1', modelo: 'gpt-4o', tokens: 'max_completion_tokens' },
  google: { nombre: 'Google (Gemini)', formato: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', modelo: 'gemini-2.0-flash' },
  mistral: { nombre: 'Mistral', formato: 'openai', base: 'https://api.mistral.ai/v1', modelo: 'mistral-large-latest' },
  groq: { nombre: 'Groq', formato: 'openai', base: 'https://api.groq.com/openai/v1', modelo: 'llama-3.3-70b-versatile' },
  deepseek: { nombre: 'DeepSeek', formato: 'openai', base: 'https://api.deepseek.com', modelo: 'deepseek-chat' },
  openrouter: { nombre: 'OpenRouter (muchos modelos)', formato: 'openai', base: 'https://openrouter.ai/api/v1', modelo: 'anthropic/claude-sonnet-4.5' },
  ollama: { nombre: 'Ollama (modelo propio en su servidor)', formato: 'openai', base: 'http://localhost:11434/v1', modelo: 'llama3.1', sinClave: true },
  custom: { nombre: 'Otro compatible con OpenAI', formato: 'openai', base: '', modelo: '', sinClave: true },
};

// Configuración efectiva: lo que llegue en `over` (pantalla de configuración) manda sobre el entorno
function configurar(over = {}, env = process.env) {
  const pick = k => (over[k] !== undefined && over[k] !== '' ? over[k] : env[k]);
  const proveedor = pick('IA_PROVIDER') || 'anthropic';
  if (!PROVEEDORES[proveedor]) throw Object.assign(new Error('Proveedor de IA desconocido: ' + proveedor), { status: 400 });
  const p = PROVEEDORES[proveedor];
  const clave = pick('IA_API_KEY') || (proveedor === 'anthropic' ? pick('ANTHROPIC_API_KEY') : '');
  const modelo = pick('IA_MODEL') || (proveedor === 'anthropic' ? pick('ANTHROPIC_MODEL') : '') || p.modelo;
  const base = String(pick('IA_BASE_URL') || p.base || '').trim().replace(/\/+$/, '');
  if (!p.sinClave && !clave) throw Object.assign(new Error('Configure la clave de la IA en Configuración › IA.'), { status: 400 });
  if (!base) throw Object.assign(new Error('Indique la dirección (URL) de la API de la IA.'), { status: 400 });
  if (!/^https?:\/\//i.test(base)) throw Object.assign(new Error('La dirección de la API debe empezar con https:// o http://.'), { status: 400 });
  if (!modelo) throw Object.assign(new Error('Indique el nombre del modelo de IA.'), { status: 400 });
  return { proveedor, formato: p.formato, base, clave, modelo, tokens: p.tokens || 'max_tokens' };
}

// Mensaje claro para el usuario, sin repetir nunca la clave
function explicar(status, cuerpo, c) {
  const det = (() => { try { const j = JSON.parse(cuerpo); return j.error?.message || j.message || (typeof j.error === 'string' ? j.error : ''); } catch { return ''; } })();
  const base = status === 401 || status === 403 ? 'La clave de la IA no es válida o no tiene permiso.'
    : status === 404 ? `No se encontró el modelo «${c.modelo}» o la dirección de la API (${c.base}).`
    : status === 429 ? 'La IA rechazó la petición por límite de uso o saldo. Revise el plan del proveedor.'
    : `La IA respondió ${status}.`;
  return (base + (det ? ' ' + String(det).slice(0, 200) : '')).split(c.clave || '\u0000').join('***');
}

// Construye la petición HTTP de cada formato (separado para poder probarlo sin red)
function peticion(c, system, user, maxTokens) {
  if (c.formato === 'anthropic') {
    return { url: `${c.base}/v1/messages`, headers: { 'x-api-key': c.clave, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: { model: c.modelo, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] } };
  }
  const url = /\/chat\/completions$/.test(c.base) ? c.base : `${c.base}/chat/completions`;
  return { url, headers: { 'content-type': 'application/json', ...(c.clave ? { authorization: `Bearer ${c.clave}` } : {}) },
    body: { model: c.modelo, [c.tokens]: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] } };
}

function leer(c, j) {
  if (c.formato === 'anthropic') {
    if (j.stop_reason === 'refusal') return null;
    return (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }
  const ch = j.choices?.[0];
  if (ch?.finish_reason === 'content_filter') return null;
  const m = ch?.message?.content;
  return (Array.isArray(m) ? m.map(x => x.text || '').join('') : String(m ?? '')).trim();
}

async function completar(system, user, { maxTokens = 4000, over = {}, fetchFn = fetch } = {}) {
  const c = configurar(over);
  const q = peticion(c, system, user, maxTokens);
  let r;
  try { r = await fetchFn(q.url, { method: 'POST', headers: q.headers, body: JSON.stringify(q.body), signal: AbortSignal.timeout(90000) }); }
  catch (e) { throw Object.assign(new Error(`No se pudo conectar con la IA (${c.base}): ${e.name === 'TimeoutError' ? 'tardó demasiado' : e.message}`), { status: 502 }); }
  const texto = await r.text();
  if (!r.ok) throw Object.assign(new Error(explicar(r.status, texto, c)), { status: 502 });
  let j; try { j = JSON.parse(texto); } catch { throw Object.assign(new Error('La IA devolvió una respuesta que no es JSON. Revise la dirección de la API.'), { status: 502 }); }
  const out = leer(c, j);
  if (out === null) return 'La IA no pudo responder esta solicitud. Revise el contenido o inténtelo con otro.';
  if (!out) throw Object.assign(new Error('La IA respondió vacío. Revise el modelo indicado.'), { status: 502 });
  return out;
}

async function probar(over = {}, opts = {}) {
  const c = configurar(over);
  const t = await completar('Responde solo con la palabra OK.', 'Prueba de conexión.', { maxTokens: 20, over, ...opts });
  return `Conexión correcta con ${PROVEEDORES[c.proveedor].nombre}, modelo ${c.modelo}. Respuesta: ${t.slice(0, 40)}`;
}

const catalogo = () => Object.entries(PROVEEDORES).map(([id, p]) => ({ id, nombre: p.nombre, base: p.base, modelo: p.modelo, sinClave: !!p.sinClave }));

module.exports = { PROVEEDORES, configurar, peticion, leer, completar, probar, catalogo };
