# @dfx.swiss/api-core

Shared core of the DFX API: TypeORM entity base classes with the public columns
of the shared tables, the DTOs of their public routes, and the mappers that
build those DTOs. The front API and the upstream backend both use this package,
so both answer the same route with the same JSON, byte for byte (same keys, same
key order, same rounding).

Contents:

- Entity base classes: `CoreEntity` (`id`, `updated`, `created`),
  `LanguageBase`, `CountryBase`, `FiatBase`, `AssetBase`, with the enums their
  columns use (`Blockchain`, `AssetType`, `AssetCategory`, `RealUnitResidence`,
  `RealUnitNationality`).
- DTOs and mappers: `LanguageDto`/`LanguageDtoMapper`,
  `CountryDto`/`CountryDtoMapper` (with `COUNTRY_DTO_COLUMNS`),
  `FiatDto`/`FiatDetailDto`/`FiatDtoMapper`,
  `AssetDto`/`AssetDetailDto`/`AssetDtoMapper`, `FeeTier`,
  `FiatPaymentMethod`.
- `roundReadable(amount, AmountType)`, the rounding of the limits.

## Use

The base classes are no entities. A consumer declares its own entity, which
inherits the columns, and keeps its private columns, relations and logic in
that subclass:

```ts
import 'reflect-metadata';
import { Entity } from 'typeorm';
import { LanguageBase, LanguageDtoMapper } from '@dfx.swiss/api-core';

@Entity('language')
export class Language extends LanguageBase {}

const json = JSON.stringify(LanguageDtoMapper.entitiesToDto(languages));
```

Load `reflect-metadata` before this package (NestJS applications do): columns
without an explicit type take their type from the TypeScript property type.
`typeorm` 0.3.27 is a peer dependency; the only runtime dependency is
`bignumber.js` 9 (the rounding). The package reads no environment.

Values the package cannot know come from the consumer as a context argument:

- `FiatDtoMapper.toDetailDto(fiat, { minVolume, maxVolume, allowedIbanCountries })`:
  the volume limits in CHF and the accepted IBAN countries (empty when the fiat
  is not buyable).
- `AssetDtoMapper.toDto(asset, { explorerUrl, available, sellOpen })` and
  `toDetailDto(asset, { ..., minVolume, maxVolume })`: the explorer link, whether
  the product switch of the asset's blockchain is on, whether the blockchain is
  open for selling in the environment, and the volume limits in CHF.

### Blockchain values outside the enum

`Blockchain` equals the backend's enum and gets no other values. It is not a
database constraint: the `blockchain` column is a plain `varchar(256)`, and
stored rows may hold a value the enum lacks. The entity reads such a value as
it is, and `AssetDtoMapper` passes it through unchanged, as the backend does
(a unit test pins this).

The DTO classes carry no Swagger or validation decorators, so the package stays
free of any web framework. A consumer that documents its API keeps its own
decorated classes with the same fields.

## What never goes into this package

This package is public. It holds only what any client of the public API may
see. Never add:

- AML, risk or sanction rules, screening, or any compliance decision;
- bank matching, payout, liquidity or trading logic;
- integrations with third-party services, and their clients or settings;
- secrets, credentials, environment reads (`process.env`), host names,
  network addresses or other names of the infrastructure;
- private columns, relations or logic of the backend: they stay in the
  consumer's subclass.

`npm run check:architecture` enforces the mechanical part: a file in `src` may
import only `typeorm`, `bignumber.js` and relative paths (the TypeScript
parser finds every `import`, `export ... from`, `import x = require(...)`,
`import(...)` and `require(...)`, whatever its spacing or comments; a module
name that is no fixed string, also a template literal with `${`, counts as a
violation), every `require` of the built `dist/**/*.js` must name one of them
as well, a file in `src` must
not name `require`, `module`, `eval`, `Function`, `globalThis` or `global`
and must not access a `constructor` property (they load modules, run text as code or reach the global object, so they could
bypass the other rules), must not use the `process` object,
must not match a pattern of internal names (`architecture/denylist.json`:
private network addresses, internal domains, environment host names,
credential assignments), and must not name the forbidden areas (`aml`,
`sanction`, `scorechain`, `ikna`, `liquidity`, `payout`, `risk`, matched at
the start of any identifier part, in any letter case). The denylist holds only
generic patterns, no real names. Its `allowedWords` lift one word for one named
file with a reason; the only entry is `sanction` in
`src/entity/realunit.enum.ts`, because `RealUnitResidence.SANCTION`
(`'Sanction'`) is a stored value the public country route returns, and that
file holds enum members only (`test/core-suite.sh` checks both). A review
decides the rest.

## Versioning

The package follows semantic versioning. A change of a shared table or of a
public DTO starts here: first a new core version (raise `version` in
`package.json` in the same pull request), then the consumers move to it. A
column definition here must equal the database schema the backend runs
(name, type, length, nullable, default, unique); the backend owns its
migrations. A removed or renamed column or DTO field is a major version.

A merge into `main` that changes `packages/core` runs
`.github/workflows/core-publish.yaml`. Its `build` job, without an OIDC
token, installs, builds, tests and checks the package and uploads the packed
tarball. Its `publish` job, in the environment `npm-publish` and on `main`
only, gets the OIDC token, runs none of the package's code or dependencies,
and publishes exactly that tarball with provenance, unless that version is
published already. The workflow can also be started by hand
(`workflow_dispatch`); the publish job refuses every branch except `main`.

## One-time setup

An owner of the npm organization `dfx.swiss` does this once on npmjs:

1. Create the package `@dfx.swiss/api-core` (public): npmjs sets a trusted
   publisher only on a package that exists, so the owner publishes the first
   version by hand from a clean checkout of `main`
   (`npm ci && npm run build && npm publish --access public` in
   `packages/core`). The workflow then skips that version and publishes every
   later one.
2. In the package settings on npmjs add a trusted publisher of type GitHub
   Actions with:
   - Organization or user: `DFXswiss`
   - Repository: `front-api` (GitHub repository `DFXswiss/front-api`)
   - Workflow filename: `core-publish.yaml`
   - Environment name: `npm-publish`
3. Optional: in the package settings require two-factor authentication and
   disallow tokens, so only the trusted publisher can publish.

A repository admin creates the GitHub environment `npm-publish` (Settings →
Environments) with the deployment branch `main` only. The workflow needs no
stored credential; its publish job signs in to npmjs with the job's OIDC
token (`id-token: write`).

## Development

Node.js 24.

```bash
npm ci
npm run build                # dist/ with declarations
npm test                     # unit tests, 100% coverage of src
npm run check:architecture   # the rules above (after the build: it reads dist)
```

`bash test/core-suite.sh` in the repository root runs all of them and the pins
of the publish workflow.
