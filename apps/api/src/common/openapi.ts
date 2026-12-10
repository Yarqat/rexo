import { Controller, Get, Injectable, type INestApplication } from '@nestjs/common';
import { ApiExcludeEndpoint, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Public } from '../auth/decorators';
import { CSRF_COOKIE, SESSION_COOKIE } from '../auth/sessions.service';

type Json = Record<string, unknown>;

/**
 * @nestjs/swagger writes OpenAPI 3.0 schemas. 3.1 dropped `nullable` in
 * favour of JSON Schema type unions, so the generated tree is rewritten.
 */
export function toOpenApi31(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toOpenApi31);
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node as Json)) out[key] = toOpenApi31(value);

  if (out.nullable === true) {
    delete out.nullable;
    if (typeof out.type === 'string') {
      out.type = [out.type, 'null'];
    } else if (Array.isArray(out.allOf) || typeof out.$ref === 'string') {
      const inner: Json = { ...out };
      for (const key of Object.keys(out)) delete out[key];
      out.anyOf = [inner, { type: 'null' }];
    }
  } else if (out.nullable === false) {
    delete out.nullable;
  }
  return out;
}

const ERROR_SCHEMA = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', description: 'Stable snake_case identifier.', examples: ['validation_failed'] },
        message: { type: 'string', description: 'A sentence a person can read.' },
        fields: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Per-field messages, keyed by the request field name.',
        },
        requestId: { type: 'string', description: 'Also sent as the X-Request-Id header; quote it when asking for help.' },
      },
    },
  },
};

@Injectable()
export class OpenApiHolder {
  document: Json = {};
}

@Controller()
export class OpenApiController {
  constructor(private readonly holder: OpenApiHolder) {}

  @Public()
  @ApiExcludeEndpoint()
  @Get('openapi.json')
  get(): Json {
    return this.holder.document;
  }
}

/** Builds the document from the controllers that are actually registered. */
export function buildOpenApi(app: INestApplication, version: string): Json {
  const config = new DocumentBuilder()
    .setTitle('Rexo.email API')
    .setDescription(
      [
        'Control-plane API for a Rexo.email server: organisations, domains, mailboxes, aliases, administrators and server health.',
        '',
        `**Signing in.** The admin panel uses the HttpOnly cookie \`${SESSION_COOKIE}\`. Every request that changes something must also send the header \`X-Rexo-CSRF\` with the value of the \`${CSRF_COOKIE}\` cookie. Scripts send \`Authorization: Bearer <api token>\` instead and need no CSRF header.`,
        '',
        '**Errors.** Every error has the shape `{ "error": { "code", "message", "fields"?, "requestId" } }` with a matching HTTP status.',
        '',
        '**Lists.** List endpoints answer `{ "items", "total", "page", "pageSize" }` and accept `?page=&pageSize=&q=`.',
      ].join('\n'),
    )
    .setVersion(version)
    .addServer('/')
    .addCookieAuth(SESSION_COOKIE, { type: 'apiKey', in: 'cookie', name: SESSION_COOKIE }, 'session')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'API token created in the admin panel.' }, 'apiToken')
    .addSecurityRequirements('session')
    .addSecurityRequirements('apiToken')
    .build();

  const raw = SwaggerModule.createDocument(app, config) as unknown as Json;
  const doc = toOpenApi31(raw) as Json;
  doc.openapi = '3.1.0';

  const components = (doc.components ?? {}) as Json;
  const schemas = (components.schemas ?? {}) as Json;
  schemas.Error = ERROR_SCHEMA;
  components.schemas = schemas;
  doc.components = components;

  // The document describes itself too; it is excluded from scanning only
  // because its return type is a free-form object.
  const paths = (doc.paths ?? {}) as Json;
  paths['/api/v1/openapi.json'] = {
    get: {
      tags: ['system'],
      summary: 'This document.',
      security: [],
      responses: { '200': { description: 'OpenAPI 3.1 document.', content: { 'application/json': { schema: { type: 'object' } } } } },
    },
  };
  // Webmail's internal API is not public. Its controllers are excluded from
  // scanning already; this keeps it out even if one is declared by hand.
  for (const route of Object.keys(paths)) {
    if (route === '/api/v1/internal' || route.startsWith('/api/v1/internal/')) delete paths[route];
  }
  // Every operation can fail in the standard way.
  for (const item of Object.values(paths)) {
    for (const operation of Object.values(item as Json)) {
      if (!operation || typeof operation !== 'object') continue;
      if ((operation as Json)['x-public'] === true) {
        delete (operation as Json)['x-public'];
        (operation as Json).security = [];
      }
      const responses = ((operation as Json).responses ?? {}) as Json;
      responses.default ??= {
        description: 'Error.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      };
      (operation as Json).responses = responses;
    }
  }
  doc.paths = paths;
  return doc;
}
