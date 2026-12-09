package com.choruskube.core.controller;

import com.choruskube.core.dto.AgentRuntimesResponse;
import com.choruskube.core.runtime.AgentRuntimeCatalog;
import com.choruskube.core.runtime.RuntimeCapability;
import java.util.Comparator;
import java.util.List;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/agent-runtimes")
public class AgentRuntimeController {

    private final AgentRuntimeCatalog catalog;

    public AgentRuntimeController(AgentRuntimeCatalog catalog) {
        this.catalog = catalog;
    }

    @PreAuthorize("@orgSecurity.canRead()")
    @GetMapping
    public AgentRuntimesResponse list() {
        List<AgentRuntimesResponse.Entry> runtimes = catalog.all().stream()
                .map(r -> new AgentRuntimesResponse.Entry(
                        r.name(),
                        r.modelVendor(),
                        r.capabilities().stream()
                                .map(RuntimeCapability::wire)
                                .sorted(Comparator.naturalOrder())
                                .toList()))
                .toList();
        return new AgentRuntimesResponse(catalog.defaultRuntime().name(), runtimes);
    }
}
