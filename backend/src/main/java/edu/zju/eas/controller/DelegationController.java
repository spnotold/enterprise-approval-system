package edu.zju.eas.controller;

import edu.zju.eas.dto.common.UserBrief;
import edu.zju.eas.dto.flow.DelegationDtos.Create;
import edu.zju.eas.dto.flow.DelegationDtos.View;
import edu.zju.eas.response.ApiResponse;
import edu.zju.eas.security.CurrentUser;
import edu.zju.eas.service.flow.DelegationService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/me/delegations")
@PreAuthorize("hasAuthority('TASK_HANDLE') and !hasRole('SYS_ADMIN')")
@RequiredArgsConstructor
public class DelegationController {
    private final DelegationService delegations;

    @GetMapping("/candidates")
    public ApiResponse<List<UserBrief>> candidates(@AuthenticationPrincipal CurrentUser user) {
        return ApiResponse.ok(delegations.candidates(user.id()));
    }

    @GetMapping
    public ApiResponse<List<View>> list(@AuthenticationPrincipal CurrentUser user) {
        return ApiResponse.ok(delegations.list(user.id()));
    }

    @PostMapping
    public ApiResponse<Void> create(@AuthenticationPrincipal CurrentUser user, @Valid @RequestBody Create request) {
        delegations.create(user.id(), request);
        return ApiResponse.ok();
    }

    @PostMapping("/{id}/revoke")
    public ApiResponse<Void> revoke(@AuthenticationPrincipal CurrentUser user, @PathVariable Long id) {
        delegations.revoke(user.id(), id);
        return ApiResponse.ok();
    }
}
