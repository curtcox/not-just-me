# API error codes

The vault and time witness return an HTTP error status with a JSON body. Read `code` for a
stable identifier and `error` for a human-readable message. Some responses include `details`
or authorization `reasons`. A code with multiple statuses has an existing use for each status.

DBA authentication and grant failures can carry a code and status from the DBA verifier.
The vault also forwards refusals from the time witness. When the witness sends a refusal without
a code, the vault uses `witness_refused` with the witness’s HTTP status.

| Code | HTTP status |
| --- | --- |
| `already_custodian` | 409 |
| `app_drill_only` | 403 |
| `bad_address` | 400 |
| `bad_after` | 400 |
| `bad_alert` | 400 |
| `bad_amount` | 400 |
| `bad_anchor` | 400 |
| `bad_ciphertext` | 400 |
| `bad_commitment` | 400 |
| `bad_commitments` | 400 |
| `bad_contribution` | 400, 409 |
| `bad_credential_id` | 400 |
| `bad_document` | 400 |
| `bad_evidence` | 403 |
| `bad_fingerprint` | 400 |
| `bad_generation` | 500 |
| `bad_handoff` | 400 |
| `bad_hardware` | 400 |
| `bad_json` | 400 |
| `bad_key` | 400 |
| `bad_keys` | 400 |
| `bad_kind` | 400 |
| `bad_label` | 400 |
| `bad_month` | 400 |
| `bad_name` | 400 |
| `bad_part` | 400 |
| `bad_person` | 400 |
| `bad_pin` | 400 |
| `bad_place_seals` | 400 |
| `bad_procedure` | 400 |
| `bad_proof` | 400 |
| `bad_proposal` | 400 |
| `bad_release` | 400 |
| `bad_request` | 400 |
| `bad_reshare` | 500 |
| `bad_role` | 400 |
| `bad_share` | 400 |
| `bad_shares` | 400 |
| `bad_signature` | 500 |
| `bad_signature_share` | 400 |
| `bad_statement` | 400 |
| `bad_type` | 400 |
| `bad_vault_share` | 400 |
| `bad_version` | 400 |
| `change_pending` | 409 |
| `changed` | 409 |
| `device_credential_required` | 401 |
| `email_failed` | 502 |
| `exists` | 409 |
| `final_loss_consent` | 409 |
| `fingerprint_changed` | 409 |
| `forbidden` | 403 |
| `insufficient_balance` | 402 |
| `internal` | 500 |
| `invalid_subscription` | 400 |
| `invalid_token` | 400 |
| `invite_only` | 403 |
| `key_exists` | 409 |
| `label_exists` | 409 |
| `ledger_unavailable` | 503 |
| `method_not_allowed` | 405 |
| `name_required` | 409 |
| `named_in_procedure` | 409 |
| `no_change` | 400 |
| `no_code` | 409 |
| `no_document` | 404 |
| `no_method` | 500 |
| `no_release` | 409 |
| `no_session` | 409 |
| `no_version` | 404 |
| `not_a_change` | 409 |
| `not_a_document_key` | 409 |
| `not_a_drill` | 409 |
| `not_a_key` | 409 |
| `not_a_use` | 409 |
| `not_active` | 409 |
| `not_allowed` | 403 |
| `not_configured` | 404, 503 |
| `not_custodian` | 400, 403 |
| `not_draft` | 409 |
| `not_found` | 404 |
| `not_generating` | 409 |
| `not_mine` | 400 |
| `not_needed` | 409 |
| `not_ready` | 409 |
| `not_reshared` | 409 |
| `not_signing` | 409 |
| `not_you` | 403 |
| `not_your_key` | 403 |
| `not_your_role` | 403 |
| `not_your_share` | 403 |
| `observer` | 403 |
| `owner_only` | 403 |
| `pin_locked` | 429 |
| `pin_required` | 401 |
| `place_seals_needed` | 400 |
| `procedure_changed` | 400 |
| `push_too_large` | 500 |
| `request_closed` | 409 |
| `requester_device` | 403 |
| `requester_only` | 403 |
| `reshare_instead` | 409 |
| `resource_not_granted` | 403 |
| `secret_ended` | 409 |
| `session_fixed` | 409 |
| `shares_missing` | 409 |
| `slow_down` | 429 |
| `stale` | 409 |
| `stale_place` | 409 |
| `statement_not_signed` | 401 |
| `still_involved` | 409 |
| `too_large` | 413 |
| `too_late` | 409 |
| `too_many_codes` | 429 |
| `too_many_keys` | 409 |
| `too_many_requests` | 429 |
| `too_many_subscriptions` | 409 |
| `two_roles` | 409 |
| `unknown_anchor` | 400 |
| `unknown_key` | 404 |
| `unknown_person` | 404 |
| `unknown_request` | 404 |
| `unknown_version` | 404 |
| `unknown_witness` | 400 |
| `use_not_due` | 409 |
| `use_paid_today` | 409 |
| `use_unpaid` | 402 |
| `vault_key_missing` | 503 |
| `version_not_signed` | 400 |
| `witness_unavailable` | 503 |
| `witness_unsupported` | 409 |
| `would_lose_secret` | 400 |
| `wrong_code` | 400 |
| `wrong_pin` | 403 |
| `wrong_secret` | 400 |
