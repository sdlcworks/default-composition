---
name: world-relationship-declarations
definition: >
  Owns the declared relationships between the platform and each world this
  estate acts in. One declaration per world states, once: the label naming
  the relationship; the credential requirement — the shape of the material
  the world demands, each element carrying its meaning, whether it is
  required and whether it is confidential; the initialization — the judgment
  that supplied material conforms and is sound, followed by construction of
  the world-context every realization in that world acts through; and the
  capabilities — the named abilities the world affords through the
  initialized relationship, each described by its author and each carrying
  its own validation that judged material actually affords it. A capability
  validation may also answer unavailable-on-this-world — a capability the
  provider's world cannot afford on its current plane or tier, a named
  standing distinct from refusal of material. A declaration
  may additionally state, once, its credential acquisition dialect — how
  durable material for the relationship is acquired from the world by
  authorization instead of by hand: the method kind, the client shape the
  world's registration demands, the scope map stating for each capability
  the grant scopes it requires including every write it performs, and the
  authored authorization-address construction and code redemption, whose
  redeemed material conforms to the declaration's own credential
  requirement so the same initialization judges it. Acquired material is
  durable in that it outlives the acquiring act and sustains the
  relationship — either unchanged until replaced, or as a succession
  chain: renewal-shaped material the initialization revises as it acts,
  handed back and re-custodied uncomprehendingly at the same grain, no
  single handle of which endures. It exists because
  everything true of a world rather than of an entity realized in it has
  exactly one owner; without it a world label is a bare string agreed by
  convention, material is judged nowhere or everywhere, every realization
  restates the same context construction, acquisition knowledge scatters
  into whatever platform happens to run the flow, and what a world affords
  is discovered only when an act against it fails. A world demanding no
  material, a world declaring no capability, and a world declaring no
  acquisition dialect are all valid declarations. Capability identity
  is declaration-scoped; no capability vocabulary exists outside the
  declarations.
inputs:
  - name: provider-authoring-intent
    boundary: environment/code-host
    description: >
      The worlds this estate's authors can reach, the labels naming them,
      the material each demands, how that material may be acquired by
      authorization, how its soundness is judged, how a context
      for acting in each world is built, and the named abilities each world
      affords with the judgment that material affords them. Flows inward
      because a declaration supplies shape and no knowledge: a label, its
      capabilities and its acquisition dialect exist because an author
      wrote them.
  - name: world-material-selection
    description: >
      The reviewed selection of which world serves each governed
      relationship and the credential material supplied for it. Flows inward
      because selection and supply are the environment's genuine choices,
      while judging the material and constructing authority from it are
      this subsystem's alone.
outputs:
  - name: aws-control-authority
    description: >
      Judged authority over the selected AWS account and region: the
      world-context constructed by initialization of admitted material,
      answered per demanded capability, supplied only to infrastructure
      whose declared realization demands it.
  - name: gcloud-control-authority
    description: >
      Judged authority over the selected Google Cloud project and region,
      constructed by initialization and answered per demanded capability,
      supplied only to infrastructure whose declared realization demands it.
  - name: atlas-control-authority
    description: >
      Judged authority over the selected document-database organization or
      project, constructed by initialization and answered per demanded
      capability, supplied only to the governed document store.
  - name: edge-control-authority
    description: >
      Judged authority over the selected domain zone and its public edge
      account, constructed by initialization and answered per demanded
      capability, supplied to public-name and edge-delivery infrastructure.
  - name: world-capability-account
    boundary: environment/deployment
    description: >
      The executable-free account of each declared relationship: its label,
      its credential requirement with per-element meaning, optionality and
      confidentiality, its declared capabilities, each with its stated
      meaning, and — where declared — its acquisition account: method kind,
      client shape, and the scopes each capability requires of a grant.
      Flows outward to the platform that elicits material, renders connect
      affordances, judges bindings and matches capability demands without
      executing any declaration's interior.
---
