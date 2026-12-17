package com.vaultsync.config;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SecurityConfigTest {

    @ParameterizedTest
    @ValueSource(strings = {"/actuator/health", "/actuator/health/liveness", "/ws", "/ws/info", "/mcp", "/mcp/x", "/sse"})
    void plainPublicPathsPassWithoutToken(String uri) {
        assertTrue(SecurityConfig.isPublic(uri));
    }

    /** 17.12.2026: /%61pi/list was routed to the file API by Spring MVC, past the "/api" check. */
    @ParameterizedTest
    @ValueSource(strings = {
            "/api/list", "/%61pi/list", "/%2561pi/list", "/api;x=1/list", "//api/list", "/./api/list",
            "/ws/../api/list", "/ws/%2e%2e/api/list", "/mcp/..;/api/list", "/ws;/../api/list",
            "/actuator", "/actuator/env", "/actuator/healthz", "/wsx", "/mcpx", "/health", "/", "",
            "/.well-known/x", "/anything/else"})
    void everythingElseNeedsTheToken(String uri) {
        assertFalse(SecurityConfig.isPublic(uri));
    }

    @Test
    void nullIsNotPublic() {
        assertFalse(SecurityConfig.isPublic(null));
    }
}
