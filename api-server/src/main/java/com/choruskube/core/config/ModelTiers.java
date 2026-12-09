package com.choruskube.core.config;

/**
 * Model tiers a template may name. Each agent runtime maps a tier to its own model, so a template never
 * carries a vendor's model name.
 */
public final class ModelTiers {
    public static final String DEEP = "deep";
    public static final String FAST = "fast";

    private ModelTiers() {}
}
