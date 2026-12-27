package com.choruskube.core.model.enums;

/**
 * A Kanban board column for an Epic or Story. Unlike {@link WorkItemStatus}, {@code done} here is
 * derived from the item's Tasks and never stored; see {@code BoardLaneSpecifications}. Lowercase
 * names bind from query strings exactly as {@link WorkItemStatus} does.
 */
public enum BoardLane {
    backlog,
    in_progress,
    done,
    rolled_out
}
