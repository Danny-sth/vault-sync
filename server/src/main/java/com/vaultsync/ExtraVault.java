package com.vaultsync;

/**
 * An additional vault ({@code vault-sync.extra-vaults[]}).
 *
 * <p>Every extra vault is isolated: its own {@code port}, {@code storagePath}, tokens and H2
 * database ({@code dbPath}). {@link #toArgs()} returns them as command-line arguments
 * ({@code --key=val}) for the child Spring context. Command-line arguments have the highest
 * priority and override the {@code application.yml} in the jar, while
 * {@code SpringApplicationBuilder.properties()} sets default properties, which
 * application.yml overrides.
 */
public record ExtraVault(
        String id,
        int port,
        String storagePath,
        String token,
        String mcpToken,
        String dbPath) {

    String[] toArgs() {
        String data = dbPath != null ? dbPath : (storagePath + "/.vault-sync-meta");
        return new String[] {
            "--server.port=" + port,
            // Plain HTTP behind a reverse proxy: no SSL or keystore of its own.
            "--server.ssl.enabled=false",
            "--vault-sync.storage-path=" + storagePath,
            "--vault-sync.token=" + token,
            "--vault-sync.mcp-token=" + mcpToken,
            "--spring.datasource.url=jdbc:h2:file:" + data + "/metadata;DB_CLOSE_DELAY=-1",
            "--spring.ai.mcp.server.name=vault-sync-" + id,
            // A child context starts no extra vaults of its own (no recursion): the list is empty.
            "--vault-sync.extra-vaults=",
        };
    }
}
