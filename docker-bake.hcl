# The agent image chain, built from one source tree. Each image is a stable base plus a files image
# copied in last: agent-base and agent-base-files, then claude-code-base and claude-code-files on them,
# then claude-code and choruskube-dev, each its base plus claude-code-files. Every target is bound to
# the previous target and never to a published tag.
# A downstream build includes this file, so renaming a target or CORE_ROOT breaks it.

# Prefix every path below with it: a downstream runs bake from its own root, where an unprefixed
# path such as api-server silently resolves to the downstream's directory instead of this one.
variable "CORE_ROOT" {
  default = "."
}

target "agent-base-files" {
  context   = "${CORE_ROOT}/agent-images/agent-base"
  target    = "agent-base-files"
  platforms = ["linux/amd64"]
}

target "agent-base" {
  context   = "${CORE_ROOT}/agent-images/agent-base"
  target    = "agent-base"
  platforms = ["linux/amd64"]
}

# The claude-code targets pair each arg with a context, as choruskube-dev does below: without both,
# FROM falls back to the published image, which can predate this commit's tools.
target "claude-code-files" {
  context   = "${CORE_ROOT}/agent-images/claude-code"
  target    = "claude-code-files"
  platforms = ["linux/amd64"]
  args = {
    AGENT_BASE_FILES_IMAGE = "agent-base-files-target"
  }
  contexts = {
    "agent-base-files-target" = "target:agent-base-files"
  }
}

target "claude-code-base" {
  context   = "${CORE_ROOT}/agent-images/claude-code"
  target    = "claude-code-base"
  platforms = ["linux/amd64"]
  args = {
    AGENT_BASE_IMAGE = "agent-base-target"
  }
  contexts = {
    "agent-base-target" = "target:agent-base"
  }
}

target "claude-code" {
  context   = "${CORE_ROOT}/agent-images/claude-code"
  target    = "claude-code"
  platforms = ["linux/amd64"]
  args = {
    AGENT_BASE_IMAGE       = "agent-base-target"
    AGENT_BASE_FILES_IMAGE = "agent-base-files-target"
  }
  contexts = {
    "agent-base-target"       = "target:agent-base"
    "agent-base-files-target" = "target:agent-base-files"
  }
}

target "choruskube-dev" {
  context   = "${CORE_ROOT}/agent-images/choruskube-dev"
  platforms = ["linux/amd64"]
  # The args rename the Dockerfile's FROMs to the contexts bound to the claude-code-base and
  # claude-code-files targets. Without both, they fall back to published images, which can predate
  # this commit's CLI and scripts.
  args = {
    BASE_AGENT_IMAGE  = "claude-code-base-target"
    AGENT_FILES_IMAGE = "claude-code-files-target"
  }
  contexts = {
    "claude-code-base-target"  = "target:claude-code-base"
    "claude-code-files-target" = "target:claude-code-files"
    "api-server"               = "${CORE_ROOT}/api-server"
    "orchestrator"             = "${CORE_ROOT}/orchestrator"
    "worker"                   = "${CORE_ROOT}/worker"
    "web-ui"                   = "${CORE_ROOT}/web-ui"
  }
}
