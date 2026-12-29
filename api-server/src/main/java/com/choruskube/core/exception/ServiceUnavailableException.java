package com.choruskube.core.exception;

/** A request refused for now, with nothing changed: the caller may send it again. Mapped to 503. */
public class ServiceUnavailableException extends RuntimeException {
    public ServiceUnavailableException(String message) {
        super(message);
    }
}
