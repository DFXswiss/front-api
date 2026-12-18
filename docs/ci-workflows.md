| Workflow                                                                | main              | staging           | develop                     | Ø mm:ss |
| ----------------------------------------------------------------------- | ----------------- | ----------------- | --------------------------- | ------- |
| [dfx pr guard](../.github/workflows/a38-guard.yml)                      | —                 | —                 | schedule + comment + CI run | 01:14   |
| [a38 pr event](../.github/workflows/a38-pr-event.yml)                   | release PR        | release PR        | —                           | 00:04   |
| [Auto Release PR](../.github/workflows/auto-release-pr.yaml)            | —                 | push              | push                        | 00:07   |
| [ci after review 1](../.github/workflows/ci-after-review-1.yml)         | —                 | —                 | PR after Review 1           | 00:06   |
| [test](../.github/workflows/test.yml)                                   | push + release PR | push + release PR | push + PR after Review 1    | 02:26   |
| [Release source branch](../.github/workflows/release-source-branch.yml) | PR                | PR                | —                           | 00:06   |
| [front-api DEV](../.github/workflows/front-api-dev.yaml)                | —                 | —                 | push                        | 00:25   |
| [front-api STG](../.github/workflows/front-api-stg.yaml)                | —                 | push              | —                           | 00:30   |
| [front-api PRD](../.github/workflows/front-api-prd.yaml)                | push              | —                 | —                           | 00:21   |
| [core publish](../.github/workflows/core-publish.yaml)                  | push              | —                 | —                           | —       |
| [db routes pg](../.github/workflows/db-routes-pg.yml)                   | —                 | —                 | —                           | —       |
| [cancel older test run](../.github/workflows/cancel-light-test.yml)     | —                 | —                 | —                           | —       |
