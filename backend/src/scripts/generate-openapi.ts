/**
 * Writes the OpenAPI document and a Postman collection + environment generated from it.
 *   npm run build && npm run openapi
 * Output: ../postman/shramik-crm.openapi.json, ../postman/Shramik CRM.postman_collection.json,
 *         ../postman/Shramik CRM (local).postman_environment.json
 * No secrets are written: credentials are blank environment variables.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildOpenApi, createApp } from '../bootstrap.js';

type Json = Record<string, any>;

const outDir = resolve(process.argv[2] ?? '../postman');

function deref(doc: Json, schema: Json | undefined): Json | undefined {
  if (!schema) return schema;
  if (schema.$ref) {
    const path = String(schema.$ref).replace(/^#\//, '').split('/');
    let cur: any = doc;
    for (const p of path) cur = cur?.[p];
    return deref(doc, cur);
  }
  return schema;
}

/** Builds a small example value from a JSON schema (required fields first, defaults/enums honoured). */
function example(doc: Json, s: Json | undefined, depth = 0): unknown {
  const schema = deref(doc, s);
  if (!schema || depth > 5) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  const alt = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(alt)) {
    const pick = alt.find((a: Json) => deref(doc, a)?.type !== 'null') ?? alt[0];
    return example(doc, pick, depth + 1);
  }
  if (Array.isArray(schema.allOf)) return Object.assign({}, ...schema.allOf.map((a: Json) => example(doc, a, depth + 1)));
  const type = Array.isArray(schema.type) ? schema.type.find((t: string) => t !== 'null') : schema.type;
  switch (type) {
    case 'object': {
      const props: Json = schema.properties ?? {};
      const required: string[] = schema.required ?? [];
      const keys = required.length ? required : Object.keys(props).slice(0, 6);
      const out: Json = {};
      for (const k of keys) {
        const v = example(doc, props[k], depth + 1);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    case 'array':
      return schema.items ? [example(doc, schema.items, depth + 1)].filter((v) => v !== undefined) : [];
    case 'integer':
    case 'number':
      return schema.minimum ?? 1;
    case 'boolean':
      return false;
    case 'string':
      if (schema.format === 'email') return 'name@example.com';
      if (schema.format === 'date-time') return new Date().toISOString();
      if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
      if (schema.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
      return '';
    default:
      return undefined;
  }
}

const LOGIN_TEST = [
  "const body = pm.response.json();",
  "if (body && body.accessToken) {",
  "  pm.environment.set('accessToken', body.accessToken);",
  "  pm.test('signed in', () => pm.expect(body.accessToken).to.be.a('string'));",
  "} else {",
  "  pm.test('signed in', () => pm.expect.fail(body.message || 'no access token'));",
  "}",
];

function toPostman(doc: Json) {
  const folders = new Map<string, Json[]>();
  for (const [path, ops] of Object.entries<Json>(doc.paths ?? {})) {
    for (const [method, op] of Object.entries<Json>(ops)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      const tag: string = op.tags?.[0] ?? 'other';
      const segments = path.replace(/^\//, '').split('/').map((p) => p.replace(/^\{(.+)\}$/, ':$1'));
      const params: Json[] = op.parameters ?? [];
      const query = params
        .filter((p) => p.in === 'query')
        .map((p) => ({ key: p.name, value: '', description: p.description ?? '', disabled: !p.required }));
      const variable = params.filter((p) => p.in === 'path').map((p) => ({ key: p.name, value: '', description: p.description ?? '' }));
      const request: Json = {
        method: method.toUpperCase(),
        header: [],
        url: { raw: `{{baseUrl}}${path.replace(/\{(.+?)\}/g, ':$1')}`, host: ['{{baseUrl}}'], path: segments, query, variable },
        description: [op.summary, op.description].filter(Boolean).join('\n\n'),
      };
      const isPublic = !op.security || (Array.isArray(op.security) && op.security.length === 0);
      if (isPublic && !path.startsWith('/api/v1/auth/me') && !path.startsWith('/api/v1/auth/change-password')) request.auth = { type: 'noauth' };
      const jsonBody = op.requestBody?.content?.['application/json']?.schema;
      const multipart = op.requestBody?.content?.['multipart/form-data'];
      if (path.endsWith('/auth/login') && method === 'post') {
        request.header.push({ key: 'Content-Type', value: 'application/json' });
        request.body = { mode: 'raw', raw: JSON.stringify({ email: '{{adminEmail}}', password: '{{adminPassword}}', remember: false }, null, 2) };
      } else if (multipart) {
        request.body = { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: [] }] };
      } else if (jsonBody) {
        request.header.push({ key: 'Content-Type', value: 'application/json' });
        request.body = { mode: 'raw', raw: JSON.stringify(example(doc, jsonBody) ?? {}, null, 2), options: { raw: { language: 'json' } } };
      }
      const item: Json = { name: op.summary ? `${method.toUpperCase()} ${path.replace('/api/v1', '')} · ${op.summary}` : `${method.toUpperCase()} ${path.replace('/api/v1', '')}`, request };
      if (path.endsWith('/auth/login') && method === 'post') item.event = [{ listen: 'test', script: { type: 'text/javascript', exec: LOGIN_TEST } }];
      if (path.endsWith('/auth/refresh') && method === 'post') item.event = [{ listen: 'test', script: { type: 'text/javascript', exec: LOGIN_TEST } }];
      if (!folders.has(tag)) folders.set(tag, []);
      folders.get(tag)!.push(item);
    }
  }
  const order = ['auth', 'health'];
  const names = [...folders.keys()].sort((a, b) => {
    const ia = order.indexOf(a.toLowerCase());
    const ib = order.indexOf(b.toLowerCase());
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  return {
    info: {
      name: 'Shramik CRM',
      description:
        'Generated from the OpenAPI document (npm run openapi). Run "auth › POST /auth/login" first: it stores the access token in the environment. The refresh token is an httpOnly cookie that Postman keeps in its cookie jar for /api/v1/auth/refresh.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    item: names.map((n) => ({ name: n, item: folders.get(n) })),
    variable: [],
  };
}

async function main() {
  const app = await createApp();
  const doc = buildOpenApi(app) as unknown as Json;
  // Requests use {{baseUrl}} (e.g. http://localhost:3000), paths already include /api/v1.
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'shramik-crm.openapi.json'), JSON.stringify(doc, null, 2));
  const collection = toPostman(doc);
  writeFileSync(resolve(outDir, 'Shramik CRM.postman_collection.json'), JSON.stringify(collection, null, 2));
  const environment = {
    name: 'Shramik CRM (local)',
    values: [
      { key: 'baseUrl', value: 'http://localhost:3000', type: 'default', enabled: true },
      { key: 'adminEmail', value: '', type: 'default', enabled: true },
      { key: 'adminPassword', value: '', type: 'secret', enabled: true },
      { key: 'accessToken', value: '', type: 'secret', enabled: true },
    ],
    _postman_variable_scope: 'environment',
  };
  writeFileSync(resolve(outDir, 'Shramik CRM (local).postman_environment.json'), JSON.stringify(environment, null, 2));
  const count = collection.item.reduce((n, f) => n + (f.item?.length ?? 0), 0);
  console.log(`OpenAPI: ${Object.keys(doc.paths ?? {}).length} paths. Postman: ${count} requests in ${collection.item.length} folders → ${outDir}`);
  await app.close();
  process.exit(0);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
