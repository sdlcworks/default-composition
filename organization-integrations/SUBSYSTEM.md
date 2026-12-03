---
name: organization-world-realizations
definition: >
  Owns the family of organization-integration members: the realizations
  by which an organization's declared standing extends beyond
  infrastructure into the external worlds its members work in. One
  member exists per world, because each world's behavioural contract —
  what presence is, who can will it into being, what grades of authority
  it orders, what custody it affords — differs in kind, and a member's
  definition is exactly that contract realized; no member restates
  another's world. The family's shared law, which every member obeys and
  none may extend: exactly two lifecycles are authored, the provisioning
  of the organization's stewarded container in the world and the
  realization of one member's effective allocation there; removal,
  retention and cleanup are never authored, being the convergence
  boundary's law; every world fact the platform cannot will into being —
  an invitation awaiting acceptance, a principal whose presence only
  their own consent seats, an identity that has not yet arrived, a
  machine not yet enrolled — is observed standing of a declared
  resource, reported faithfully and never treated as failure or polled
  as a step; each member acts in its world only through the world
  relationship its realization binds by reference and the capabilities
  it demands by name; and credential material appears in no
  configuration, no output, no state and no refusal. Without this node
  the family's law would live as repetition inside each member and the
  platform boundary would face six unrelated contracts instead of one
  contract six times instantiated.
inputs:
  - name: organization-presence-intent
    boundary: environment/deployment
    description: >
      The judged configuration of each component entry naming a member of
      this family: which external container the organization stewards in
      which world, and the declared shape it is to hold, supplied by the
      enacting platform boundary from an admitted organization stack
      configuration. Flows inward because what shape the organization's
      worlds should have is the customer's declaration, judged elsewhere;
      this family only realizes it.
  - name: member-allocation-intent
    boundary: environment/deployment
    description: >
      The effective allocation configuration for each current member to
      be realized in each world: the member's external principal
      coordinate there and the grades, placements and entitlements to
      hold, derived by the enacting platform from declared roles and
      overrides. Flows inward because who is allocated and under what
      configuration is declared meaning the platform derives; this
      family realizes exactly the delivered set and nothing it infers.
  - name: github-world-relationship
    description: >
      The initialized, capability-validated code-host world relationship
      constructed by this composition's github declaration, through
      which the corresponding member acts.
  - name: gitlab-world-relationship
    description: >
      The initialized, capability-validated code-host world relationship
      constructed by this composition's gitlab declaration, through
      which the corresponding member acts.
  - name: slack-world-relationship
    description: >
      The initialized, capability-validated messaging-workspace world
      relationship constructed by this composition's slack declaration,
      through which the corresponding member acts.
  - name: discord-world-relationship
    description: >
      The initialized, capability-validated community-guild world
      relationship constructed by this composition's discord
      declaration, through which the corresponding member acts.
  - name: tailscale-world-relationship
    description: >
      The initialized, capability-validated private-network world
      relationship constructed by this composition's tailscale
      declaration, through which the corresponding member acts.
  - name: google-workspace-world-relationship
    description: >
      The initialized, capability-validated productivity-domain world
      relationship constructed by this composition's google-workspace
      declaration, through which the corresponding member acts.
outputs:
  - name: external-organization-standing
    boundary: environment/deployment
    description: >
      The recorded external identities and observed standing each
      member's reconciliation yields: per world, the stewarded
      container's external identity, and per allocated member the
      external principal identity with the grades, placements and
      presence the world actually observes. Flows outward because the
      enacting platform records convergence standing faithfully and
      renders it on readback, and world-originated pendency is fact the
      platform must show, never a failure of allocation.
---
