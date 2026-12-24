package workflow

import (
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// timerLog records the workflow timers a run schedules and cancels. The test environment's own timers,
// behind delayed callbacks and held activities, are not among them.
type timerLog struct {
	mu        sync.Mutex
	scheduled map[string]time.Duration
	canceled  []string
}

func (s *DAGExecutorTestSuite) watchTimers() *timerLog {
	l := &timerLog{scheduled: map[string]time.Duration{}}
	s.env.SetOnTimerScheduledListener(func(id string, d time.Duration) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.scheduled[id] = d
	})
	s.env.SetOnTimerCanceledListener(func(id string) {
		l.mu.Lock()
		defer l.mu.Unlock()
		l.canceled = append(l.canceled, id)
	})
	return l
}

// scheduledFor is the IDs of the timers scheduled for d, sorted.
func (l *timerLog) scheduledFor(d time.Duration) []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	var ids []string
	for id, length := range l.scheduled {
		if length == d {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

// canceledIDs is the IDs of the timers cancelled, sorted.
func (l *timerLog) canceledIDs() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Sorted(slices.Values(l.canceled))
}

// TestCancelWhilePausedStartsNothing: the pause lands while p's completion is handled, so b is ready when
// the run blocks paused. The run is then cancelled, and b must not start on it.
func (s *DAGExecutorTestSuite) TestCancelWhilePausedStartsNothing() {
	g := &graphSpec{}
	p := g.node("p", entrypoint)
	b := g.node("b", "")
	g.edge(p, b)
	runID := s.dagRunID()
	execP := uuid.New()
	// Registered before fakeNodeRows' catch-alls: testify takes the first matching expectation.
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(d activity.GetNodeDecisionParams) bool {
		return d.NodeExecutionID == execP
	})).After(10*time.Minute).Return("no_decision", nil).Once()
	rows := s.fakeNodeRows(runID, g.json(), nil)
	rows.preset[p] = execP
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalPause, nil) }, 5*time.Minute)
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, 20*time.Minute)

	s.runDAG(runID)

	s.Equal([]int{1}, rows.createAttempts(b), "b was ready before the pause")
	s.Empty(rows.ranWith(b), "b's agent step never starts on the cancelled run")
	s.Equal([]string{"skipped"}, rows.statusesOf(rows.row(b, 1)))
	paused := slices.Index(rows.runStatuses, "paused")
	s.Require().GreaterOrEqual(paused, 0, rows.runStatuses)
	s.Equal([]string{"cancelled"}, rows.runStatuses[paused+1:], "the run is never reported running again")
}

// TestCancelWhilePausedStopsAParkedPass: t parks on a quota until 30 minutes in; the run is paused at 5
// minutes and cancelled at 10. The run ends at the cancel, with the park's timer stopped and no next pass for t.
func (s *DAGExecutorTestSuite) TestCancelWhilePausedStopsAParkedPass() {
	g := &graphSpec{}
	t := g.node("t", entrypoint)
	runID := s.dagRunID()
	start := s.env.Now()
	// Registered before fakeNodeRows' catch-alls: testify takes the first matching expectation.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.TemplateNodeID == t && p.Node.Iteration == 1
	})).Return(activity.CallbackResult{Status: "rate_limited", ResumeAt: start.Add(30 * time.Minute)}, nil).Once()
	rows := s.fakeNodeRows(runID, g.json(), nil)
	timers := s.watchTimers()
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalPause, nil) }, 5*time.Minute)
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, 10*time.Minute)

	s.runDAG(runID)

	s.Equal(10*time.Minute, s.env.Now().Sub(start), "the run ends at the cancel, not at the quota reset")
	s.Equal([]int{1}, rows.createAttempts(t), "the parked pass is not resumed")
	s.Equal([]string{"paused", "skipped"}, rows.statusesOf(rows.row(t, 1)))
	park := timers.scheduledFor(30 * time.Minute)
	s.Require().Len(park, 1)
	s.Equal(park, timers.canceledIDs(), "the park's timer is stopped")
	s.Equal("cancelled", rows.finalRunStatus())
}

// TestCancelCleanupWalksNodesInAFixedOrder: four passes run when the run is cancelled, and the cleanup
// stops them in one fixed order. A replay of the cleanup must issue its commands in the order its history
// recorded, and map order differs on every walk.
func (s *DAGExecutorTestSuite) TestCancelCleanupWalksNodesInAFixedOrder() {
	g := &graphSpec{}
	start := g.node("start", entrypoint)
	held := map[uuid.UUID]time.Duration{}
	var running []uuid.UUID
	for _, label := range []string{"a", "b", "c", "d"} {
		n := g.node(label, "")
		g.edge(start, n)
		held[n] = time.Hour
		running = append(running, n)
	}
	runID := s.dagRunID()
	rows := s.fakeNodeRows(runID, g.json(), held)
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, 10*time.Minute)

	s.runDAG(runID)

	slices.SortFunc(running, func(x, y uuid.UUID) int { return strings.Compare(x.String(), y.String()) })
	var want, skipped []uuid.UUID
	for _, n := range running {
		want = append(want, rows.row(n, 1))
	}
	for _, p := range rows.statuses {
		if p.Status == "skipped" {
			skipped = append(skipped, p.NodeExecutionID)
		}
	}
	s.Equal(want, skipped)
	s.Equal(want, rows.deletedJobs())
}
