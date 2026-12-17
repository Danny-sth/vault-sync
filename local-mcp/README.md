# cipher-sync-mcp

An [MCP](https://modelcontextprotocol.io) server that gives AI agents the notes of an
[Obsidian](https://obsidian.md) vault synced with [Cipher Sync](https://github.com/Danny-sth/cipher-sync),
the self-hosted, end-to-end encrypted sync plugin.

The agent starts it as a stdio MCP server. It holds the vault key, shows the agent real paths
and plaintext, and talks to your sync server only in encrypted names and blobs. Obsidian does
not have to be running anywhere, and the server never sees a note.

```bash
curl -fsSLO https://github.com/Danny-sth/cipher-sync/releases/latest/download/cipher-sync-mcp.tgz
npm install -g ./cipher-sync-mcp.tgz

VAULT_MCP_URL=https://your-domain/mcp VAULT_MCP_TOKEN=... VAULT_PASSPHRASE=... VAULT_SALT_B64=... \
  cipher-sync-mcp --check
```

Then give the agent the command `cipher-sync-mcp` with the same four environment variables.

Tools: `vault_list`, `vault_search`, `vault_read`, `vault_write`, `vault_edit`, `vault_append`,
`vault_delete`, `vault_read_file`, `vault_write_file`.

Setup, the list of settings and the security notes are in the
[Cipher Sync README](https://github.com/Danny-sth/cipher-sync#give-ai-agents-access-to-the-vault).
