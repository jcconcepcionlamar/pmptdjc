const assert = require('assert');
const dotenv = require('dotenv');
const { quote, repair, load } = require('../env');

for (const v of ['Ab#Q7', 'a b', "it's#1", 'ATATT3x_a-b=1A2B', ''])
  assert.strictEqual(dotenv.parse(`K=${quote(v)}`).K, v);
assert.strictEqual(dotenv.parse(repair('SMTP_PASS=abc#Q7\n')).SMTP_PASS, 'abc#Q7');
const env = { JIRA_SITE: 'viejo', PGHOST: 'db' };
load('JIRA_SITE=nuevo\nPGHOST=otro\nJIRA_JQL=', env);
assert.deepStrictEqual(env, { JIRA_SITE: 'nuevo', PGHOST: 'db', JIRA_JQL: '' });
console.log('env: OK');
