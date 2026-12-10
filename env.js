// Lee y escribe el .env de configuración (ENV_FILE) sin perder caracteres.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const FILE = process.env.ENV_FILE || path.join(__dirname, '.env');

// dotenv corta en «#» los valores sin comillas: se guardan siempre entre comillas.
function quote(v) {
  const q = ["'", '"', '`'].find(c => !String(v).includes(c));
  if (!q) throw new Error('El valor no puede combinar los tres tipos de comillas.');
  return q + v + q;
}

// Versiones anteriores escribían sin comillas: se recupera el valor completo.
const repair = txt => txt.replace(/^([A-Z_]+)=([^'"`\s][^\s]*#[^\s]*)$/gm, (l, k, v) => { try { return `${k}=${quote(v)}`; } catch { return l; } });

// Lo guardado en pantalla manda sobre el entorno del contenedor, salvo la base de datos (PG*).
function load(txt, env = process.env) {
  for (const [k, v] of Object.entries(dotenv.parse(repair(txt)))) if (env[k] === undefined || (v && !k.startsWith('PG'))) env[k] = v;
}

if (fs.existsSync(FILE)) load(fs.readFileSync(FILE, 'utf8'));

module.exports = { FILE, quote, repair, load };
