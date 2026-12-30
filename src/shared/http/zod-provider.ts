import type {
  FastifySchema,
  FastifySchemaCompiler,
  FastifySerializerCompiler,
  FastifyTypeProvider,
} from 'fastify';
import { z, type ZodTypeAny } from 'zod';
import { v3Messages } from '../validation/v3-messages.js';

export interface ZodTypeProvider extends FastifyTypeProvider {
  validator: this['schema'] extends ZodTypeAny ? z.output<this['schema']> : unknown;
  serializer: this['schema'] extends ZodTypeAny ? z.input<this['schema']> : unknown;
}

const isZod = (value: unknown): value is ZodTypeAny =>
  typeof value === 'object' && value !== null && typeof (value as ZodTypeAny).safeParse === 'function';

export const validatorCompiler: FastifySchemaCompiler<unknown> =
  ({ schema }) =>
  (data) => {
    if (!isZod(schema)) return { value: data };
    const result = schema.safeParse(data, { error: v3Messages });
    return result.success ? { value: result.data } : { error: result.error };
  };

export const serializerCompiler: FastifySerializerCompiler<unknown> =
  ({ schema }) =>
  (data) =>
    JSON.stringify(isZod(schema) ? schema.parse(data, { error: v3Messages }) : data);

/** `io`: lo que el cliente envia ('input') o lo que la API devuelve ('output'). */
const toJsonSchema = (schema: unknown, io: 'input' | 'output'): unknown => {
  if (!isZod(schema)) return schema;
  const json: Record<string, unknown> = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io,
    override: ({ jsonSchema }) => {
      // z.guid() anade un pattern; el contrato publicado solo declara `format: uuid`.
      if (jsonSchema.format === 'uuid') delete jsonSchema.pattern;
    },
  });
  delete json.$schema;
  return json;
};

export const jsonSchemaTransform = ({
  schema,
  url,
}: {
  schema: FastifySchema;
  url: string;
}): { schema: FastifySchema; url: string } => {
  if (!schema) return { schema, url };
  const { response, headers, querystring, body, params, ...rest } = schema as Record<
    string,
    unknown
  >;
  const out: Record<string, unknown> = { ...rest };
  if (headers) out.headers = toJsonSchema(headers, 'input');
  if (querystring) out.querystring = toJsonSchema(querystring, 'input');
  if (body) out.body = toJsonSchema(body, 'input');
  if (params) out.params = toJsonSchema(params, 'input');
  if (response) {
    out.response = Object.fromEntries(
      Object.entries(response as Record<string, unknown>).map(([status, s]) => [
        status,
        toJsonSchema(s, 'output'),
      ]),
    );
  }
  return { schema: out as FastifySchema, url };
};
