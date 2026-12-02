package com.luma.registration.common.web;

import org.springframework.http.HttpStatus;

import java.util.UUID;

/**
 * Chốt danh tính ở ranh giới HTTP. Gateway verify JWT rồi set `X-User-Id` (catalog §0), nên header
 * thiếu hoặc không phải UUID nghĩa là chưa có phiên hợp lệ — 401 `UNAUTHENTICATED`, không phải 400 và
 * cũng không phải 500 do `UUID.fromString` nổ bên trong transaction nghiệp vụ.
 */
public final class IdentityHeaders {

    private IdentityHeaders() {
    }

    public static String requireUserId(String raw) {
        if (raw != null && !raw.isBlank()) {
            try {
                UUID.fromString(raw);
                return raw;
            } catch (IllegalArgumentException notAnAccount) {
                // rơi xuống 401
            }
        }
        throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHENTICATED", "Phiên hết hạn, đăng nhập lại.");
    }
}
