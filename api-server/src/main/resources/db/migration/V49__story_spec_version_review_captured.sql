-- A version recorded before V38 never captured its final review, and nothing reads one from its run any
-- more, yet retention keeps that run's tree while it stays uncaptured. Each is marked captured with no
-- review as of its approval; the CHECK allows a null final_review.
UPDATE story_spec_version SET review_captured_at = approved_at WHERE review_captured_at IS NULL;
