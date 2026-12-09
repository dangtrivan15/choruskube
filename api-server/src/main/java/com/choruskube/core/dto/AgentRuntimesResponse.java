package com.choruskube.core.dto;

import java.util.List;

public record AgentRuntimesResponse(String defaultRuntime, List<Entry> runtimes) {

    public record Entry(String name, String modelVendor, List<String> capabilities) {}
}
