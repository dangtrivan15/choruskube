package com.choruskube.core.model.enums;

/** What an edge means to the run: {@code null} on a stored edge means the author declared none. */
public enum EdgeKind {
    forward,
    send_back,
    escalate,
    re_route,
    end
}
