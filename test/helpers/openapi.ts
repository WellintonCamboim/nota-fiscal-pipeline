import { Ajv, type ValidateFunction } from 'ajv';
import addFormatsPlugin from 'ajv-formats';
import { loadOpenApiDocument } from '../../src/configure-docs.js';

/** O recorte mínimo da especificação que os testes precisam (OpenAPI 3.0). */
export interface SchemaObject {
  $ref?: string;
  [keyword: string]: unknown;
}
export interface ExampleObject {
  summary?: string;
  value: unknown;
}
export interface MediaObject {
  schema?: SchemaObject;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}
export interface ResponseObject {
  $ref?: string;
  description?: string;
  content?: { 'application/json'?: MediaObject };
}
export interface OperationObject {
  operationId: string;
  tags?: string[];
  summary?: string;
  description?: string;
  requestBody?: { content: { 'application/json': MediaObject } };
  responses: Record<string, ResponseObject>;
}
export interface Spec {
  openapi: string;
  paths: Record<string, Record<string, OperationObject>>;
  components: {
    schemas: Record<string, SchemaObject>;
    responses: Record<string, ResponseObject>;
  };
}

export const spec = loadOpenApiDocument() as unknown as Spec;

// ajv-formats é CommonJS: sob NodeNext o tipo do `default` não declara a chamada.
const addFormats = addFormatsPlugin as unknown as (instance: Ajv) => Ajv;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
// Os `$ref: '#/components/...'` da especificação resolvem contra este documento.
ajv.addSchema({ components: spec.components }, 'openapi');

/** Validador de um esquema da especificação (por `$ref` ou inline). */
export function validatorFor(schema: SchemaObject): ValidateFunction {
  return ajv.compile(
    schema.$ref?.startsWith('#') ? { $ref: `openapi${schema.$ref}` } : schema,
  );
}

export function schemaNamed(name: string): ValidateFunction {
  return validatorFor({ $ref: `#/components/schemas/${name}` });
}

export function resolveResponse(response: ResponseObject): ResponseObject {
  if (!response.$ref) return response;
  const name = response.$ref.split('/').pop() as string;
  return spec.components.responses[name];
}

export interface DocumentedResponse {
  method: string;
  path: string;
  status: string;
  response: ResponseObject;
}

/** Toda resposta documentada: (método, caminho, status). */
export function documentedResponses(): DocumentedResponse[] {
  return Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).flatMap(([method, operation]) =>
      Object.entries(operation.responses).map(([status, response]) => ({
        method: method.toUpperCase(),
        path,
        status,
        response: resolveResponse(response),
      })),
    ),
  );
}

/** Os exemplos nomeados de uma mídia JSON (`example` vira um exemplo chamado "example"). */
export function examplesOf(
  media: MediaObject | undefined,
): Record<string, unknown> {
  if (!media) return {};
  if (media.examples) {
    return Object.fromEntries(
      Object.entries(media.examples).map(([name, example]) => [
        name,
        example.value,
      ]),
    );
  }
  return media.example === undefined ? {} : { example: media.example };
}

export const jsonOf = (response: ResponseObject): MediaObject | undefined =>
  response.content?.['application/json'];

export function operationOf(method: string, path: string): OperationObject {
  return spec.paths[path][method.toLowerCase()];
}
