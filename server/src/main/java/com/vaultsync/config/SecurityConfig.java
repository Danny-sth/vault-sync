package com.vaultsync.config;

import com.vaultsync.util.TokenValidator;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

@Configuration
public class SecurityConfig {

    @Value("${vault-sync.token}")
    private String authToken;

    // NOTE: no CorsConfigurationSource bean here. CORS is configured ONCE, in WebConfig
    // (MVC layer) — a second, unattached bean silently did nothing and just left two
    // places for the configs to drift apart.

    /** Fails the start on a missing or short token: an empty one would match an empty header. */
    @jakarta.annotation.PostConstruct
    void requireToken() {
        TokenValidator.requireStrong(authToken, "vault-sync.token");
    }

    /**
     * Whether a request passes without the sync token. Everything does NOT, except the few
     * paths that carry their own check or none by design: the health probe, the WebSocket
     * handshake (the token is checked on STOMP CONNECT) and the MCP endpoint (its own token,
     * {@code McpSecurityConfig}).
     *
     * <p>The decision reads the raw request line, while Spring MVC routes by the decoded path.
     * The earlier filter asked "does it start with /api" and let the rest through, so
     * {@code /%61pi/list} reached the controller with no token. Now the default is to demand
     * the token, and a path is public only when it is spelled plainly: any encoding, path
     * parameter or dot segment makes it non-public.
     */
    static boolean isPublic(String rawUri) {
        if (rawUri == null || rawUri.contains("%") || rawUri.contains(";")
                || rawUri.contains("//") || rawUri.contains("..") || rawUri.contains("\\")) {
            return false;
        }
        return under(rawUri, "/actuator/health") || under(rawUri, "/ws")
                || under(rawUri, "/mcp") || rawUri.equals("/sse");
    }

    private static boolean under(String uri, String prefix) {
        return uri.equals(prefix) || uri.startsWith(prefix + "/");
    }

    @Bean
    @Order(1)
    public OncePerRequestFilter tokenAuthFilter() {
        return new OncePerRequestFilter() {
            @Override
            protected void doFilterInternal(HttpServletRequest request,
                                            HttpServletResponse response,
                                            FilterChain filterChain) throws ServletException, IOException {
                if (!isPublic(request.getRequestURI())) {
                    String token = request.getHeader("X-Auth-Token");
                    if (token == null) {
                        token = request.getParameter("token");
                    }
                    if (token == null) {
                        String authHeader = request.getHeader("Authorization");
                        if (authHeader != null && authHeader.startsWith("Bearer ")) {
                            token = authHeader.substring(7);
                        }
                    }

                    if (!TokenValidator.validate(token, authToken)) {
                        response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                        response.getWriter().write("{\"error\": \"Unauthorized\"}");
                        return;
                    }
                }

                filterChain.doFilter(request, response);
            }
        };
    }
}
