package com.vaultsync;

import java.util.List;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.Environment;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class VaultSyncApplication {

    public static void main(String[] args) {
        ConfigurableApplicationContext primary = SpringApplication.run(VaultSyncApplication.class, args);
        startExtraVaults(primary.getEnvironment());
    }

    /**
     * Optional extra vaults inside the same application.
     *
     * <p>Every extra vault runs as an independent Spring context in the same JVM process: its
     * own embedded Tomcat, watcher thread, H2 database, storage path and tokens. The list
     * {@code vault-sync.extra-vaults} in the configuration turns it on. It is empty by default,
     * and then only the main vault runs.
     *
     * <p>This adds a vault, for a family member for example, without another process or
     * service and without touching the rest of the code: the existing beans (FileStorageService,
     * VaultWatcherService, sync, datasource) are instantiated in the child context with
     * {@code vault-sync.*} and {@code server.port} overridden. Isolation is complete: one
     * thread and one database per vault.
     */
    static void startExtraVaults(Environment env) {
        List<ExtraVault> vaults = Binder.get(env)
                .bind("vault-sync.extra-vaults", Bindable.listOf(ExtraVault.class))
                .orElse(List.of());
        for (ExtraVault v : vaults) {
            // token/mcpToken included: without them toArgs() would pass the literal string
            // "null" as the auth token — an accidentally guessable credential.
            if (v.id() == null || v.port() == 0 || v.storagePath() == null
                    || v.token() == null || v.mcpToken() == null) {
                continue;
            }
            new SpringApplicationBuilder(VaultSyncApplication.class)
                    .run(v.toArgs());
        }
    }
}
