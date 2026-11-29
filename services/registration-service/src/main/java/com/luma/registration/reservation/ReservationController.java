package com.luma.registration.reservation;

import com.luma.registration.common.web.ApiException;
import com.luma.registration.common.web.IdentityHeaders;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
public class ReservationController {

    private final ReservationService service;

    public ReservationController(ReservationService service) {
        this.service = service;
    }

    @PostMapping("/events/{eventId}/reservations")
    public Object create(@PathVariable UUID eventId,
                         @RequestHeader(value = "X-User-Id", required = false) String userId,
                         @RequestHeader(value = "X-User-Email", required = false) String recipientEmail,
                         @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
                         @Valid @RequestBody CreateReservationRequest request) {
        // Danh tính chốt trước mọi kiểm tra khác: header rác phải là 401 chứ không phải 500 khi
        // service parse UUID bên trong transaction giữ chỗ.
        String caller = IdentityHeaders.requireUserId(userId);
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "IDEMPOTENCY_KEY_REQUIRED",
                    "Yêu cầu giữ chỗ phải kèm header Idempotency-Key.");
        }
        if (recipientEmail == null || recipientEmail.isBlank()) {
            // BR-RSV-06: không đoán email, không gọi sang Identity.
            throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED",
                    "Thiếu header X-User-Email cho yêu cầu giữ chỗ.");
        }
        List<ReservationService.ItemInput> items = request.items().stream()
                .map(item -> new ReservationService.ItemInput(item.ticketTypeId(), item.quantity()))
                .toList();
        return service.reserve(new ReservationService.Command(
                caller, recipientEmail, eventId, items, idempotencyKey));
    }

    @GetMapping("/reservations/{reservationId}")
    public ReservationService.ReservationView get(@PathVariable UUID reservationId,
                                                  @RequestHeader(value = "X-User-Id", required = false) String userId) {
        return service.get(reservationId, IdentityHeaders.requireUserId(userId));
    }

    @DeleteMapping("/reservations/{reservationId}")
    public Map<String, String> delete(@PathVariable UUID reservationId,
                                      @RequestHeader(value = "X-User-Id", required = false) String userId) {
        return service.release(reservationId, IdentityHeaders.requireUserId(userId));
    }

    /**
     * Endpoint nội bộ cho saga (catalog §3): Gateway không route, UI không có nút xác nhận
     * (BR-RSV-01) — consumer `PaymentSucceeded` gọi thẳng use-case trong tiến trình. Để lại đây
     * đúng một đường vận hành/manual, vẫn chặn 403 khi người gọi không phải chủ giữ chỗ.
     */
    @PostMapping("/reservations/{reservationId}/confirm")
    public ReservationService.FreeResponse confirm(@PathVariable UUID reservationId,
                                                   @RequestHeader(value = "X-User-Id", required = false) String userId) {
        ReservationService.ConfirmResult result = service.confirm(reservationId, IdentityHeaders.requireUserId(userId));
        return switch (result.outcome()) {
            case "CONFIRMED" -> result.issued();
            case "FORBIDDEN" -> throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "Tài khoản không được phép thực hiện yêu cầu này.");
            case "NOT_FOUND" -> throw new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND",
                    "Không tìm thấy tài nguyên.");
            default -> throw new ApiException(HttpStatus.CONFLICT, "CONFLICT",
                    "Reservation không còn ở trạng thái HELD (đã confirm hoặc đã hết hạn).");
        };
    }
}
