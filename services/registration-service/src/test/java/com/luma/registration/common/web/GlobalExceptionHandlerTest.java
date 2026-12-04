package com.luma.registration.common.web;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import static org.assertj.core.api.Assertions.assertThat;

class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    @AfterEach
    void donMdc() {
        MDC.remove(RequestIdFilter.MDC_KEY);
    }

    @Test
    void apiExceptionGiuDungStatusCodeVaRequestId() {
        MDC.put(RequestIdFilter.MDC_KEY, "rid-1");
        ResponseEntity<ErrorEnvelope> res =
                handler.handleApi(new ApiException(HttpStatus.CONFLICT, "SOLD_OUT", "Hết chỗ."));

        assertThat(res.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(res.getBody()).isNotNull();
        assertThat(res.getBody().error().code()).isEqualTo("SOLD_OUT");
        assertThat(res.getBody().error().message()).isEqualTo("Hết chỗ.");
        assertThat(res.getBody().error().request_id()).isEqualTo("rid-1");
    }

    @Test
    void loiKhongRoiVao500InternalError() {
        MDC.put(RequestIdFilter.MDC_KEY, "rid-2");
        ResponseEntity<ErrorEnvelope> res = handler.handleUnexpected(new RuntimeException("boom"));

        assertThat(res.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        assertThat(res.getBody()).isNotNull();
        assertThat(res.getBody().error().code()).isEqualTo("INTERNAL_ERROR");
        assertThat(res.getBody().error().request_id()).isEqualTo("rid-2");
    }

    @Test
    void chiTinhRetryAfterKhiApiExceptionKeGiaTri() {
        ResponseEntity<ErrorEnvelope> coHint = handler.handleApi(
                new ApiException(HttpStatus.CONFLICT, "EVENT_NOT_READY", "Chưa sẵn sàng.", 2L));
        ResponseEntity<ErrorEnvelope> khongHint = handler.handleApi(
                new ApiException(HttpStatus.CONFLICT, "SOLD_OUT", "Hết chỗ."));

        assertThat(coHint.getHeaders().getFirst("Retry-After")).isEqualTo("2");
        assertThat(khongHint.getHeaders().containsKey("Retry-After")).isFalse();
    }

    @Test
    void duongDanValidationTheoTenFieldCuaWire() {
        assertThat(GlobalExceptionHandler.wireField("items[0].ticketTypeId"))
                .isEqualTo("items[0].ticket_type_id");
        assertThat(GlobalExceptionHandler.wireField("salesEnd")).isEqualTo("sales_end");
        assertThat(GlobalExceptionHandler.wireField("name")).isEqualTo("name");
        assertThat(GlobalExceptionHandler.wireField("currencyCode[2]")).isEqualTo("currency_code[2]");
    }
}