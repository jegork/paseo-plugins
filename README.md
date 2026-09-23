# paseo-plugins

Plugins for [Paseo](https://paseo.sh).

| Plugin | Package |
| --- | --- |
| [ado](paseo-ado) | `@jegormeister/paseo-ado` |
| [agent-tree](paseo-agent-tree) | `@jegormeister/paseo-agent-tree` |
| [agentmemory](paseo-agentmemory) | `@jegormeister/paseo-agentmemory` |
| [codegraph](paseo-codegraph) | `@jegormeister/paseo-codegraph` |
| [grafana](paseo-grafana) | `@jegormeister/paseo-grafana` |
| [runtime-radar](paseo-runtime-radar) | `@jegormeister/paseo-runtime-radar` |
| [space](paseo-space) | `@jegormeister/paseo-space` |
| [tidy-timeline](paseo-tidy-timeline) | `@jegormeister/paseo-tidy-timeline` |

```bash
paseo plugin install npm:@jegormeister/paseo-codegraph
```

Releases are managed by release-please: conventional commits touching a plugin's directory open a release PR for it, and merging that PR publishes the new version to npm.
