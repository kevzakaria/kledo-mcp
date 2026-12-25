# Kledo MCP

[Bahasa Indonesia](README.md) · **English**

Ask about Kledo invoices, payments, and sales in Claude Desktop, Codex, Cursor, or another AI app that supports MCP. The server runs locally with **read-only access** to one Kledo company.

This independent project is unaffiliated with Kledo.

## Try asking

- How much did we receive this month from invoice payments and sales order deposits? Show them separately.
- Which customer invoices are overdue?
- How much did we pay this supplier last week? Include batch payments.

## Get started

You need Node.js 22.19 or later, npm, and access to [Settings > Integration > Open API](docs/configuration.md#finding-the-kledo-values) in Kledo.

1. Set `KLEDO_API_BASE_URL` and `KLEDO_API_TOKEN` in your AI app's [private environment](docs/configuration.md#environment-variables). Keep the token out of chat and Git.
2. Add a **stdio** server named `kledo` in your app's [MCP settings](docs/client-setup.md#npm-package).

   | Command | Arguments |
   | --- | --- |
   | `npx` | `--yes` `kledo-mcp@0.6.0` |

3. Restart the app and try one of the questions above.

For features not yet on [npm](https://www.npmjs.com/package/kledo-mcp), use the [setup wizard from source](docs/configuration.md#setup-wizard).

In the source build, use the [supplier reports](docs/tool-reference.md#report-catalog) to see what you owe today, when each bill is due, and what you paid during the selected period.

## Guides

[Client setup](docs/client-setup.md) · [Tools and reports](docs/tool-reference.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)
