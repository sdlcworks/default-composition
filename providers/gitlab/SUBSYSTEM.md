---
name: gitlab
definition: >
  This composition's sole declaration of the gitlab world: the one
  declared relationship between the platform and this code-host provider
  world, standing independently of every entity realized in it. The
  label names the relationship and nothing else. It declares, once: its
  credential requirement — one confidential token whose bearer must be a
  world principal holding stewardship authority over the governed group,
  and one optional, non-confidential alternate world address for
  self-hosted worlds, normalized once so that judgment and later action
  address the same world; its initialization — the judgment that
  supplied material conforms and is sound, rendered by authenticating
  against the addressed world and observing the identity and grants the
  world itself attests for the token, never by inspecting the material's
  form alone, followed by construction of the typed world-context
  realizations act through; and exactly two author-named capabilities,
  each validated independently against the initialized relationship —
  group-membership-administration, the world's affordance of attaching
  principals to a group under one of the world's own access grades,
  observing their standing, and detaching them, with attachment taking
  effect by the world's law immediately and without the principal's
  acceptance; and project-access-administration, the world's affordance
  of raising a principal's access on individual projects within the
  group, the world permitting only elevation above, never reduction
  below, what the group already confers. Each capability validation
  answers satisfied, refused with a named reason, or unable to answer,
  and a refusal never echoes credential material. No capability
  vocabulary exists here beyond these two names.
inputs:
  - name: world-credential-material
    boundary: environment/deployment
    description: >
      The admitted credential material of one organization's binding to
      this world — the confidential token and optional alternate world
      address — supplied by the enacting platform boundary for exactly
      one initialization or adjudication act and retained no longer.
      Flows inward because material custody and the decision to disclose
      live with the platform, while judging soundness is solely this
      declaration's.
outputs:
  - name: gitlab-world-relationship
    description: >
      The initialized, capability-validated relationship: the typed
      world-context this declaration constructs, and the by-name
      satisfaction of demanded capabilities. Flows outward because
      realizations in this composition bind to this declaration by
      reference, demand group-membership-administration and
      project-access-administration by name, and act in the world only
      through the context it constructs — never through ambient
      authority of their own.
---
