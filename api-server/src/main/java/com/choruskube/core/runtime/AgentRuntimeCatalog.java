package com.choruskube.core.runtime;

import com.choruskube.core.exception.UnknownAgentRuntimeException;
import jakarta.annotation.Nullable;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;

/** The configured agent runtimes. Validated at construction so a bad catalog fails boot rather than a run. */
@Component
public class AgentRuntimeCatalog {

    // The agent driver validates this same pattern and fails the node on a mismatch; a vendor id
    // also becomes a file name, an env-var suffix and a route segment, so keep the two in step.
    private static final Pattern NAME = Pattern.compile("[a-z0-9][a-z0-9-]*");

    private final Map<String, AgentRuntime> byName;
    private final AgentRuntime defaultRuntime;

    public AgentRuntimeCatalog(AgentRuntimeProperties props) {
        Map<String, AgentRuntime> built = new LinkedHashMap<>();
        Map<String, AgentRuntimeProperties.Entry> entries = props.runtimes() == null ? Map.of() : props.runtimes();
        entries.forEach((name, entry) -> built.put(name, build(name, entry)));
        String defaultName = props.defaultRuntime();
        if (defaultName == null || !built.containsKey(defaultName)) {
            throw new IllegalStateException("executor.default-runtime '" + defaultName
                    + "' is not one of executor.runtimes: " + built.keySet());
        }
        this.byName = Map.copyOf(built);
        this.defaultRuntime = built.get(defaultName);
    }

    private static AgentRuntime build(String name, AgentRuntimeProperties.Entry entry) {
        if (!NAME.matcher(name).matches()) {
            throw new IllegalStateException(
                    "Invalid agent runtime name '" + name + "': use lowercase letters, digits, '-'");
        }
        String vendor = entry == null ? null : entry.modelVendor();
        if (vendor == null || !NAME.matcher(vendor).matches()) {
            throw new IllegalStateException(
                    "Agent runtime '" + name + "' has an invalid model-vendor '" + vendor + "'");
        }
        Set<RuntimeCapability> caps = EnumSet.noneOf(RuntimeCapability.class);
        for (String wire : entry.capabilities() == null ? List.<String>of() : entry.capabilities()) {
            try {
                caps.add(RuntimeCapability.fromWire(wire));
            } catch (IllegalArgumentException e) {
                throw new IllegalStateException("Agent runtime '" + name + "': " + e.getMessage(), e);
            }
        }
        return new AgentRuntime(name, vendor, Set.copyOf(caps));
    }

    public AgentRuntime defaultRuntime() {
        return defaultRuntime;
    }

    public AgentRuntime require(String name) {
        AgentRuntime runtime = byName.get(name);
        if (runtime == null) {
            throw new UnknownAgentRuntimeException(name);
        }
        return runtime;
    }

    public AgentRuntime resolve(@Nullable String name) {
        return name == null || name.isBlank() ? defaultRuntime : require(name);
    }

    /** A project's choice as stored: blank means none (the default applies at run time), otherwise a catalog name. */
    @Nullable
    public String requireOrNull(@Nullable String name) {
        return name == null || name.isBlank() ? null : require(name).name();
    }

    public List<AgentRuntime> all() {
        return byName.values().stream()
                .sorted(Comparator.comparing(AgentRuntime::name))
                .toList();
    }

    /**
     * The runtime a run recorded in its inputs, returned as recorded even when the catalog no longer lists it;
     * a run without one takes the default's name and vendor, and one without a vendor takes the catalog's.
     */
    public RunRuntime ofRunInputs(@Nullable Map<String, Object> inputs) {
        String name = text(inputs, "runtime");
        if (name == null) {
            return new RunRuntime(defaultRuntime.name(), defaultRuntime.modelVendor());
        }
        String vendor = text(inputs, "model_vendor");
        if (vendor == null) {
            vendor = require(name).modelVendor();
        }
        return new RunRuntime(name, vendor);
    }

    @Nullable
    private static String text(@Nullable Map<String, Object> inputs, String key) {
        Object v = inputs == null ? null : inputs.get(key);
        return v == null || String.valueOf(v).isBlank() ? null : String.valueOf(v);
    }
}
