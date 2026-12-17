package com.vaultsync.util;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TokenValidatorTest {

    @Test
    void matchingTokenPasses() {
        assertTrue(TokenValidator.validate("0123456789abcdef", "0123456789abcdef"));
        assertFalse(TokenValidator.validate("0123456789abcdeX", "0123456789abcdef"));
    }

    /** An unset token used to make an empty X-Auth-Token header a valid one. */
    @Test
    void emptyNeverMatches() {
        assertFalse(TokenValidator.validate("", ""));
        assertFalse(TokenValidator.validate(null, ""));
        assertFalse(TokenValidator.validate("", null));
    }

    @Test
    void serverRefusesToStartWithoutASecret() {
        assertThrows(IllegalStateException.class, () -> TokenValidator.requireStrong("", "t"));
        assertThrows(IllegalStateException.class, () -> TokenValidator.requireStrong(null, "t"));
        assertThrows(IllegalStateException.class, () -> TokenValidator.requireStrong("short", "t"));
        assertDoesNotThrow(() -> TokenValidator.requireStrong("0123456789abcdef", "t"));
    }
}
