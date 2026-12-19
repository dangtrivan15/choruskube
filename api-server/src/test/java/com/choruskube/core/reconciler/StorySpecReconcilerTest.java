package com.choruskube.core.reconciler;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import com.choruskube.core.service.StorySpecLifecycleService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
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
    void reconcileRecordsAndBackfillsOnly() {
        reconciler.reconcile();

        InOrder order = inOrder(lifecycle);
        order.verify(lifecycle).recordCompletedDesigns();
        order.verify(lifecycle).backfillReviews();
        verifyNoMoreInteractions(lifecycle);
    }

    @Test
    void reconcile_failingRecordStep_doesNotStopTheLaterSteps() {
        when(lifecycle.recordCompletedDesigns()).thenThrow(new IllegalStateException("database unavailable"));

        assertThatCode(reconciler::reconcile).doesNotThrowAnyException();

        verify(lifecycle).backfillReviews();
    }

    @Test
    void reconcile_failingBackfillStep_isNotThrown() {
        when(lifecycle.backfillReviews()).thenThrow(new IllegalStateException("database unavailable"));

        assertThatCode(reconciler::reconcile).doesNotThrowAnyException();

        verify(lifecycle).recordCompletedDesigns();
    }
}
