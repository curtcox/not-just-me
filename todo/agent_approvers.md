# Software agents as approvers

Design for `^agent-approvers`. An owner can name a separately enrolled software agent
in an approval tree such as:

```json
{
  "all": [
    { "person": "owner" },
    { "threshold": 3, "of": [
      { "person": "sam" }, { "person": "lee" },
      { "agent": "records-check" }, { "agent": "calendar-check" }
    ] }
  ]
}
```

An agent supplies one approval and holds only its own share. Every sufficient set of leaves must
include a person. A requester is subject to the usual separate-device and self-approval rules.

## Enrollment and scope

- The owner explicitly selects the agent role when inviting it, and the agent accepts using its own
  DBA account and device key. The owner confirms that candidate's account, device and receiving key
  before the vault makes the agent eligible to receive a share.
  Keep the receiving key specific to that device. Account login from a second device confers no right
  to receive the share or cast the agent's vote. Enroll agent seats before the first version.
  An ordinary key addition cannot replace the confirmed receiving key. Losing it needs a surviving
  approval path, as with any other device-bound share.
- DBA's `device.kind` is a display hint. The enrollment and signed version describe the role. An
  account already serving as a person or an agent on the secret cannot claim another seat under a
  different ID. Show which agents the owner enrolls and remind the owner that shared control or
  hosting can make their votes dependent. The vault has no independent evidence of their operators.
- The agent sees the request context needed to make its decision and its own material. It cannot
  impersonate a person, satisfy a person-only condition or act as the requester. Show the agent role
  in the builder, roster, pending approvals, activity and exports. Agent names and request purposes
  remain untrusted text. The vault does not call a model or pass requests to a model provider.

## Compiler, evaluator and changes

- Use `notjustme-procedure/2` for the new leaf kind and preserve the existing person-only document
  and statement behavior. The vault verifies enrollment before admitting format 2, and the witness
  checks that every agent named in the procedure has a signed device binding.
  Apply the one-holder and threshold rules before dealing shares.
- Evaluate the approval tree with every agent present and every person absent. Refuse the procedure
  if that assignment satisfies it, including when several agent-only subtrees suffice together.
  Bind accepted evidence to the named role and its enrolled device before counting approvals.
- Apply the same rule in the time witness and independent evaluator. Bind the agent's role and
  device in the signed version used by the witness. A vault assertion alone cannot replace that
  binding. Denied, withdrawn, expired and wrong-request answers behave as they do today.
- Compare quorum paths with the same holder kinds as the compiler. Changing a person slot to an
  agent loses a human approver and follows the existing announced weakening rules. An agent cannot
  stand in for a person in a hand-off, a liveness check or identity confirmation. Co-presence applies
  to the people named by the particular condition.

## Connecting an agent

1. Use a dedicated DBA account and enroll the process as a device for the vault's audience.
   Keep the DBA signing key and a separate vault receiving key on that device. Use the same
   device credential for registration, acceptance and later approvals.
2. Set the account's display name with `PUT /api/v1/me`. Register its receiving public key
   with `POST /api/v1/me/keys` using a unique label and `backup_eligible: false`.
   Keep the returned `key_id`.
3. The owner chooses **Software agent** when creating an invitation on a draft secret. The
   invitation contains `secret` and `code`. Submit those fields and `agent_key_id` to
   `POST /api/v1/invites/accept`. A `pending: true` response means the owner can review it.
4. Give the owner the DBA account ID, device ID, signing-key thumbprint and receiving key ID
   through a channel they already trust. After comparing them, the owner confirms the device
   on the draft and can then select the agent in the procedure builder.
5. Read pending requests from `GET /api/v1/secrets/{secret}/requests` and their individual
   views. Send the usual [DBA-signed statements](../spec/statements.md) under the agent's short
   ID. For statements that name a share holder, use `agent:<short-id>` and use only shares from
   `my_shares` in the agent's request view. The agent's integration decides when to approve,
   deny or contribute. For a procedure requiring final-loss consent, send the agreed procedure
   to `POST /api/v1/secrets/{secret}/consent` from the confirmed device.

## Acceptance

Exercise mixed thresholds, nested agent-only branches, duplicate seats, person/agent role swaps,
same-account and wrong-device submissions, revoked credentials, rotation, reshare and the time
witness. Show that a mixed quorum can release its own secret, that an all-agent quorum cannot, and
that earlier person-only procedures still produce the same results in both implementations.
