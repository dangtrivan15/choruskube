package com.choruskube.core.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The record has a second constructor, so the body must still bind through the canonical one. */
class SignalRequestJsonTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void confirmedWaitsBindFromTheBody() throws Exception {
        UUID wait = UUID.randomUUID();

        SignalRequest request = mapper.readValue(
                "{\"decision\":\"approved\",\"confirmedWaits\":[\"" + wait + "\"]}", SignalRequest.class);

        assertThat(request.decision()).isEqualTo("approved");
        assertThat(request.confirmedWaits()).containsExactly(wait);
    }

    @Test
    void aBodyWithoutConfirmedWaitsConfirmsNone() throws Exception {
        SignalRequest request =
                mapper.readValue("{\"decision\":\"approved\",\"feedback\":\"ok\"}", SignalRequest.class);

        assertThat(request.feedback()).isEqualTo("ok");
        assertThat(request.confirmedWaits()).isNull();
    }

    @Test
    void theShortConstructorConfirmsNone() {
        assertThat(new SignalRequest("approved", null, null, null).confirmedWaits())
                .isNull();
        assertThat(new SignalRequest("approved", null, null, null, List.of()).confirmedWaits())
                .isEmpty();
    }
}
