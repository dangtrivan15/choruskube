package com.choruskube.core.runtime;

import java.util.List;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** The {@code executor.default-runtime} and {@code executor.runtimes.<name>.*} configuration; validated by the catalog. */
@ConfigurationProperties("executor")
public record AgentRuntimeProperties(String defaultRuntime, Map<String, Entry> runtimes) {

    public record Entry(String modelVendor, List<String> capabilities) {}
}
