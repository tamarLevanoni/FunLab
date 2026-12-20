# FunLab project instructions

## Handling inaccuracies

Assess whether an inaccuracy could materially affect what the user sees, decides, or can do. If it could, fix the underlying behavior with a general rule that also helps similar cases. Leave narrow inaccuracies with no material impact alone.

## Backward compatibility

Maintain only the current implementation and specification. A change supersedes the previous behavior and contracts. Remove the code, tests, and documentation that exist solely to support the behavior it replaces.

Use a single current contract for APIs, catalog and index schemas, and Temporal Workflows and Activities. Breaking changes are allowed. Skip compatibility adapters, legacy formats, and Workflow replay patches. When an incompatible change affects an existing conversation or generated index, start a fresh conversation or rebuild the index.

## Test file placement

Place new or relocated `*.test.ts` files under `test/` at the repository root. This applies to unit tests, integration tests, and tests that use running services.

When you add or move a test file, update the relevant `test:*` command in `package.json`.
