package com.vaultsync.util;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Utility class for constant-time token validation.
 */
public final class TokenValidator {

    private TokenValidator() {
    }

    /** Shortest token the server starts with. */
    static final int MIN_LENGTH = 16;

    /** Throws when a configured token is missing or too short to be a secret. */
    public static void requireStrong(String token, String property) {
        if (token == null || token.trim().length() < MIN_LENGTH) {
            throw new IllegalStateException(
                    property + " must be set to a secret of at least " + MIN_LENGTH + " characters");
        }
    }

    /**
     * Validate token in constant time to prevent timing attacks.
     *
     * @param provided the token provided by the client
     * @param expected the expected token
     * @return true if tokens match, false otherwise
     */
    public static boolean validate(String provided, String expected) {
        if (provided == null || expected == null || provided.isEmpty() || expected.isEmpty()) {
            return false;
        }
        return MessageDigest.isEqual(
                provided.getBytes(StandardCharsets.UTF_8),
                expected.getBytes(StandardCharsets.UTF_8)
        );
    }
}
