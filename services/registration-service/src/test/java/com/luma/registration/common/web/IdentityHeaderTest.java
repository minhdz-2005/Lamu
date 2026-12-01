package com.luma.registration.common.web;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Catalog §0: danh tính do Gateway set. Mọi endpoint MUST có người gọi phải chốt header NGAY tại
 * ranh giới HTTP — thiếu hoặc rác là 401 `UNAUTHENTICATED`, không phải 400 (không phải lỗi dữ liệu)
 * và càng không phải 500 khi `UUID.fromString` nổ bên trong transaction nghiệp vụ.
 * Không cần fixture: nếu request chạm tới DB thì có nghĩa là chốt danh tính đã bị đặt sai chỗ.
 */
@SpringBootTest
@AutoConfigureMockMvc
class IdentityHeaderTest {

    @Autowired
    private MockMvc mvc;

    private final UUID eventId = UUID.randomUUID();
    private final UUID reservationId = UUID.randomUUID();
    private final UUID ticketTypeId = UUID.randomUUID();

    private static final String NOT_A_UUID = "user-123";

    private String basket() {
        return "{\"items\":[{\"ticket_type_id\":\"" + ticketTypeId + "\",\"quantity\":1}]}";
    }

    private String ticketTypeBody() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        return """
                {"name":"VIP","price":"150000.00","currency":"VND","capacity":100,
                 "sales_start":"%s","sales_end":"%s"}"""
                .formatted(now.minusHours(1), now.plusHours(1));
    }

    @Test
    void giuIdThieuHoacRacThi401KhongPhai500() throws Exception {
        mvc.perform(post("/events/" + eventId + "/reservations")
                        .header("X-User-Email", "buyer@test.local").header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON).content(basket()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHENTICATED"));

        mvc.perform(post("/events/" + eventId + "/reservations")
                        .header("X-User-Id", NOT_A_UUID)
                        .header("X-User-Email", "buyer@test.local").header("Idempotency-Key", UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON).content(basket()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHENTICATED"));
    }

    @Test
    void docVaHuyReservationCungChotDanhTinhTruocKhiTraBang() throws Exception {
        mvc.perform(get("/reservations/" + reservationId).header("X-User-Id", NOT_A_UUID))
                .andExpect(status().isUnauthorized());
        mvc.perform(delete("/reservations/" + reservationId))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/reservations/" + reservationId + "/confirm").header("X-User-Id", NOT_A_UUID))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void taoVaSuaLoaiVeKhongChoIdRacXuongAuthorizationCheck() throws Exception {
        mvc.perform(post("/events/" + eventId + "/ticket-types")
                        .header("X-User-Id", NOT_A_UUID)
                        .contentType(MediaType.APPLICATION_JSON).content(ticketTypeBody()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHENTICATED"));

        mvc.perform(patch("/ticket-types/" + ticketTypeId)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"capacity\":200}"))
                .andExpect(status().isUnauthorized());
    }
}
