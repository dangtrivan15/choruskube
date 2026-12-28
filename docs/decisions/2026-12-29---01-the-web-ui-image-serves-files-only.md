# The web UI image serves files only, and the browser calls the API at its own address

**Status:** current

## Context

The web UI image could relay `/api`, `/ws`, `/internal` and the API docs to the API server. Both Compose stacks
switched that on, so the browser saw the app and the API at one address. A cluster deployment never used it: its edge
routes the app and the API on separate hosts, and the API lets the app's origin read its replies.

The relay was deployment plumbing that core shipped and maintained. It needed a second server config, a mode switch
and a hard-coded upstream name, and its path forwarding needed a security fix of its own. It also fell short of what
it was for. It forwarded the Host without its port, so the API judged the live-updates connection cross-origin and
accepted it only from the one listed origin.

Open mode already enforces the allowed-origins list: Spring Security applies the `CorsConfigurationSource` bean to
the filter chain in every auth mode.

## Decision

- The image serves the built files and nothing else: no relay, no mode switch.
- The browser calls the API at the full address in `API_BASE_URL`. The API's `cors.allowed-origins`
  (`CORS_ALLOWED_ORIGINS`) lists the origins whose pages may read its replies.
- The Compose stack sets both for `localhost`. Setting `PUBLIC_HOST` in `.env` adds the machine's own address, for
  opening the UI from another device. Any other front door, such as a reverse proxy, a gateway or TLS, belongs to
  whoever deploys core.

## Consequences

- The Compose stacks and a cluster deployment take the same path, a cross-origin API checked against the list, and
  e2e exercises it.
- Swagger and the actuator are reached on the API's own port, not through the UI's.
- An install that set `NGINX_PROXY_API=true` with a relative `API_BASE_URL` has to set the API's full address and list
  its UI's origin. The image ignores the old switch.
- The allowed-origins list must never default to every origin. Open mode has no login, so the list is what keeps
  other websites from reading or driving the stack through the user's browser.
