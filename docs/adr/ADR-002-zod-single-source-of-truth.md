# ADR-002: Zod as the single source of truth for validation, types and OpenAPI

## Context
The API needs request validation, typed handlers, response shaping and OpenAPI documentation. Maintaining these
separately (JSON Schema + TypeScript types + hand-written docs) drifts over time.

## Decision
Define each contract once as a Zod schema and derive everything from it:
- input validation (`params`, `querystring`) via a Fastify validator compiler;
- handler types via a small `ZodTypeProvider`;
- response serialization through the response schema (undeclared fields never leave the API);
- OpenAPI through `@fastify/swagger` with a transform based on Zod's own `z.toJSONSchema`
  (`openapi-3.0` target).

The adapter is ~60 lines in `src/shared/http/zod-provider.ts` instead of a third-party type-provider package.

## Alternatives
- `fastify-type-provider-zod`: fine, but its major versions are tied to specific Zod majors, and compatibility with
  the exact Fastify/Zod pair in use could not be verified up front. A small in-repo adapter removes that coupling.
- Native Fastify JSON Schema + Ajv: duplicates types and loses Zod's ergonomics.
- Hand-written OpenAPI: guaranteed to drift.

## Consequences
- One definition per contract; docs cannot disagree with runtime behavior.
- We own ~60 lines of glue and must keep it working across Fastify/Zod upgrades (covered by tests, including
  a test that the OpenAPI spec is generated).
- Validation messages are part of the API contract. Since Zod 4 they are kept in their Zod 3 wording by an error map
  passed on each parse call (`shared/validation/v3-messages.ts`), and string length checks use its `onlyStrings` option.
- Integers are declared with `int()` (`shared/validation/int.ts`) instead of `.int()`, which in Zod 4 stops later
  checks, rejects values above 2^53 and adds bounds to the OpenAPI schema.
- The same library validates input and output, so both fail with a `ZodError`. The error handler tells them apart
  by origin, not by class: only errors Fastify tags with `validationContext` (request validation) are `400`; any
  other `ZodError` is a logged `500` (`tests/unit/errors.test.ts`).
- Contract tests (`tests/unit/contract.test.ts`) pin messages and OpenAPI fragments.
- If the ecosystem package proves stable across our versions, swapping it in is a local change.
