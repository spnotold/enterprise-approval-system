package edu.zju.eas.dto.flow;

import edu.zju.eas.dto.common.UserBrief;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;

import java.time.LocalDate;

public final class DelegationDtos {
    private DelegationDtos() {
    }

    public record Create(@NotNull @Positive Long delegateId, @NotNull String startDate,
                         @NotNull String endDate, @NotNull String reason) {
    }

    public enum Status { SCHEDULED, ACTIVE, EXPIRED, REVOKED }

    public record View(Long id, UserBrief delegator, UserBrief delegate, LocalDate startDate,
                       LocalDate endDate, String reason, Status status) {
    }
}
