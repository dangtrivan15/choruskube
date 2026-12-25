import { describe, it, expect } from "vitest";
import { isGeneratedStoryRunName, runTitle, STORY_RUN_NAME_PREFIX } from "../runTitle";
import { trimRunName } from "../inferRunName";

const story = { id: "s1", title: "Theming", epicId: "e1", epicTitle: "UI" };

describe("runTitle", () => {
  it("the generated name of a short Story title gives the Story's title", () => {
    const run = { name: `${STORY_RUN_NAME_PREFIX}Theming`, templateName: "Story Run", story };
    expect(runTitle(run)).toBe("Theming");
  });

  it("the server-trimmed name of a long Story title gives the full title", () => {
    const title = "A".repeat(40);
    const name = trimRunName(STORY_RUN_NAME_PREFIX + title);
    expect(name).not.toBe(STORY_RUN_NAME_PREFIX + title);
    expect(isGeneratedStoryRunName(name, title)).toBe(true);
    expect(runTitle({ name, templateName: "Story Run", story: { ...story, title } })).toBe(title);
  });

  it("a renamed story run keeps its name", () => {
    expect(runTitle({ name: "My plan", templateName: "Story Run", story })).toBe("My plan");
  });

  it("no name gives the template name", () => {
    expect(runTitle({ name: null, templateName: "Feature Development", story: null })).toBe("Feature Development");
  });

  it("a Story without a generated name keeps the name", () => {
    expect(runTitle({ name: "Add dark mode", templateName: "T", story })).toBe("Add dark mode");
  });
});
