package com.choruskube.core.model;

import com.fasterxml.jackson.databind.JsonNode;

/** Node-config keys that give a Story run's nodes their Task-set behaviour. */
public final class StoryRunConfig {

    public static final String TASK_SET_KEY = "story_task_set";
    public static final String SEED = "seed";
    public static final String TASK_CHECK_KEY = "story_task_check";
    public static final String COMMIT_CHECK_KEY = "story_commit_check";
    public static final String MAX_PARALLEL_TASKS_KEY = "max_parallel_tasks";

    private StoryRunConfig() {}

    /** True when the node's approval seeds the run's Task set. */
    public static boolean seedsTaskSet(JsonNode configOverrides) {
        return configOverrides != null && SEED.equals(text(configOverrides.get(TASK_SET_KEY)));
    }

    /** True when the node's decision waits on every Task of the set being settled. */
    public static boolean checksTasks(JsonNode configOverrides) {
        return configOverrides != null && isTrue(configOverrides.get(TASK_CHECK_KEY));
    }

    /** True when the node's pass stands only on Test's commit check having passed. */
    public static boolean checksCommits(JsonNode configOverrides) {
        return configOverrides != null && isTrue(configOverrides.get(COMMIT_CHECK_KEY));
    }

    private static boolean isTrue(JsonNode value) {
        if (value == null) {
            return false;
        }
        return value.isBoolean() ? value.booleanValue() : "true".equals(text(value));
    }

    private static String text(JsonNode value) {
        return value == null || !value.isTextual() ? null : value.textValue();
    }
}
