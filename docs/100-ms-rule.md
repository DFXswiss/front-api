# Every API call of app.dfx.swiss within 100 ms

This is the decision record of the rule in this repository. The rules of the [README](../README.md) and of
[CONTRIBUTING.md](../CONTRIBUTING.md), "This process", stay as they are; this page says how they relate to it.

## The owner's words

> die 100 ms regel will ich auch für app.dfx.swiss

> Ich will keine RUnner Schwankungs ausreden, ich will eine top performante api

The rule is the one of agent.dfx.swiss, carried over as it is written there (DFXswiss/agent, rule E-87 and its
ADR-1191, "every API call answers within 100 ms"). DFXswiss/app holds it for its pages and the calls it makes
(`docs/100-ms-rule.md` there).

## Decision

1. No API call of app.dfx.swiss may take longer than 100 ms, for every single request, measured at the server that
   answers it: from the request line and headers received to the last byte of the answer handed to the transport,
   every wait inside that server included. One request over 100 ms breaks the rule; a percentile is never the bound.
2. A listed route of this process holds it here, as the README says: it is finished from local state within 100 ms,
   and a slower answer is a hard bug (`503` `response deadline exceeded`, an `ERROR` log, CI fails).
3. A request this process forwards holds the bound at the upstream that answers it (`BACKEND_URL`, or `WALLET_API_URL`
   for `/v1/wallet`). This process does not cut a forwarded request and attaches no deadline to the forward path
   (CONTRIBUTING.md, "This process"); the time it adds to a forwarded request is kept small, and a change that makes
   forwarding slower is a defect.
4. A wait endpoint holds its request on purpose (README, "Wait-endpoint exception"): its opening and its answer once
   the awaited event is there hold the bound, the time it waits does not count.
5. A violation is a product defect, repaired in a pull request of its own with the figures before and after. It is
   never explained with the noise of a CI runner and never answered with a higher bound.

## Measured

Measured 2026-12-17 on `develop` (bcad163) in the full-stack harness of DFXswiss/app: the listed routes the app called
(`/v1/asset`, `/v1/fiat`, `/v1/country`, `/v1/language`, `/v1/setting`, `/v1/bank`, `/v1/coin`, `/v1/statistic`)
answered in 10 to 15 ms in the browser at their slowest, `GET /v1/asset` 1.5 ms by `curl` on the same machine. In
production, from Zurich through Cloudflare, the listed routes answered within 3 ms of the median of a forwarded 404
(23.7 ms), network included.
