package com.choruskube.core.reconciler;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import com.choruskube.core.service.StorySpecLifecycleService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class StorySpecReconcilerTest {

    @Mock
    private StorySpecLifecycleService lifecycle;

    private StorySpecReconciler reconciler;

    @BeforeEach
    void setUp() {
        reconciler = new StorySpecReconciler(lifecycle);
    }

    @Test
    void reconcileRecordsOnly() {
        reconciler.reconcile();

        verify(lifecycle).recordCompletedDesigns();
        verifyNoMoreInteractions(lifecycle);
    }

    @Test
    void reconcile_failingRecordStep_isNotThrown() {
        when(lifecycle.recordCompletedDesigns()).thenThrow(new IllegalStateException("database unavailable"));

        assertThatCode(reconciler::reconcile).doesNotThrowAnyException();
    }
}
